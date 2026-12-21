import AppKit
import ApplicationServices
import os

typealias Object = [String: Any]

struct Failure: Error {
  let code: String
  init(_ code: String) { self.code = code }
}

func emit(_ object: Object) {
  let data =
    (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]))
    ?? Data(#"{"error":"encoding"}"#.utf8)
  FileHandle.standardOutput.write(data + Data([10]))
}

func require(_ condition: Bool, _ reason: String) throws {
  if !condition { throw Failure(reason) }
}

func attr(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
  var val: CFTypeRef?
  guard AXUIElementCopyAttributeValue(el, name as CFString, &val) == .success else { return nil }
  return val
}

// AX returns opaque CF references. Only bridge after checking the concrete CF type ID.
func axElement(_ value: CFTypeRef?) -> AXUIElement? {
  guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
  return unsafeDowncast(value, to: AXUIElement.self)
}

private func axValue(_ value: CFTypeRef?) -> AXValue? {
  guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
  return unsafeDowncast(value, to: AXValue.self)
}

func element(_ el: AXUIElement, _ name: String) -> AXUIElement? {
  axElement(attr(el, name))
}

func bounds(_ window: AXUIElement) throws -> CGRect {
  var origin = CGPoint.zero
  var size = CGSize.zero
  guard let p = axValue(attr(window, kAXPositionAttribute)),
    let s = axValue(attr(window, kAXSizeAttribute)),
    AXValueGetValue(p, .cgPoint, &origin),
    AXValueGetValue(s, .cgSize, &size),
    size.width > 0, size.height > 0
  else { throw Failure("no_frame") }
  return CGRect(origin: origin, size: size)
}

func frameInfo(_ window: AXUIElement?) -> Object {
  guard let window, let b = try? bounds(window) else { return [:] }
  return ["x": b.minX, "y": b.minY, "width": b.width, "height": b.height]
}

func describe(_ el: AXUIElement) -> Object {
  var result = frameInfo(el)
  for (field, key) in [
    ("role", kAXRoleAttribute), ("title", kAXTitleAttribute),
    ("identifier", kAXIdentifierAttribute),
  ] {
    if let value = attr(el, key) as? String { result[field] = value }
  }
  return result
}

// A value JSON can hold. A secure text field's value is never read.
func value(_ el: AXUIElement) -> Any? {
  guard attr(el, kAXSubroleAttribute) as? String != "AXSecureTextField", let raw = attr(el, kAXValueAttribute)
  else { return nil }
  switch CFGetTypeID(raw) {
  case CFStringGetTypeID(): return raw as? String
  case CFBooleanGetTypeID(): return raw as? Bool
  case CFNumberGetTypeID(): return raw as? NSNumber
  default: return nil
  }
}

func actions(_ el: AXUIElement) -> [String] {
  var names: CFArray?
  guard AXUIElementCopyActionNames(el, &names) == .success else { return [] }
  return names as? [String] ?? []
}

// Everything `get` reports about one element.
func details(_ el: AXUIElement) -> Object {
  var result = describe(el)
  for (field, key) in [("subrole", kAXSubroleAttribute), ("description", kAXDescriptionAttribute)] {
    if let text = attr(el, key) as? String { result[field] = text }
  }
  for (field, key) in [
    ("enabled", kAXEnabledAttribute), ("selected", kAXSelectedAttribute), ("focused", kAXFocusedAttribute),
  ] {
    if let flag = attr(el, key) as? Bool { result[field] = flag }
  }
  if let value = value(el) { result["value"] = value }
  result["actions"] = actions(el)
  return result
}

// With values, a long text is cut to its first 200 characters and its full length given.
func tree(_ root: AXUIElement, values: Bool = false) throws -> [(AXUIElement, Object)] {
  var items: [(AXUIElement, Object)] = []
  func visit(_ node: AXUIElement, depth: Int) throws {
    try require(items.count < 2000 && depth <= 64, "tree_limit")
    var info = describe(node)
    if values {
      if let enabled = attr(node, kAXEnabledAttribute) as? Bool { info["enabled"] = enabled }
      let raw = value(node)
      if let text = raw as? String, text.count > 200 {
        info["value"] = String(text.prefix(200))
        info["valueLength"] = text.count
      } else if let raw {
        info["value"] = raw
      }
    }
    info["depth"] = depth
    items.append((node, info))
    for child in attr(node, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
      try visit(child, depth: depth + 1)
    }
  }
  try visit(root, depth: 0)
  return items
}

struct Selector {
  let fields: [String: String]
  init(_ raw: Any?) throws {
    guard let fields = raw as? [String: String], !fields.isEmpty,
      fields.keys.allSatisfy({ ["role", "title", "identifier"].contains($0) })
    else { throw Failure("bad_match") }
    self.fields = fields
  }

