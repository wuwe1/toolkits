import AppKit
import AVFoundation

let usage = """
porthole: your camera in a floating circle, above every window.

usage: porthole [options]
  --size N              diameter in points (default 220)
  --at POSITION         top-left | top | top-right | bottom-left | bottom | bottom-right,
                        or X,Y: the circle's top-left corner, in points from the
                        screen's top-left (default bottom-right)
  --margin N            distance from the screen edge (default 32)
  --camera NAME         use the first camera whose name contains NAME
  --no-mirror           show the image as the camera sees it
  --border N            ring width (default 3; 0 for none)
  --border-color HEX    ring colour, e.g. ffffff or ff5a5f (default ffffff)
  --list                list cameras and exit
  -h, --help

in the circle: drag to move, scroll or pinch to resize, double-click to
hide the ring, Esc or right-click > Quit to quit (or Ctrl-C here).
"""

struct Options {
    var size: CGFloat = 220
    var at = "bottom-right"
    var point: CGPoint?
    var margin: CGFloat = 32
    var camera: String?
    var mirror = true
    var border: CGFloat = 3
    var borderColor = NSColor.white
    var list = false
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(("porthole: " + message + "\n").data(using: .utf8)!)
    exit(1)
}

func color(hex: String) -> NSColor? {
    let s = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
    return NSColor(
        srgbRed: CGFloat((v >> 16) & 0xff) / 255,
        green: CGFloat((v >> 8) & 0xff) / 255,
        blue: CGFloat(v & 0xff) / 255,
        alpha: 1)
}

func parse(_ args: [String]) -> Options {
    var o = Options()
    var it = args.makeIterator()
    func value(_ flag: String) -> String {
        guard let v = it.next() else { fail("\(flag) needs a value; see --help") }
        return v
    }
    func number(_ flag: String) -> CGFloat {
        let v = value(flag)
        guard let n = Double(v), n >= 0 else { fail("\(flag) takes a number, got \"\(v)\"") }
        return CGFloat(n)
    }
    let positions = ["top-left", "top", "top-right", "bottom-left", "bottom", "bottom-right"]
    while let a = it.next() {
        switch a {
        case "--size": o.size = number(a)
        case "--at":
            o.at = value(a)
            let xy = o.at.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
            if xy.count == 2 { o.point = CGPoint(x: xy[0], y: xy[1]); continue }
            guard positions.contains(o.at) else {
                fail("--at takes one of \(positions.joined(separator: ", ")) or X,Y like 900,120, got \"\(o.at)\"")
            }
        case "--margin": o.margin = number(a)
        case "--camera": o.camera = value(a)
        case "--no-mirror": o.mirror = false
        case "--border": o.border = number(a)
        case "--border-color":
            let v = value(a)
            guard let c = color(hex: v) else { fail("--border-color takes six hex digits like ff5a5f, got \"\(v)\"") }
            o.borderColor = c
        case "--list": o.list = true
        case "-h", "--help": print(usage); exit(0)
        default: fail("unknown option \"\(a)\"; see --help")
        }
    }
    return o
}

func cameras() -> [AVCaptureDevice] {
    AVCaptureDevice.DiscoverySession(
        deviceTypes: [.builtInWideAngleCamera, .external, .continuityCamera],
        mediaType: .video,
        position: .unspecified
    ).devices
}

final class Panel: NSPanel {
    override var canBecomeKey: Bool { true }
}

final class Bubble: NSView {
    let preview: AVCaptureVideoPreviewLayer
    let ringLayer = CALayer()
    let ring: CGFloat
    var onResize: ((CGFloat) -> Void)?

