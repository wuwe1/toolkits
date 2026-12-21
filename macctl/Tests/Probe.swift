import AppKit

func log(_ line: String) { FileHandle.standardOutput.write(Data("\(line)\n".utf8)) }

@MainActor final class Receiver: NSObject, NSTextFieldDelegate, NSMenuDelegate {
  let field: NSTextField
  init(_ field: NSTextField) { self.field = field }
  func controlTextDidChange(_ note: Notification) {
    if let secret = note.object as? NSSecureTextField {
      log("secret \(secret.stringValue.count)")
    } else {
      log("text \(field.stringValue)")
    }
  }
  @objc func finish() { log("clicked Finish") }
  @objc func step(_ sender: NSStepper) { log("stepper \(sender.integerValue)") }
  @objc func inspect() { log("menu Inspect") }
  @objc func menuLog() { log("menu Log") }
  @objc func menuDeep() { log("menu Deep") }
  @objc func confirm() { log("confirmed \(field.stringValue)") }
  func menuWillOpen(_ menu: NSMenu) { log("menu opened") }
  func menuDidClose(_ menu: NSMenu) { log("menu closed") }
  // A label that shows up 0.6 s after the press and goes 0.6 s after that, for wait.
  @objc func later() {
    let label = NSTextField(labelWithString: "ready")
    label.frame = NSRect(x: 220, y: 12, width: 80, height: 22)
    label.identifier = NSUserInterfaceItemIdentifier("later")
    Timer.scheduledTimer(withTimeInterval: 0.6, repeats: false) { _ in
      MainActor.assumeIsolated { self.field.superview?.addSubview(label) }
    }
    Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { _ in
      MainActor.assumeIsolated { label.removeFromSuperview() }
    }
  }
  @objc func submit() {
    log("submitted \(field.stringValue)")
    field.window?.title = "Submitted"
    field.stringValue = ""
  }
}
// Logs the pointer input it gets: clicks with their count, right clicks, and how long a press was held.
final class Pad: NSView {
  var pressed = Date()
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {
    pressed = Date()
    log("pad down \(event.clickCount)")
  }
  override func mouseUp(with event: NSEvent) { log(String(format: "pad up %.2f", Date().timeIntervalSince(pressed))) }
  override func rightMouseDown(with event: NSEvent) { log("pad right") }
}

final class Page: NSView {
  override var isFlipped: Bool { true }
}

// Refuses to quit while its field says "keep", as an app with unsaved work asks first.
final class Delegate: NSObject, NSApplicationDelegate {
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard field.stringValue != "keep" else {
      log("quit refused")
      return .terminateCancel
    }
    log("quit")
    return .terminateNow
  }
}

let app = NSApplication.shared
let background = CommandLine.arguments.contains("--background")
app.setActivationPolicy(background ? .accessory : .regular)
let menu = NSMenu()
let edit = NSMenu()
for (name, op, key) in [
  ("Select All", "selectAll:", "a"), ("Copy", "copy:", "c"), ("Paste", "paste:", "v"),
] {
  edit.addItem(withTitle: name, action: NSSelectorFromString(op), keyEquivalent: key)
}
menu.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
let tools = NSMenu()
let more = NSMenu()
tools.addItem(withTitle: "Off", action: nil, keyEquivalent: "")
tools.addItem(withTitle: "More", action: nil, keyEquivalent: "").submenu = more
menu.addItem(withTitle: "Tools", action: nil, keyEquivalent: "").submenu = tools
app.mainMenu = menu
let window = NSWindow(
  contentRect: NSRect(x: 160, y: 140, width: 650, height: 140), styleMask: [.titled, .closable],
  backing: .buffered, defer: false)