  func all(_ root: AXUIElement) throws -> [AXUIElement] {
    try tree(root).filter { entry in fields.allSatisfy { entry.1[$0.key] as? String == $0.value } }.map(\.0)
  }

  func resolve(_ root: AXUIElement, optional: Bool = false) throws -> AXUIElement? {
    let matches = try all(root)
    if optional && matches.isEmpty { return nil }
    guard matches.count == 1, let el = matches.first else { throw Failure("match_not_unique") }
    return el
  }

  func unique(_ root: AXUIElement) throws -> AXUIElement {
    guard let node = try resolve(root) else { throw Failure("match_not_unique") }
    return node
  }
}

func match(_ win: AXUIElement, _ req: Object) throws -> AXUIElement {
  let scope = try req["within"].map { try Selector($0).unique(win) } ?? win
  return try Selector(req["match"]).unique(scope)
}

// Polls every 0.1 s until the match is present (exactly one), absent (none), or present with a
// field of `get` equal to a value. A missing `within` scope counts as absent.
@MainActor func wait(_ window: () -> AXUIElement?, _ req: Object) throws -> Object {
  let selector = try Selector(req["match"])
  let scope = try req["within"].map { try Selector($0) }
  let until = req["until"] as? String
  let field = req["field"] as? String
  let fields = ["role", "subrole", "title", "identifier", "description", "value", "enabled", "selected", "focused"]
  if let field {
    guard fields.contains(field), until == nil, req["equals"] is String || req["equals"] is NSNumber
    else { throw Failure("bad_wait") }
  } else {
    guard let until, ["present", "absent"].contains(until), req["equals"] == nil else { throw Failure("bad_wait") }
  }
  guard let timeout = number(req["timeout"] ?? 5, 0...60) else { throw Failure("bad_timeout") }
  let start = Date()
  while true {
    var found: [AXUIElement] = []
    if let win = window() {
      let root = try scope.map { try $0.resolve(win, optional: true) } ?? win
      if let root { found = try selector.all(root) }
    }
    let waited = ((Date().timeIntervalSince(start)) * 100).rounded() / 100
    if until == "absent" && found.isEmpty { return ["waited": waited] }
    if found.count == 1, let el = found.first {
      let info = details(el)
      if let field {
        if let got = info[field] as? NSObject, let expected = req["equals"] as? NSObject, got.isEqual(expected) {
          return ["waited": waited, "element": info]
        }
      } else if until == "present" {
        return ["waited": waited, "element": info]
      }
    }
    try require(Date().timeIntervalSince(start) < timeout, "wait_timeout")
    usleep(100000)
  }
}

// The scroll bar of an AXScrollArea and the fraction to set it to: 0 is the top or left, 1 the end.
func scrollBar(_ area: AXUIElement, _ req: Object) throws -> (AXUIElement, NSNumber) {
  try require(attr(area, kAXRoleAttribute) as? String == "AXScrollArea", "not_scroll_area")
  guard let fraction = number(req["fraction"], 0...1) else { throw Failure("bad_fraction") }
  let axis = req["axis"] ?? "vertical"
  guard let name = ["vertical": "AXVerticalScrollBar", "horizontal": "AXHorizontalScrollBar"][axis as? String ?? ""]
  else { throw Failure("bad_axis") }
  guard let bar = element(area, name) else { throw Failure("no_scrollbar") }
  var writable: DarwinBoolean = false
  guard AXUIElementIsAttributeSettable(bar, kAXValueAttribute as CFString, &writable) == .success, writable.boolValue
  else { throw Failure("not_writable") }
  return (bar, NSNumber(value: fraction))
}

func scrolled(_ bar: AXUIElement, _ fraction: NSNumber) throws -> Object {
  guard let value = attr(bar, kAXValueAttribute) as? Double, abs(value - fraction.doubleValue) <= 0.005
  else { throw Failure("scroll_unconfirmed") }
  return ["fraction": value]
}

// A JSON number in range; JSONSerialization gives booleans as NSNumber too.
func number(_ raw: Any?, _ range: ClosedRange<Double>) -> Double? {
  guard let value = raw as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(), range.contains(value.doubleValue)
  else { return nil }
  return value.doubleValue
}

func shortcut(_ spec: String) throws -> (CGKeyCode, CGEventFlags) {
  let codes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
    "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21,
    "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35,
    "enter": 36, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, "tab": 48, "space": 49, "delete": 51,
    "escape": 53, "left": 123, "right": 124, "down": 125, "up": 126,
    "-": 27, "=": 24, "[": 33, "]": 30, "\\": 42, ";": 41, "'": 39, ",": 43, ".": 47, "/": 44, "`": 50,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109,
    "f11": 103, "f12": 111, "home": 115, "end": 119, "pageup": 116, "pagedown": 121, "forwarddelete": 117,
  ]
  let parts = spec.lowercased().components(separatedBy: "+")
  guard let last = parts.last, let code = codes[last] else { throw Failure("bad_key") }
  var flags: CGEventFlags = []
  for mod in parts.dropLast() {
    switch mod {
    case "cmd": flags.insert(.maskCommand)
    case "ctrl": flags.insert(.maskControl)
    case "shift": flags.insert(.maskShift)
    case "opt": flags.insert(.maskAlternate)
    default: throw Failure("bad_modifier")
    }
  }
  return (code, flags)
}