    init(session: AVCaptureSession, size: CGFloat, ring: CGFloat, ringColor: NSColor) {
        preview = AVCaptureVideoPreviewLayer(session: session)
        self.ring = ring
        super.init(frame: NSRect(x: 0, y: 0, width: size, height: size))
        wantsLayer = true
        let root = CALayer()
        // The preview layer must clip itself: its video escapes a parent's
        // corner mask, which left a square image behind a round ring.
        preview.videoGravity = .resizeAspectFill
        preview.masksToBounds = true
        preview.backgroundColor = NSColor.black.cgColor
        ringLayer.borderColor = ringColor.cgColor
        ringLayer.borderWidth = ring
        root.addSublayer(preview)
        root.addSublayer(ringLayer)
        layer = root
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func layout() {
        super.layout()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for l in [preview, ringLayer] {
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
            ringLayer.borderWidth = ringLayer.borderWidth > 0 ? 0 : ring
        } else {
            window?.performDrag(with: event)
        }
    }

    override func scrollWheel(with event: NSEvent) { onResize?(event.scrollingDeltaY) }
    override func magnify(with event: NSEvent) { onResize?(event.magnification * 200) }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { NSApp.terminate(nil) } else { super.keyDown(with: event) }
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = NSMenu()
        menu.addItem(withTitle: "Quit porthole", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        return menu
    }
}

final class App: NSObject, NSApplicationDelegate {
    let options: Options
    let session = AVCaptureSession()
    var panel: Panel!

    init(options: Options) { self.options = options }

    func applicationDidFinishLaunching(_ notification: Notification) {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            start()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async {
                    if granted { self.start() } else { self.denied() }
                }
            }
        default:
            denied()
        }
    }

    func denied() -> Never {
        fail("no camera access. Allow your terminal app in System Settings > Privacy & Security > Camera, then run porthole again.")
    }

    func start() {
        let all = cameras()
        let device: AVCaptureDevice?
        if let name = options.camera {
            device = all.first { $0.localizedName.localizedCaseInsensitiveContains(name) }
            if device == nil {
                fail("no camera matches \"\(name)\". Cameras: \(all.map(\.localizedName).joined(separator: ", "))")
            }
        } else {
            device = all.first { $0.deviceType == .builtInWideAngleCamera } ?? all.first
        }
        guard let device else { fail("no camera found") }
        guard let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else {
            fail("cannot open \"\(device.localizedName)\"; another app may be holding it")
        }
        session.beginConfiguration()
        session.sessionPreset = .high
        session.addInput(input)
        session.commitConfiguration()

        let bubble = Bubble(session: session, size: options.size, ring: options.border, ringColor: options.borderColor)
        if let connection = bubble.preview.connection, connection.isVideoMirroringSupported {
            connection.automaticallyAdjustsVideoMirroring = false
            connection.isVideoMirrored = options.mirror
        }

        panel = Panel(
            contentRect: frame(size: options.size),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.isMovableByWindowBackground = true
        panel.contentView = bubble
        bubble.onResize = { [weak self] delta in self?.resize(by: delta) }
        panel.orderFrontRegardless()

        DispatchQueue.global(qos: .userInitiated).async { self.session.startRunning() }
        print("porthole: showing \"\(device.localizedName)\". Esc or Ctrl-C to quit.")
    }

    func frame(size: CGFloat) -> NSRect {
        let screen = NSScreen.main ?? NSScreen.screens[0]
        if let p = options.point {
            // AppKit counts y up from the bottom; the option counts down from the top.
            return NSRect(x: screen.frame.minX + p.x, y: screen.frame.maxY - p.y - size, width: size, height: size)
        }
        let area = screen.visibleFrame
        let m = options.margin
        let x: CGFloat
        switch options.at {
        case "top-left", "bottom-left": x = area.minX + m
        case "top", "bottom": x = area.midX - size / 2
        default: x = area.maxX - m - size
        }
        let y = options.at.hasPrefix("top") ? area.maxY - m - size : area.minY + m
        return NSRect(x: x, y: y, width: size, height: size)
    }

    func resize(by delta: CGFloat) {
        let old = panel.frame
        let size = min(max(old.width + delta, 80), 900)
        guard size != old.width else { return }
        let rect = NSRect(x: old.midX - size / 2, y: old.midY - size / 2, width: size, height: size)
        panel.setFrame(rect, display: true)
    }

    func applicationWillTerminate(_ notification: Notification) { session.stopRunning() }
}

setvbuf(stdout, nil, _IOLBF, 0)
let options = parse(Array(CommandLine.arguments.dropFirst()))
if options.list {
    let all = cameras()
    if all.isEmpty { fail("no camera found") }
    for d in all { print(d.localizedName) }
    exit(0)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = App(options: options)
app.delegate = delegate
signal(SIGINT) { _ in exit(0) }
app.run()