window.title = "Test macctl"
let field = NSTextField(frame: NSRect(x: 15, y: 60, width: 350, height: 31))
field.identifier = NSUserInterfaceItemIdentifier("probe")
window.contentView?.addSubview(field)
let button = NSButton(checkboxWithTitle: "Finish", target: nil, action: nil)
button.frame = NSRect(x: 10, y: 8, width: 90, height: 31)
window.contentView?.addSubview(button)
let pad = Pad(frame: NSRect(x: 420, y: 8, width: 100, height: 124))
pad.setAccessibilityElement(true)
pad.setAccessibilityRole(.group)
pad.setAccessibilityIdentifier("pad")
pad.setAccessibilityLabel("Pad")
window.contentView?.addSubview(pad)
let scroller = NSScrollView(frame: NSRect(x: 530, y: 8, width: 110, height: 124))
scroller.setAccessibilityIdentifier("scroller")
scroller.hasVerticalScroller = true
scroller.documentView = Page(frame: NSRect(x: 0, y: 0, width: 100, height: 2000))
scroller.contentView.postsBoundsChangedNotifications = true
window.contentView?.addSubview(scroller)
let scrolled = NotificationCenter.default.addObserver(
  forName: NSView.boundsDidChangeNotification, object: scroller.contentView, queue: .main
) { _ in
  MainActor.assumeIsolated { log("scrolled \(Int(scroller.contentView.bounds.minY))") }
}
let receiver = Receiver(field)
let delegate = Delegate()
app.delegate = delegate
field.delegate = receiver
let keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
  log("key \(event.keyCode)")
  return event
}
if background {
  let submit = NSButton(title: "Submit", target: receiver, action: #selector(Receiver.submit))
  submit.frame = NSRect(x: 112, y: 8, width: 100, height: 31)
  submit.isEnabled = false
  window.contentView?.addSubview(submit)
  window.orderBack(nil)
  log("\(window.windowNumber)")
  Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
    MainActor.assumeIsolated {
      submit.isEnabled = !field.stringValue.isEmpty
      if button.state == .on {
        log("checked")
        button.state = .off
      }
    }
  }
} else {
  button.target = receiver
  button.action = #selector(Receiver.finish)
  let stepper = NSStepper(frame: NSRect(x: 320, y: 10, width: 19, height: 27))
  stepper.identifier = NSUserInterfaceItemIdentifier("stepper")
  stepper.maxValue = 10
  stepper.target = receiver
  stepper.action = #selector(Receiver.step(_:))
  window.contentView?.addSubview(stepper)
  pad.menu = NSMenu()
  pad.menu?.addItem(withTitle: "Inspect", action: #selector(Receiver.inspect), keyEquivalent: "").target = receiver
  pad.menu?.delegate = receiver
  tools.addItem(withTitle: "Log", action: #selector(Receiver.menuLog), keyEquivalent: "").target = receiver
  more.addItem(withTitle: "Deep", action: #selector(Receiver.menuDeep), keyEquivalent: "").target = receiver
  field.target = receiver
  field.action = #selector(Receiver.confirm)
  let spare = NSWindow(
    contentRect: NSRect(x: 160, y: 400, width: 240, height: 120),
    styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
  spare.title = "Spare"
  spare.isReleasedWhenClosed = false
  for (name, what) in [
    (NSWindow.didMiniaturizeNotification, "minimized"), (NSWindow.didDeminiaturizeNotification, "restored"),
    (NSWindow.willCloseNotification, "closed"),
  ] {
    NotificationCenter.default.addObserver(forName: name, object: spare, queue: .main) { _ in log("spare \(what)") }
  }
  spare.orderFront(nil)
  let secret = NSSecureTextField(frame: NSRect(x: 15, y: 100, width: 200, height: 24))
  secret.identifier = NSUserInterfaceItemIdentifier("secret")
  secret.delegate = receiver
  window.contentView?.addSubview(secret)
  // While the front app's password field has focus, macctl cannot bring another app forward; the
  // borrowing tests hold a second Probe in front, so it starts in the plain field.
  window.initialFirstResponder = field
  let later = NSButton(title: "Later", target: receiver, action: #selector(Receiver.later))
  later.frame = NSRect(x: 112, y: 8, width: 100, height: 31)
  window.contentView?.addSubview(later)
  window.makeKeyAndOrderFront(nil)
}
app.run()