// The kinds of input a person makes. macctl's own pointer events go through the HID state too and
// count there; keyboard events posted to a PID do not.
let personInput: [CGEventType] = [
  .mouseMoved, .leftMouseDown, .rightMouseDown, .otherMouseDown, .leftMouseDragged, .rightMouseDragged, .keyDown,
  .flagsChanged, .scrollWheel,
]

func inputCounts() -> [UInt32] {
  personInput.map { CGEventSource.counterForEventType(.hidSystemState, eventType: $0) }
}

// Save every representation of every item. Never put old data over a newer copy.
@MainActor func clipboard(_ body: (NSPasteboard, inout Int) throws -> Object) throws -> Object {
  let board = NSPasteboard.general
  let initial = board.changeCount
  var saved: [NSPasteboardItem] = []
  var total = 0
  for item in board.pasteboardItems ?? [] {
    let clone = NSPasteboardItem()
    for type in item.types {
      guard let data = item.data(forType: type) else { throw Failure("unreadable_clipboard") }
      total += data.count
      try require(total <= 64 * 1024 * 1024, "clipboard_too_large")
      try require(clone.setData(data, forType: type), "clipboard_snapshot")
    }
    saved.append(clone)
  }
  try require(board.changeCount == initial, "clipboard_changed")
  var owned = board.clearContents()
  defer {
    if board.changeCount == owned {
      board.clearContents()
      if !saved.isEmpty && !board.writeObjects(saved) {
        FileHandle.standardError.write(Data("macctl: clipboard restore failed\n".utf8))
      }
    }
  }
  return try body(board, &owned)
}

@MainActor final class Target {
  let app: NSRunningApplication
  let root: AXUIElement
  var pinned: AXUIElement?
  var pinnedBounds: CGRect?

