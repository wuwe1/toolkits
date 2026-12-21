import AppKit
import ApplicationServices

private struct Identity: Equatable {
  let title: String
  let frame: CGRect

  init(_ id: CGWindowID, pid: pid_t) throws {
    guard let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [Object],
      let row = rows.first, row[kCGWindowOwnerPID as String] as? pid_t == pid,
      row[kCGWindowLayer as String] as? Int == 0, row[kCGWindowIsOnscreen as String] as? Bool == true,
      let name = row[kCGWindowName as String] as? String, !name.isEmpty,
      let rect = row[kCGWindowBounds as String] as? NSDictionary,
      let frame = CGRect(dictionaryRepresentation: rect)
    else { throw Failure("window_unavailable") }
    self.title = name
    self.frame = frame
  }

  @MainActor func resolve(_ target: Target) throws -> AXUIElement {
    // Public AX has no window ID. Require a unique match across both window lists.
    let matches = target.windows.filter {
      attr($0, kAXTitleAttribute) as? String == title && (try? bounds($0)) == frame
    }
    guard matches.count == 1, let win = matches.first,
      attr(win, kAXMinimizedAttribute) as? Bool == false,
      (attr(win, "AXSheets") as? [AXUIElement] ?? []).isEmpty
    else { throw Failure("window_not_unique_or_blocked") }
    return win
  }
}

@MainActor private struct Focus {
  let pid: pid_t
  let client: AXUIElement
  let window: AXUIElement
  let field: AXUIElement

  init() throws {
    guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier else { throw Failure("unknown_focus") }
    self.pid = pid
    client = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(client, 0.5)
    guard let win = element(client, kAXFocusedWindowAttribute),
      let focus = element(client, kAXFocusedUIElementAttribute)
    else { throw Failure("unknown_focus") }
    window = win
    field = focus
  }

  func check() throws {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
      let win = element(client, kAXFocusedWindowAttribute), CFEqual(win, window),
      let current = element(client, kAXFocusedUIElementAttribute), CFEqual(current, field)
    else { throw Failure("focus_changed") }
  }
}

@MainActor final class Background {
  private let target: Target
  private let id: CGWindowID
  private var identity: Identity
  private let window: AXUIElement
  private let focus: Focus?
  private var table: AXUIElement?

  init(_ target: Target, id: CGWindowID, allowFocusChange: Bool) throws {
    try require(AXIsProcessTrusted(), "accessibility_required")
    try require(CGPreflightScreenCaptureAccess(), "screen_recording_required")
    self.target = target
    self.id = id
    identity = try Identity(id, pid: target.app.processIdentifier)
    window = try identity.resolve(target)
    try require(!target.front, "background_required")
    focus = allowFocusChange ? nil : try Focus()
  }

  private func check(expectedTitle: String? = nil) throws {
    guard !target.front, !target.app.isActive, !target.app.isTerminated, !target.app.isHidden,
      let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier, pid != target.app.processIdentifier,
      pid != 0
    else { throw Failure("background_required") }
    try focus?.check()
    let observed = try Identity(id, pid: target.app.processIdentifier)
    guard observed.frame == identity.frame, observed.title == identity.title || observed.title == expectedTitle,
      try CFEqual(observed.resolve(target), window)
    else { throw Failure("window_changed") }
    identity = observed
    if let table { try require(CFEqual(try sheet(window), table), "table_changed") }
  }

  private func point(_ node: AXUIElement) throws -> Object {
    let rect = try bounds(node)
    let frame = identity.frame
    let center = CGPoint(x: rect.midX, y: rect.midY)
    try require(frame.contains(center), "outside_window")
    return ["xRatio": (center.x - frame.minX) / frame.width, "yRatio": (center.y - frame.minY) / frame.height]
  }

