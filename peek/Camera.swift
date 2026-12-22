// The camera: a borderless circle above everything, full-screen apps too, that never takes the
// focus. Apart from the stack: a face for viewers should not end up behind a card.
@preconcurrency import AVFoundation
import AppKit
import Carbon.HIToolbox

func cameraDevices() -> [AVCaptureDevice] {
  AVCaptureDevice.DiscoverySession(
    deviceTypes: [.builtInWideAngleCamera, .external, .continuityCamera], mediaType: .video, position: .unspecified
  ).devices
}

final class CameraPanel: NSPanel {
  override var canBecomeKey: Bool { true }
}

@MainActor final class Bubble: NSView {
  let preview: AVCaptureVideoPreviewLayer
  let ring = CALayer()
  let flash = CALayer()
  var close: () -> Void = {}
  var grow: (CGFloat) -> Void = { _ in }
  var shoot: () -> Void = {}

  init(session: AVCaptureSession) {
    // The preview layer clips itself: its video escapes a parent's corner mask, which left a
    // square image behind a round ring
    preview = AVCaptureVideoPreviewLayer(session: session)
    preview.videoGravity = .resizeAspectFill
    preview.masksToBounds = true
    preview.backgroundColor = NSColor.black.cgColor
    super.init(frame: .zero)
    ring.borderColor = NSColor.white.cgColor
    ring.borderWidth = 3
    let root = CALayer()
    root.addSublayer(preview)
    root.addSublayer(ring)
    flash.opacity = 0
    root.addSublayer(flash)
    layer = root
    wantsLayer = true
  }

  required init?(coder: NSCoder) { nil }

  override func layout() {
    super.layout()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for l in [preview, ring, flash] {
      l.frame = bounds
      l.cornerRadius = bounds.width / 2
    }
    CATransaction.commit()
    window?.invalidateShadow()
  }

  override var acceptsFirstResponder: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {
    if event.clickCount == 2 {
      ring.borderWidth = ring.borderWidth > 0 ? 0 : 3
    } else {
      window?.performDrag(with: event)
    }
  }
  override func scrollWheel(with event: NSEvent) { grow(event.scrollingDeltaY) }
  override func magnify(with event: NSEvent) { grow(event.magnification * 200) }
  override func keyDown(with event: NSEvent) {
    if event.keyCode == 53 { close() } else { super.keyDown(with: event) }  // Esc
  }
  override func menu(for event: NSEvent) -> NSMenu? {
    let menu = NSMenu()
    let photo = NSMenuItem(title: "Take Photo (⌘⇧2)", action: #selector(shootItem), keyEquivalent: "")
    photo.target = self
    menu.addItem(photo)
    let item = NSMenuItem(title: "Close", action: #selector(closeItem), keyEquivalent: "")
    item.target = self
    menu.addItem(item)
    return menu
  }
  @objc func closeItem() { close() }
  @objc func shootItem() { shoot() }

  func blink(_ color: NSColor) {
    flash.backgroundColor = color.cgColor
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 0.9
    fade.toValue = 0
    fade.duration = 0.35
    flash.add(fade, forKey: "blink")
  }
}

@MainActor final class CameraWindow {
  let session = AVCaptureSession()
  let photos = AVCapturePhotoOutput()
  private var savers: [Int64: PhotoSaver] = [:]
  private var hotKey: HotKey?
  let panel: CameraPanel
  private(set) var info: CardInfo

  init(device id: String, placement: Placement, onClose: @escaping () -> Void) throws {
    guard let device = AVCaptureDevice(uniqueID: id) else { throw Failure("the camera is gone") }
    let input: AVCaptureDeviceInput
    do { input = try AVCaptureDeviceInput(device: device) } catch {
      throw Failure("the camera cannot be opened: \(error.localizedDescription)")
    }
    info = CardInfo(id: "camera", kind: .camera, name: device.localizedName)
    session.beginConfiguration()
    // the camera's full resolution, so small print held up to it can be read in a photo
    session.sessionPreset = session.canSetSessionPreset(.photo) ? .photo : .high
    guard session.canAddInput(input) else { throw Failure("the camera is in use") }
    session.addInput(input)
    guard session.canAddOutput(photos) else { throw Failure("the camera cannot take photos") }
    session.addOutput(photos)
    session.commitConfiguration()
    let bubble = Bubble(session: session)
    if let connection = bubble.preview.connection, connection.isVideoMirroringSupported {  // as in a mirror
      connection.automaticallyAdjustsVideoMirroring = false
      connection.isVideoMirrored = true
    }
    let diameter = placement.size ?? 220
    let s = NSScreen.main ?? NSScreen.screens[0]
    let frame = place(
      placement.at ?? "bottom-right", CGSize(width: diameter, height: diameter), screen: s.frame,
      visible: s.visibleFrame)
    panel = CameraPanel(
      contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.level = .statusBar
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    panel.hidesOnDeactivate = false
    panel.contentView = bubble
    bubble.close = onClose
    bubble.shoot = { [weak self] in self?.shoot() }
    bubble.grow = { [weak panel] delta in
      // larger or smaller about the centre
      guard let panel else { return }
      let old = panel.frame
      let size = min(max(old.width + delta, 80), 1600)
      if size != old.width {
        panel.setFrame(NSRect(x: old.midX - size / 2, y: old.midY - size / 2, width: size, height: size), display: true)
      }
    }
  }

  // startRunning blocks until the camera runs, or gives up
  func start() async throws {
    final class Box: @unchecked Sendable { let session: AVCaptureSession; init(_ s: AVCaptureSession) { session = s } }
    let box = Box(session)
    let running = await Task.detached(priority: .userInitiated) {
      box.session.startRunning()
      return box.session.isRunning
    }.value
    guard running else { throw Failure("the camera did not start; another app may be using it") }
    panel.orderFrontRegardless()
    hotKey = HotKey(keyCode: kVK_ANSI_2, modifiers: cmdKey | shiftKey) { [weak self] in self?.shoot() }
    info.shortcut = hotKey == nil ? nil : "cmd+shift+2"
  }

  // White when saved, red when not. The photo is not mirrored, unlike the circle: print reads right.
  func shoot() {
    guard session.isRunning else { return }
    let settings = AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg])
    let id = settings.uniqueID
    let saver = PhotoSaver { [weak self] saved in
      Task { @MainActor in
        self?.savers[id] = nil
        (self?.panel.contentView as? Bubble)?.blink(saved ? .white : .systemRed)
        if !saved { NSSound.beep() }
      }
    }
    savers[id] = saver  // the output does not keep its delegate
    photos.capturePhoto(with: settings, delegate: saver)
  }

  func close() {
    hotKey?.remove()
    hotKey = nil
    let box = session
    panel.orderOut(nil)
    DispatchQueue.global().async { [box] in box.stopRunning() }
  }
}