  init(_ bundle: String, pid: Int32?) throws {
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundle)
      .filter { pid == nil || $0.processIdentifier == pid }
    guard let first = apps.first else { throw Failure("not_running") }
    try require(apps.count == 1, "ambiguous_app")
    app = first
    root = AXUIElementCreateApplication(first.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 1.5)
  }

  var front: Bool {
    // NSWorkspace refreshes the active application on the main run loop.
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.003))
    return !app.isTerminated
      && NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier
  }

  var windows: [AXUIElement] { attr(root, kAXWindowsAttribute) as? [AXUIElement] ?? [] }
  var main: AXUIElement? { element(root, kAXMainWindowAttribute) }
  var focused: AXUIElement? { element(root, kAXFocusedWindowAttribute) }

  var requiredWindow: Object?

  // After macctl's own input: the HID counter of each input kind, and the uptime of the latest
  // input of that kind before it, which was the person's.
  var ownInput: [(count: UInt32, before: TimeInterval)] = []

  // The uptime of the person's latest input of each kind. A counter that has not moved since
  // macctl's own input keeps the time seen before that input.
  func lastPersonInput() -> [TimeInterval] {
    let now = ProcessInfo.processInfo.systemUptime
    return zip(personInput, inputCounts()).enumerated().map { i, kind in
      if i < ownInput.count, ownInput[i].count == kind.1 { return ownInput[i].before }
      return now - CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: kind.0)
    }
  }

  func postingInput<T>(_ body: () throws -> T) rethrows -> T {
    let before = lastPersonInput()
    defer { ownInput = zip(inputCounts(), before).map { (count: $0, before: $1) } }
    return try body()
  }

  func check() throws {
    try require(front, "focus_lost")
    if let expected = requiredWindow {
      try require(
        windows.contains { NSDictionary(dictionary: frameInfo($0)).isEqual(to: expected) },
        "missing_window")
    }
    if let pinned {
      guard let current = main, CFEqual(pinned, current),
        try bounds(current) == pinnedBounds
      else { throw Failure("window_changed") }
      guard let focused, CFEqual(current, focused) else { throw Failure("other_window") }
    }
  }

  // Keys, typed text and pastes never go to a password field, as compose refuses one: what lands
  // there is a secret the caller should not hold, and nothing reads it back.
  func requireNotSecure() throws {
    let focus = element(root, kAXFocusedUIElementAttribute)
    try require(focus.map { attr($0, kAXSubroleAttribute) as? String } != "AXSecureTextField", "secure_field")
  }

  func key(_ spec: String) throws {
    let (code, flags) = try shortcut(spec)
    try check()
    try requireNotSecure()
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
      let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
    else { throw Failure("key_event") }
    down.flags = flags
    up.flags = flags
    down.postToPid(app.processIdentifier)
    usleep(25000)
    up.postToPid(app.processIdentifier)
    usleep(60000)
  }

  // Text as Unicode strings on key events, past the keyboard layout and the pasteboard: any script
  // or emoji, whatever the input source. An event carries at most 20 UTF-16 units, so whole
  // characters go in chunks of up to that.
  func type(_ text: Any?) throws {
    guard let text = text as? String, !text.isEmpty,
      !text.unicodeScalars.contains(where: { $0.properties.generalCategory == .control })
    else { throw Failure("bad_text") }
    var chunks: [[UniChar]] = []
    for character in text {
      let units = Array(String(character).utf16)
      try require(units.count <= 20, "bad_text")
      if let last = chunks.last, last.count + units.count <= 20 {
        chunks[chunks.count - 1] += units
      } else {
        chunks.append(units)
      }
    }
    for chunk in chunks {
      try check()
      try requireNotSecure()
      guard let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
        let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)
      else { throw Failure("key_event") }
      for event in [down, up] {
        event.flags = []
        event.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
      }
      down.postToPid(app.processIdentifier)
      usleep(8000)
      up.postToPid(app.processIdentifier)
      usleep(12000)
    }
    usleep(60000)
  }

  // Move, resize, minimize, restore or close the main window or the one with a title. AX takes the
  // change at once and reports it, while the window server animates it; so each is confirmed from
  // the window server's frame, and the next change does not start from a frame in passing.
  func manageWindow(_ req: Object) throws -> Object {
    let actions = ["move", "size", "minimize", "close"].filter { req[$0] != nil }
    guard actions.count == 1, let action = actions.first else { throw Failure("bad_window_op") }
    let win: AXUIElement
    if let raw = req["title"] {
      guard let title = raw as? String else { throw Failure("bad_window_op") }
      let found = windows.filter { attr($0, kAXTitleAttribute) as? String == title }
      guard found.count == 1, let first = found.first else { throw Failure("window_not_found") }
      win = first
    } else {
      guard let main else { throw Failure("no_window") }
      win = main
    }
    let before = try bounds(win)
    let id = try windowID(win, pid: app.processIdentifier, onScreen: false)
    func set(_ name: String, _ value: CFTypeRef) throws {
      var writable: DarwinBoolean = false
      guard AXUIElementIsAttributeSettable(win, name as CFString, &writable) == .success, writable.boolValue
      else { throw Failure("not_writable") }
      try require(AXUIElementSetAttributeValue(win, name as CFString, value) == .success, "ax_write_failed")
    }
    func settled(_ done: ((frame: CGRect, onScreen: Bool)?) -> Bool) -> Bool {
      for _ in 0..<40 where !done(windowState(id)) { usleep(50000) }
      return done(windowState(id))
    }
    func near(_ a: CGRect, _ b: CGRect) -> Bool {
      [a.minX - b.minX, a.minY - b.minY, a.width - b.width, a.height - b.height].allSatisfy { abs($0) <= 1 }
    }
    switch action {
    case "move", "size":
      guard let pair = req[action] as? [Double], pair.count == 2, pair.allSatisfy(\.isFinite),
        action == "move" || pair.allSatisfy({ $0 > 0 })
      else { throw Failure("bad_window_op") }
      try require(attr(win, kAXMinimizedAttribute) as? Bool != true, "window_minimized")
      var target = before
      var value: AXValue?
      if action == "move" {
        target.origin = CGPoint(x: pair[0], y: pair[1])
        value = AXValueCreate(.cgPoint, &target.origin)
      } else {
        target.size = CGSize(width: pair[0], height: pair[1])
        value = AXValueCreate(.cgSize, &target.size)
      }
      guard let value else { throw Failure("bad_window_op") }
      try set(action == "move" ? kAXPositionAttribute : kAXSizeAttribute, value)
      let confirmed = settled { state in
        guard let state, let now = try? bounds(win) else { return false }
        return near(state.frame, target) && near(now, target)
      }
      if let pinned, CFEqual(pinned, win) { pinnedBounds = try? bounds(win) }
      try require(confirmed, "window_unconfirmed")
      return frameInfo(win)
    case "minimize":
      guard let minimized = req["minimize"] as? Bool else { throw Failure("bad_window_op") }
      try set(kAXMinimizedAttribute, minimized as CFBoolean)
      let confirmed = settled { state in
        guard let state, attr(win, kAXMinimizedAttribute) as? Bool == minimized else { return false }
        return minimized ? !state.onScreen : state.onScreen && near(state.frame, before)
      }
      try require(confirmed, "window_unconfirmed")
      return ["minimized": minimized]
    default:
      try require(req["close"] as? Bool == true, "bad_window_op")
      guard let button = element(win, kAXCloseButtonAttribute), attr(button, kAXEnabledAttribute) as? Bool == true
      else { throw Failure("not_closable") }
      try require(AXUIElementPerformAction(button, kAXPressAction as CFString) == .success, "ax_action_failed")
      // An app may ask first, for example to save.
      // A closed window may linger off screen in the window server.
      let confirmed = settled { state in state?.onScreen != true && !windows.contains { CFEqual($0, win) } }
      try require(confirmed, "close_unconfirmed")
      return ["closed": true]
    }
  }

  // A menu bar item by its titles, pressed without opening the menus, so no shortcut is needed.
  func menu(_ raw: Any?) throws -> Object {
    guard let path = raw as? [String], path.count >= 2, !path.contains(where: \.isEmpty)
    else { throw Failure("bad_path") }
    guard var node = element(root, kAXMenuBarAttribute) else { throw Failure("no_menu_bar") }
    for title in path {
      // A menu bar item or a menu item holds its items in one AXMenu child.
      if attr(node, kAXRoleAttribute) as? String != "AXMenuBar" {
        let menus = (attr(node, kAXChildrenAttribute) as? [AXUIElement] ?? []).filter {
          attr($0, kAXRoleAttribute) as? String == "AXMenu"
        }
        guard menus.count == 1, let menu = menus.first else { throw Failure("menu_not_found") }
        node = menu
      }
      let items = (attr(node, kAXChildrenAttribute) as? [AXUIElement] ?? []).filter {
        attr($0, kAXTitleAttribute) as? String == title
      }
      guard items.count == 1, let item = items.first else { throw Failure("menu_not_found") }
      node = item
    }
    try require(attr(node, kAXEnabledAttribute) as? Bool == true, "menu_disabled")
    try check()
    try require(AXUIElementPerformAction(node, kAXPressAction as CFString) == .success, "ax_action_failed")
    return ["path": path]
  }

  func pointer(_ req: Object, _ op: String) throws {
    try postingInput { try pointerEvents(req, op) }
  }

  private func pointerEvents(_ req: Object, _ op: String) throws {
    guard let win = main else { throw Failure("no_window") }
    let b = try bounds(win)
    // Points, or pixels of a capture of the window.
    func point(_ name: String, _ pixelName: String) throws -> CGPoint {
      let scale = req[pixelName] == nil ? 1 : try displayScale(b)
      guard (req[name] == nil) != (req[pixelName] == nil),
        let raw = (req[name] ?? req[pixelName]) as? [Double], raw.count == 2
      else { throw Failure("bad_point") }
      let coords = raw.map { $0 / scale }
      guard coords[0] >= 0, coords[0] < b.width, coords[1] >= 0, coords[1] < b.height
      else { throw Failure("bad_point") }
      return CGPoint(x: b.minX + coords[0], y: b.minY + coords[1])
    }
    for (key, owner) in [
      ("button", "click"), ("count", "click"), ("hold", "click"), ("dx", "scroll"), ("dy", "scroll"),
    ]
    where req[key] != nil {
      try require(op == owner, "bad_\(owner == "scroll" ? "scroll" : key)")
    }
    let start = try point("at", "px")
    let end = op == "drag" ? try point("to", "toPx") : start
    let right = req["button"] != nil && req["button"] as? String != "left"
    try require(!right || req["button"] as? String == "right", "bad_button")
    guard let count = number(req["count"] ?? 1, 1...3), count.rounded() == count else { throw Failure("bad_count") }
    guard let hold = number(req["hold"] ?? 0, 0...10), hold == 0 || count == 1 else { throw Failure("bad_hold") }
    let wheel = try ["dx", "dy"].map {
      guard let delta = number(req[$0] ?? 0, -100_000...100_000), delta.rounded() == delta
      else { throw Failure("bad_scroll") }
      return Int(delta)
    }
    try require(op != "scroll" || wheel != [0, 0], "bad_scroll")
    func event(_ kind: CGEventType, _ pt: CGPoint, clicks: Int = 1) throws {
      guard
        let mouse = CGEvent(
          mouseEventSource: nil, mouseType: kind, mouseCursorPosition: pt,
          mouseButton: right ? .right : .left)
      else { throw Failure("mouse_event") }
      mouse.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
      mouse.post(tap: .cghidEventTap)
    }
    try check()
    try event(.mouseMoved, start)
    usleep(45000)
    try check()
    guard let current = main, CFEqual(current, win), try bounds(current) == b
    else { throw Failure("window_changed") }
    if op == "scroll" {
      // In pixels, down and right positive like a web page's scrollBy; a wheel event's are the reverse.
      var left = wheel
      while left != [0, 0] {
        let step = left.map { max(-40, min(40, $0)) }
        guard
          let event = CGEvent(
            scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: Int32(-step[1]),
            wheel2: Int32(-step[0]), wheel3: 0)
        else { throw Failure("scroll_event") }
        event.location = start
        event.post(tap: .cghidEventTap)
        left = zip(left, step).map { $0 - $1 }
        usleep(15000)
        try check()
      }
      usleep(80000)
      return
    }
    for click in 1...Int(count) {
      try event(right ? .rightMouseDown : .leftMouseDown, start, clicks: click)
      var last = start
      defer {
        try? event(right ? .rightMouseUp : .leftMouseUp, last, clicks: click)
        usleep(click == Int(count) ? 80000 : 30000)
      }
      usleep(25000)
      var held = 0.025
      while held < hold {
        try check()
        let slice = min(0.1, hold - held)
        usleep(useconds_t(slice * 1_000_000))
        held += slice
      }
      if op == "drag" {
        for i in 1...20 {
          try check()
          let t = CGFloat(i) / 20
          last = CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t)
          try event(.leftMouseDragged, last)
          usleep(18000)
        }
      }
    }
  }

  // Some windows take only real pointer events while their app is in front, iPhone Mirroring among
  // them: pointer events posted to the process reach it with no effect. So bring the app forward
  // for the input alone, then put the pointer and the previous front app back. Not while the person
  // is at work: their next key or click would land in the borrowed app.
  func borrowingFront(idle: Double, _ input: () throws -> Object) throws -> Object {
    let now = ProcessInfo.processInfo.systemUptime
    let quiet = now - (lastPersonInput().max() ?? 0)
    try require(quiet >= idle, "user_active")
    var reply = try postingInput { try borrowed(input) }
    reply["personIdle"] = (quiet * 100).rounded() / 100
    return reply
  }

  private func borrowed(_ input: () throws -> Object) throws -> Object {
    guard let pointer = CGEvent(source: nil)?.location else { throw Failure("pointer_unknown") }
    let previous = NSWorkspace.shared.frontmostApplication
    let wasFront = front
    if !wasFront {
      if app.isHidden { app.unhide() }
      _ = app.activate(options: [])
      for _ in 0..<25 where !front { usleep(40000) }
    }
    // Put things back whatever the input did, then report its failure.
    let outcome = Result { try input() }
    CGWarpMouseCursorPosition(pointer)
    var restored = true
    if !wasFront, let previous, !previous.isTerminated {
      _ = previous.activate(options: [])
      restored = false
      for _ in 0..<25 where !restored {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02))
        restored = NSWorkspace.shared.frontmostApplication?.processIdentifier == previous.processIdentifier
      }
    }
    var reply = try outcome.get()
    reply["borrowed"] = !wasFront
    reply["frontRestored"] = restored
    return reply
  }

  func run(_ req: Object) throws -> Object {
    guard let op = req["op"] as? String else { throw Failure("bad_request") }
    var idle: Double?
    if let restore = req["restore"] {
      guard let restore = restore as? Bool, ["click", "drag", "scroll", "key", "paste", "type"].contains(op)
      else { throw Failure("bad_restore") }
      if restore { idle = 3 }
    }
    if let raw = req["idle"] {
      guard idle != nil, let seconds = number(raw, 0...60) else { throw Failure("bad_idle") }
      idle = seconds
    }
    guard let idle else { return try perform(op, req) }
    try require(AXIsProcessTrusted(), "accessibility_required")
    return try borrowingFront(idle: idle) { try perform(op, req) }
  }

  private func perform(_ op: String, _ req: Object) throws -> Object {
    if req["requireWindow"] != nil {
      guard let frame = req["requireWindow"] as? Object, frame.count == 4
      else { throw Failure("bad_frame") }
      requiredWindow = frame
    }
    defer { requiredWindow = nil }
    if op != "status" { try require(AXIsProcessTrusted(), "accessibility_required") }
    if op == "activate" {
      if app.isHidden { app.unhide() }
      if !front { _ = app.activate(options: [.activateAllWindows]) }
      for _ in 0..<25 where !front { usleep(40000) }
      try check()
    }
    if op == "status" || op == "activate" {
      return [
        "pid": app.processIdentifier, "front": front, "main": frameInfo(main),
        "windows": windows.map { frameInfo($0) },
        "focused": frameInfo(focused), "trusted": AXIsProcessTrusted(),
      ]
    }
    if op == "tree" {
      guard let win = main else { throw Failure("no_window") }
      return ["nodes": try tree(win, values: true).map { $0.1 }]
    }
    if op == "get" {
      guard let win = main else { throw Failure("no_window") }
      return details(try match(win, req))
    }
    if op == "quit" {
      guard let timeout = number(req["timeout"] ?? 10, 0...60) else { throw Failure("bad_timeout") }
      // As Cmd+Q does: the app may ask to save, or refuse.
      try require(app.terminate(), "quit_refused")
      let deadline = Date(timeIntervalSinceNow: timeout)
      while !app.isTerminated && Date() < deadline { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05)) }
      try require(app.isTerminated, "quit_refused")
      return ["quit": true]
    }
    if op == "wait" {
      return try wait({ main }, req)
    }
    if op == "window" {
      return try manageWindow(req)
    }
    if op == "capture" {
      guard let win = main else { throw Failure("no_window") }
      return try capture(try windowID(win, pid: app.processIdentifier), req)
    }
    try check()
    switch op {
    case "pin":
      guard let win = main else { throw Failure("no_window") }
      pinned = win
      pinnedBounds = try bounds(win)
      try check()
      return frameInfo(win)
    case "press":
      let action = req["action"] ?? kAXPressAction
      guard let action = action as? String,
        [
          kAXPressAction, kAXShowMenuAction, kAXIncrementAction, kAXDecrementAction, kAXRaiseAction,
          kAXConfirmAction, kAXCancelAction,
        ].contains(action)
      else { throw Failure("bad_action") }
      guard let win = main else { throw Failure("no_window") }
      let el = try match(win, req)
      try require(actions(el).contains(action), "action_unsupported")
      try check()
      try require(AXUIElementPerformAction(el, action as CFString) == .success, "ax_action_failed")
      return value(el).map { ["value": $0] } ?? [:]
    case "focus":
      guard let win = main else { throw Failure("no_window") }
      let el = try match(win, req)
      try check()
      try require(
        AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success,
        "ax_action_failed")
    case "menu": return try menu(req["path"])
    case "key": try key(req["key"] as? String ?? "")
    case "type": try type(req["text"])
    case "scroll" where req["match"] != nil:
      guard let win = main else { throw Failure("no_window") }
      for key in ["at", "px", "dx", "dy"] { try require(req[key] == nil, "bad_scroll") }
      let (bar, fraction) = try scrollBar(try match(win, req), req)
      try check()
      try require(
        AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, fraction) == .success, "ax_write_failed")
      usleep(100000)
      return try scrolled(bar, fraction)
    case "click", "drag", "scroll": try pointer(req, op)
    case "copy":
      return try clipboard { board, owned in
        try key("cmd+c")
        for _ in 0..<20 where board.changeCount == owned { usleep(20000) }
        let afterCopy = board.changeCount
        let changed = afterCopy != owned
        owned = afterCopy
        try check()
        try require(board.changeCount == afterCopy, "clipboard_changed")
        let files =
          (board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])
          as? [URL] ?? []).map(\.path)
        return [
          "copied": changed, "files": files, "text": board.string(forType: .string) ?? "",
          "items": board.pasteboardItems?.count ?? 0,
        ]
      }
    case "paste":
      let items: [NSPasteboardWriting]
      if let text = req["text"] as? String, !text.isEmpty, req["files"] == nil {
        items = [text as NSString]
      } else if let paths = req["files"] as? [String], !paths.isEmpty, req["text"] == nil {
        items = try paths.map {
          try require(
            $0.hasPrefix("/") && FileManager.default.isReadableFile(atPath: $0), "bad_file")
          return NSURL(fileURLWithPath: $0)
        }
      } else {
        throw Failure("bad_payload")
      }
      return try clipboard { board, owned in
        let ok = board.writeObjects(items)
        owned = board.changeCount
        try require(ok, "clipboard_write")
        try key("cmd+v")
        requiredWindow = nil  // A paste may resize a search panel.
        usleep(600000)
        try require(board.changeCount == owned, "clipboard_changed")
        try check()
        return [:]
      }
    default: throw Failure("unknown_op")
    }
    return [:]
  }
}

