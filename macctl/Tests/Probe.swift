import AppKit

func log(_ line: String) { FileHandle.standardOutput.write(Data("\(line)\n".utf8)) }

@MainActor final class Receiver: NSObject, NSTextFieldDelegate {
  let field: NSTextField
  init(_ field: NSTextField) { self.field = field }
  func controlTextDidChange(_ note: Notification) { log("text \(field.stringValue)") }
  @objc func finish() { log("clicked Finish") }
  @objc func submit() {
    log("submitted \(field.stringValue)")
    field.window?.title = "Submitted"
    field.stringValue = ""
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
app.mainMenu = menu
let window = NSWindow(
  contentRect: NSRect(x: 160, y: 140, width: 410, height: 140), styleMask: [.titled, .closable],
  backing: .buffered, defer: false)
window.title = "Test macctl"
let field = NSTextField(frame: NSRect(x: 15, y: 60, width: 350, height: 31))
field.identifier = NSUserInterfaceItemIdentifier("probe")
window.contentView?.addSubview(field)
let button = NSButton(checkboxWithTitle: "Finish", target: nil, action: nil)
button.frame = NSRect(x: 10, y: 8, width: 90, height: 31)
window.contentView?.addSubview(button)
let receiver = Receiver(field)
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
  window.makeKeyAndOrderFront(nil)
}
app.run()