  func run(_ req: Object) throws -> Object {
    guard let op = req["op"] as? String, req["requireWindow"] == nil else { throw Failure("bad_request") }
    try check()
    let pointer = NSEvent.mouseLocation
    var mark: Object
    let sent: Double
    switch op {
    case "status":
      return ["window": id, "pid": target.app.processIdentifier, "front": false, "frame": frameInfo(window)]
    case "tree": return ["nodes": try tree(window, values: true).map { $0.1 }]
    case "get": return details(try match(window, req))
    case "wait": return try wait({ window }, req)
    case "capture": return try capture(id, req)
    case "compose", "clear":
      let clearing = op == "clear"
      guard let text = req["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
        text == text.trimmingCharacters(in: .newlines)
      else { throw Failure("bad_text") }
      let ready = try Selector(req["ready"])
      guard ready.fields["role"] == "AXButton",
        !(ready.fields["title"] ?? ready.fields["identifier"] ?? "").isEmpty
      else { throw Failure("bad_ready") }
      let field = try match(window, req)
      guard let role = attr(field, kAXRoleAttribute) as? String, ["AXTextArea", "AXTextField"].contains(role),
        attr(field, kAXSubroleAttribute) as? String != "AXSecureTextField",
        attr(field, kAXEnabledAttribute) as? Bool == true
      else { throw Failure("not_editor") }
      func isReady() throws -> Bool {
        guard let button = try ready.resolve(window, optional: true) else { return false }
        guard let enabled = attr(button, kAXEnabledAttribute) as? Bool else { throw Failure("unknown_button_state") }
        return enabled
      }
      func value() throws -> String {
        guard let value = attr(field, kAXValueAttribute) as? String else { throw Failure("unreadable_editor") }
        // Chromium exposes a terminal newline for an empty contenteditable.
        return value == "\n" ? "" : value
      }
      mark = try point(field)
      try require(try isReady() == clearing, "unexpected_button_state")
      let desired = clearing ? "" : text
      let expected = clearing ? text : ""
      sent = try set(field, kAXValueAttribute, desired as CFString) {
        try require(try value() == expected, "draft_changed")
      }
      var confirmed = false
      for _ in 0..<5 {
        if try isReady() != clearing, try value() == desired {
          confirmed = true
          break
        }
        usleep(100000)
        try check()
      }
      try check()
      try require(confirmed, "draft_unconfirmed")
      mark["ready"] = !clearing
    case "press":
      // Other actions (raise, show menu) may bring the window forward.
      try require(req["action"] == nil || req["action"] as? String == kAXPressAction, "unsupported_background_op")
      let expectedTitle = req["expectTitle"] as? String
      try require(req["expectTitle"] == nil || expectedTitle?.isEmpty == false, "bad_title")
      let button = try match(window, req)
      try require(attr(button, kAXEnabledAttribute) as? Bool != false, "button_disabled")
      mark = try point(button)
      try check()
      sent = Date().timeIntervalSince1970
      try require(AXUIElementPerformAction(button, kAXPressAction as CFString) == .success, "ax_action_failed")
      usleep(250000)
      try check(expectedTitle: expectedTitle)
      if let expectedTitle {
        for _ in 0..<12 where identity.title != expectedTitle {
          usleep(80000)
          try check(expectedTitle: expectedTitle)
        }
        try require(identity.title == expectedTitle, "title_unconfirmed")
      }
    case "scroll" where req["match"] != nil:
      let (bar, fraction) = try scrollBar(try match(window, req), req)
      sent = try set(bar, kAXValueAttribute, fraction)
      mark = try scrolled(bar, fraction)
    case "select", "scroll":
      try require(target.app.bundleIdentifier == "com.apple.iWork.Numbers", "numbers_required")
      if table == nil { table = try sheet(window) }
      guard let table else { throw Failure("missing_table") }
      let area = try viewport(table)
      if op == "scroll" {
        guard let number = req["fraction"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
          (0...1).contains(number.doubleValue)
        else { throw Failure("bad_fraction") }
        guard let bar = element(area, "AXVerticalScrollBar") else { throw Failure("no_scrollbar") }
        sent = try set(bar, "AXValue", number)
        guard let value = attr(bar, "AXValue") as? Double, abs(value - number.doubleValue) <= 0.005
        else { throw Failure("scroll_unconfirmed") }
        mark = ["fraction": value]
      } else {
        guard let label = req["cell"] as? String, let col = label.first?.asciiValue, (65...90).contains(col),
          let row = Int(label.dropFirst()), (1...1_000_000).contains(row), String(row) == label.dropFirst()
        else { throw Failure("bad_cell") }
        var raw: CFTypeRef?
        guard
          AXUIElementCopyParameterizedAttributeValue(
            table, "AXCellForColumnAndRow" as CFString,
            [Int(col - 65), row - 1] as CFArray, &raw) == .success, let cell = axElement(raw)
        else { throw Failure("missing_cell") }
        sent = try set(table, "AXSelectedCells", [cell] as CFArray)
        guard let cells = attr(table, "AXSelectedCells") as? [AXUIElement], cells.count == 1,
          let first = cells.first, CFEqual(first, cell), attr(cell, "AXSelected") as? Bool == true
        else { throw Failure("selection_unconfirmed") }
        let rect = try bounds(cell)
        try require(try bounds(area).contains(CGPoint(x: rect.midX, y: rect.midY)), "cell_outside_view")
        mark = try point(cell)
        mark["cell"] = label
      }
    default: throw Failure("unsupported_background_op")
    }
    mark["kind"] = op
    mark["sent"] = sent
    mark["confirmed"] = Date().timeIntervalSince1970
    mark["pointerDelta"] = hypot(pointer.x - NSEvent.mouseLocation.x, pointer.y - NSEvent.mouseLocation.y)
    return mark
  }

  private func set(_ node: AXUIElement, _ key: String, _ value: CFTypeRef, before: () throws -> Void = {}) throws
    -> Double
  {
    var writable: DarwinBoolean = false
    guard AXUIElementIsAttributeSettable(node, key as CFString, &writable) == .success, writable.boolValue
    else { throw Failure("not_writable") }
    try check()
    try before()
    let sent = Date().timeIntervalSince1970
    try require(AXUIElementSetAttributeValue(node, key as CFString, value) == .success, "ax_write_failed")
    usleep(240000)
    try check()
    return sent
  }
}

private func sheet(_ window: AXUIElement) throws -> AXUIElement {
  var tables: [AXUIElement] = []
  var budget = 1000
  func visit(_ node: AXUIElement, _ depth: Int) throws {
    budget -= 1
    try require(budget >= 0 && depth <= 32, "tree_limit")
    switch attr(node, kAXRoleAttribute) as? String {
    case "AXTable": tables.append(node)
    case "AXCell", "AXRow": break
    default:
      for child in attr(node, kAXChildrenAttribute) as? [AXUIElement] ?? [] { try visit(child, depth + 1) }
    }
  }
  try visit(window, 0)
  guard tables.count == 1, let table = tables.first else { throw Failure("table_not_unique") }
  return table
}

private func viewport(_ table: AXUIElement) throws -> AXUIElement {
  var current = table
  for _ in 0..<12 {
    if attr(current, kAXRoleAttribute) as? String == "AXScrollArea" { return current }
    guard let parent = element(current, kAXParentAttribute) else { break }
    current = parent
  }
  throw Failure("no_scroll_area")
}