// Opens the app unless it runs, without bringing it forward, and waits until it has finished
// launching. Found by bundle ID, or at a path whose bundle has that ID.
@MainActor func launch(_ bundle: String, path: String?) throws -> Object {
  let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundle)
  if let app = running.first {
    try require(running.count == 1, "ambiguous_app")
    return ["pid": app.processIdentifier, "launched": false]
  }
  let url: URL
  if let path {
    url = URL(fileURLWithPath: path)
    guard path.hasPrefix("/"), url.pathExtension == "app", Bundle(url: url)?.bundleIdentifier == bundle
    else { throw Failure("bad_app") }
  } else {
    guard let found = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else {
      throw Failure("not_installed")
    }
    url = found
  }
  let config = NSWorkspace.OpenConfiguration()
  config.activates = false
  let failed = OSAllocatedUnfairLock(initialState: false)
  NSWorkspace.shared.openApplication(at: url, configuration: config) { _, error in
    if error != nil { failed.withLock { $0 = true } }
  }
  let deadline = Date(timeIntervalSinceNow: 30)
  while Date() < deadline && !failed.withLock({ $0 }) {
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
    if let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first, app.isFinishedLaunching {
      return ["pid": app.processIdentifier, "launched": true]
    }
  }
  throw Failure(failed.withLock { $0 } ? "launch_failed" : "launch_timeout")
}

