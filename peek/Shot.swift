// A photo from the camera circle: ⌘⇧2 anywhere, saved where the system's screenshots go.
@preconcurrency import AVFoundation
import AppKit
import Carbon.HIToolbox

// Carbon's hot key, not a global NSEvent monitor: the monitor needs Accessibility or Input
// Monitoring, and lets the keystroke through to the app in front
@MainActor final class HotKey {
  private static var pressed: (() -> Void)?
  private static var handler: EventHandlerRef?
  private var key: EventHotKeyRef?

  // nil when another app holds the keys
  init?(keyCode: Int, modifiers: Int, _ action: @escaping () -> Void) {
    if Self.handler == nil {
      var kind = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
      let status = InstallEventHandler(
        GetEventDispatcherTarget(),
        { _, _, _ in
          MainActor.assumeIsolated { HotKey.pressed?() }  // Carbon calls on the main thread
          return noErr
        }, 1, &kind, nil, &Self.handler)
      guard status == noErr else { return nil }
    }
    let id = EventHotKeyID(signature: 0x5045_454b, id: 1)  // PEEK
    guard
      RegisterEventHotKey(
        UInt32(keyCode), UInt32(modifiers), id, GetEventDispatcherTarget(), OptionBits(kEventHotKeyExclusive), &key)
        == noErr
    else { return nil }
    Self.pressed = action
  }

  func remove() {
    if let key { UnregisterEventHotKey(key) }
    key = nil
    Self.pressed = nil
  }
}

func shotFolder() -> URL {
  let set = UserDefaults(suiteName: "com.apple.screencapture")?.string(forKey: "location")
  return screenshotFolder(set, home: FileManager.default.homeDirectoryForCurrentUser) {
    var directory: ObjCBool = false
    return FileManager.default.fileExists(atPath: $0, isDirectory: &directory) && directory.boolValue
  }
}

final class PhotoSaver: NSObject, AVCapturePhotoCaptureDelegate, Sendable {
  let done: @Sendable (Bool) -> Void
  init(_ done: @escaping @Sendable (Bool) -> Void) { self.done = done }

  func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
    guard error == nil, let data = photo.fileDataRepresentation() else { return done(false) }
    let url = shotFolder().appendingPathComponent(shotName(Date(), in: .current))
    do {
      try data.write(to: url, options: .withoutOverwriting)
      done(true)
    } catch {
      done(false)
    }
  }
}