// Windows at the normal level of every app, front to back. CG sees windows the AX API cannot name,
// and its window ID is what --background takes. Titles need Screen Recording. Off screen (minimized,
// hidden, another Space) only titled ones: apps keep many untitled helper windows there.
@MainActor func windowList() -> Object {
  var bundles: [pid_t: String] = [:]
  let rows = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [Object] ?? []
  let windows: [Object] = rows.compactMap { row in
    guard row[kCGWindowLayer as String] as? Int == 0, let id = row[kCGWindowNumber as String] as? UInt32,
      let pid = row[kCGWindowOwnerPID as String] as? pid_t,
      let rect = row[kCGWindowBounds as String] as? NSDictionary,
      let frame = CGRect(dictionaryRepresentation: rect)
    else { return nil }
    let title = row[kCGWindowName as String] as? String ?? ""
    let onScreen = row[kCGWindowIsOnscreen as String] as? Bool ?? false
    guard onScreen || !title.isEmpty else { return nil }
    var window: Object = [
      "id": id, "pid": pid, "x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height,
      "onScreen": onScreen, "title": title,
    ]
    if bundles[pid] == nil { bundles[pid] = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? "" }
    if let bundle = bundles[pid], !bundle.isEmpty { window["bundle"] = bundle }
    if let app = row[kCGWindowOwnerName as String] as? String { window["app"] = app }
    return window
  }
  return ["windows": windows, "titles": CGPreflightScreenCaptureAccess()]
}

@MainActor func run() throws {
  var args = Array(CommandLine.arguments.dropFirst())
  if args.isEmpty || args == ["--help"] {
    print(
      """
      macctl windows                    every app's windows, front to back, with the IDs --background takes
      macctl BUNDLE launch [APP_PATH]   open the app unless it runs, without bringing it forward
      macctl BUNDLE [--pid N] [status|tree|activate|quit]
      macctl BUNDLE [--pid N] --background WINDOW_ID [--allow-focus-change] [status|tree]
      Background ops: status, tree, get (match), wait, capture (path), press (match, optional within),
                      compose/clear (match, text, ready), scroll (match, fraction, axis),
                      Numbers select (cell) and scroll (fraction).
      Without a verb: one JSON object per line on stdin. Stops at the first error.
      Ops: status, tree, activate, pin, get (match), wait (match, until or field and equals, timeout),
           press (match, action), focus (match), menu (path),
           window (move, size, minimize or close; optional title), quit (timeout), key (key), click (at or px, button,
           count, hold), drag (at or px, to or toPx), scroll (at or px, dx, dy; or match, fraction, axis), paste (text or files),
           type (text), copy, capture (path).
      Default mode requires the frontmost app for input. click, drag, scroll, key, paste and type with
      "restore":true bring it forward for the input, then put back the pointer and the previous
      front app; not within "idle" seconds (default 3) of the person's input.
      """)
    return
  }
  if args.first == "windows" {
    try require(args.count == 1, "usage")
    emit(["ok": true, "result": windowList()])
    return
  }
  let bundle = args.removeFirst()
  if args.first == "launch" {
    try require(args.count <= 2, "usage")
    emit(["ok": true, "result": try launch(bundle, path: args.count == 2 ? args[1] : nil)])
    return
  }
  var pid: Int32?
  if args.first == "--pid" {
    guard args.count >= 2, let id = Int32(args[1]), id > 0 else { throw Failure("bad_pid") }
    pid = id
    args.removeFirst(2)
  }
  let target = try Target(bundle, pid: pid)
  let background: Background?
  if args.first == "--background" {
    guard args.count >= 2, let id = UInt32(args[1]), id > 0 else { throw Failure("bad_window") }
    args.removeFirst(2)
    let flexible = args.first == "--allow-focus-change"
    if flexible { args.removeFirst() }
    background = try Background(target, id: id, allowFocusChange: flexible)
  } else {
    background = nil
  }
  func perform(_ req: Object) throws -> Object {
    if let background { return try background.run(req) }
    return try target.run(req)
  }
  if !args.isEmpty {
    try require(args.count == 1 && ["status", "tree", "activate", "quit"].contains(args[0]), "usage")
    emit(["ok": true, "result": try perform(["op": args[0]])])
    return
  }
  while let line = readLine() {
    try autoreleasepool {
      guard let req = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? Object
      else { throw Failure("bad_request") }
      emit(["ok": true, "result": try perform(req)])
    }
  }
}

do { try run() } catch {
  emit(["ok": false, "error": (error as? Failure)?.code ?? "invalid_json"])
  exit(1)
}
