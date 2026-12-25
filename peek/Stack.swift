// The stack's process: every window and video card in one non-activating panel, and the camera in
// its own, answering the command over a socket. It leaves with the last of them.
@preconcurrency import AVFoundation
import AppKit
import Carbon.HIToolbox
import Observation
@preconcurrency import ScreenCaptureKit
import SwiftUI

struct Failure: Error, LocalizedError {
  let message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}

// The room around the cards inside the panel, for their shadows
let pad: CGFloat = 16
let spring = Animation.spring(duration: 0.32, bounce: 0.12)

// A window's frames, straight into a layer on a queue of their own: Core Animation takes contents
// from any thread inside an explicit transaction, so the main thread never sees a frame
final class Capture: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  let picture: CALayer
  let queue = DispatchQueue(label: "peek.capture", qos: .userInteractive)
  let onShape: @Sendable (CGSize) -> Void
  let onStop: @Sendable () -> Void
  private var shape: CGSize  // on the queue only

  init(
    picture: CALayer, shape: CGSize, onShape: @escaping @Sendable (CGSize) -> Void,
    onStop: @escaping @Sendable () -> Void
  ) {
    self.picture = picture
    self.shape = shape
    self.onShape = onShape
    self.onStop = onStop
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen,
      let info =
        (CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?
        .first,
      let status = info[.status] as? Int, SCFrameStatus(rawValue: status) == .complete,
      let image = buffer.imageBuffer, let surface = CVPixelBufferGetIOSurface(image)?.takeUnretainedValue()
    else { return }  // an idle frame: nothing changed
    // The window took another shape: drawn into the old one it would be letterboxed
    if let values = info[.contentRect] as? NSDictionary, let rect = CGRect(dictionaryRepresentation: values),
      rect.width > 0, rect.height > 0,
      abs(rect.width / rect.height - shape.width / shape.height) > 0.02 * shape.width / shape.height
    {
      shape = rect.size
      onShape(rect.size)
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    picture.contents = surface
    CATransaction.commit()
  }

  // The window closed, or capture was refused
  func stream(_ stream: SCStream, didStopWithError error: Error) { onStop() }
}

@MainActor @Observable final class Card: Identifiable {
  let id: String
  var info: CardInfo
  let picture: CALayer
  var aspect: CGSize
  // Not @State in the view: SwiftUI's macros need a plugin that comes only with Xcode
  var hovering = false
  @ObservationIgnored var capture: (stream: SCStream, output: Capture)?
  @ObservationIgnored var player: AVPlayer?
  @ObservationIgnored var feed: PaneFeed?
  @ObservationIgnored var preview: FilePreview?
  @ObservationIgnored var screen: ScreenFeed?
  @ObservationIgnored var watches: [NSKeyValueObservation] = []
  @ObservationIgnored var app: pid_t = 0
  @ObservationIgnored var paused = false  // the person paused this video
  @ObservationIgnored var tuned = ""  // what the capture was last set to

  init(id: String, info: CardInfo, picture: CALayer, aspect: CGSize) {
    var info = info
    info.id = id
    self.id = id
    self.info = info
    self.picture = picture
    self.aspect = aspect
  }

  // Captured as often and as large as it is seen; a video behind the front one is silent, and
  // paused when it cannot be seen
  func tune(_ tier: Tier, pixels: (width: Int, height: Int), front: Bool) {
    if let capture {
      let key = "\(tier) \(pixels.width)x\(pixels.height)"
      guard key != tuned else { return }
      tuned = key
      capture.stream.updateConfiguration(configuration(tier, pixels)) { _ in }
    }
    feed?.tune(tier, pixels: pixels)
    preview?.tune(tier, pixels: pixels)
    if let player {
      player.isMuted = !front
      if tier == .live {
        player.currentItem?.preferredMaximumResolution = CGSize(width: pixels.width, height: pixels.height)
      }
      let play = tier != .still && !paused
      if play && player.rate == 0 { player.play() } else if !play && player.rate != 0 { player.pause() }
    }
  }

  func stop() {
    if let capture {
      try? capture.stream.removeStreamOutput(capture.output, type: .screen)
      capture.stream.stopCapture(completionHandler: nil)
    }
    capture = nil
    feed?.stop()
    feed = nil
    preview?.stop()
    preview = nil
    screen?.stop()
    screen = nil
    watches.forEach { $0.invalidate() }
    watches = []
    player?.pause()
    player?.replaceCurrentItem(with: nil)
    player = nil
    picture.contents = nil
  }
}

func configuration(_ tier: Tier, _ pixels: (width: Int, height: Int)) -> SCStreamConfiguration {
  let config = SCStreamConfiguration()
  config.width = pixels.width
  config.height = pixels.height
  config.minimumFrameInterval = CMTime(seconds: tier.secondsPerFrame, preferredTimescale: 600)
  config.showsCursor = false
  config.queueDepth = 3
  return config
}

final class StackPanel: NSPanel {
  override var canBecomeKey: Bool { true }
}

// Mouse moves over the panel, while it takes the mouse
final class Tracker: NSResponder {
  var moved: () -> Void = {}
  override func mouseMoved(with event: NSEvent) { moved() }
  override func mouseEntered(with event: NSEvent) { moved() }
  override func mouseExited(with event: NSEvent) { moved() }
}

@MainActor @Observable final class Stack: NSObject, NSApplicationDelegate, NSWindowDelegate {
  var cards: [Card] = [] {  // front first
    didSet { if (cards.count > 1) != (oldValue.count > 1) { listen(cards.count > 1) } }
  }
  var fanned = false
  var width: CGFloat = 480
  // which corner of the screen the stack sits near; it grows away from it
  var bottom = true
  var right = true
  @ObservationIgnored var anchor = NSPoint.zero  // the panel's corner that stays put
  @ObservationIgnored var pinned = false
  @ObservationIgnored var entered = false
  @ObservationIgnored var made = 0
  @ObservationIgnored var spreading: Task<Void, Never>?
  @ObservationIgnored var retuning = false
  @ObservationIgnored var seen = true
  @ObservationIgnored var served = false
  @ObservationIgnored var pending = 0
  // Where the cards are, in the panel's content from its top-left: the rest of the panel lets
  // the mouse through
  @ObservationIgnored var region = CGRect.null
  @ObservationIgnored var camera: CameraWindow?
  @ObservationIgnored let panel: StackPanel
  @ObservationIgnored let tracker = Tracker()
  @ObservationIgnored var monitor: Any?
  @ObservationIgnored var signals: [DispatchSourceSignal] = []
  // ⌥⇥ and ⌥⇧⇥, taken only while there is something to switch between
  @ObservationIgnored var switches: [HotKey] = []

  override init() {
    panel = StackPanel(
      contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    super.init()
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false  // each card casts its own
    panel.hidesOnDeactivate = false
    panel.ignoresMouseEvents = true
    panel.level = .floating
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    panel.delegate = self
    let host = NSHostingView(rootView: StackView(stack: self))
    // The panel keeps the size it needs spread out, piled up too, so it never resizes while
    // SwiftUI animates between the two
    host.sizingOptions = []
    panel.contentView = host
    tracker.moved = { [weak self] in self?.track() }
    host.addTrackingArea(
      NSTrackingArea(
        rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: tracker))
    // While the panel lets the mouse through, its moves go to other apps
    monitor = NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged]) { [weak self] _ in
      MainActor.assumeIsolated { self?.track() }
    }
  }

  // The panel takes the mouse only over the cards; there the stack spreads out
  func track() {
    let p = NSEvent.mouseLocation, f = panel.frame
    let cards = NSRect(x: f.minX + region.minX, y: f.maxY - region.maxY, width: region.width, height: region.height)
    let inside = !region.isNull && cards.contains(p)
    if panel.ignoresMouseEvents == inside { panel.ignoresMouseEvents = !inside }
    hover(inside)
  }

  // Spreads out a moment after the pointer arrives, unless a button is down: a quick grab still
  // carries the piled stack away. Short enough not to feel like a wait.
  func hover(_ inside: Bool) {
    guard inside else {
      spreading?.cancel()
      spreading = nil
      leave()
      return
    }
    entered = true
    guard !fanned, spreading == nil else { return }
    spreading = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(80))
      guard !Task.isCancelled else { return }
      spreading = nil
      if NSEvent.pressedMouseButtons == 0 { fan(true) }
    }
  }

  func leave() {
    guard fanned else { return }
    // mid-drag: decide once the button is up
    if NSEvent.pressedMouseButtons & 1 != 0 {
      Task { @MainActor in
        try? await Task.sleep(for: .milliseconds(150))
        track()
      }
      return
    }
    if pinned && !entered { return }
    pinned = false
    entered = false
    fan(false)
  }

  func fan(_ on: Bool) {
    guard on != fanned else { return }
    withAnimation(spring) { fanned = on }
    retune()
  }

  // Spread out, each card's size, front first
  var spreadSizes: [CGSize] {
    spread(
      cards.map(\.aspect), width: width, room: screen(at: anchor).visibleFrame.insetBy(dx: pad, dy: pad).size, gap: 10)
  }

  // Big enough for the stack piled up and spread out, anchored at its corner
  func fit() {
    guard let front = cards.first else { return }
    let piled = fitted(front.aspect, in: width)
    let column = spreadSizes
    let spread = CGSize(
      width: column.map(\.width).max() ?? 0, height: column.map(\.height).reduce(0, +) + 10 * CGFloat(cards.count - 1))
    let size = CGSize(
      width: max(piled.width, spread.width) + 2 * pad,
      height: max(piled.height + strips(cards.count), spread.height) + 2 * pad)
    let area = screen(at: anchor).visibleFrame
    var frame = NSRect(
      x: right ? anchor.x - size.width : anchor.x, y: bottom ? anchor.y : anchor.y - size.height, width: size.width,
      height: size.height)
    frame.origin.x = max(min(frame.minX, area.maxX - size.width), area.minX)
    frame.origin.y = max(min(frame.minY, area.maxY - size.height), area.minY)
    if frame != panel.frame { panel.setFrame(frame, display: false) }
  }

  func anchor(to frame: NSRect) {
    let screen = screen(at: NSPoint(x: frame.midX, y: frame.midY)).frame
    right = frame.midX > screen.midX
    bottom = frame.midY < screen.midY
    anchor = NSPoint(x: right ? frame.maxX : frame.minX, y: bottom ? frame.minY : frame.maxY)
  }

  // The person dragged the stack: it stays where it was put
  func windowDidMove(_ notification: Notification) {
    if NSEvent.pressedMouseButtons & 1 != 0 { anchor(to: panel.frame) }
  }

  func windowDidChangeOcclusionState(_ notification: Notification) {
    seen = panel.occlusionState.contains(.visible)
    retune()
  }

  func windowDidChangeBackingProperties(_ notification: Notification) { retuneSoon() }
  func windowDidChangeScreen(_ notification: Notification) {
    fit()
    retuneSoon()
  }

  // Each card captured as often and as large as it is seen now
  func retune() {
    let scale = panel.screen?.backingScaleFactor ?? panel.backingScaleFactor
    let front = cards.first?.aspect ?? CGSize(width: 16, height: 9)
    let spread = spreadSizes
    for (i, card) in cards.enumerated() {
      let size =
        fanned ? spread[i] : fitted(card.aspect, inside: fitted(front, in: width * (1 - shrink * CGFloat(min(i, 3)))))
      card.tune(tier(index: i, fanned: fanned, seen: seen), pixels: pixels(size, scale: scale), front: i == 0)
    }
  }

  // After a burst of changes, such as scrolling to resize
  func retuneSoon() {
    guard !retuning else { return }
    retuning = true
    Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(150))
      retuning = false
      retune()
    }
  }

  func reshaped() {
    fit()
    retuneSoon()
  }

  func order(_ first: [Card]) {
    withAnimation(spring) { cards = first + cards.filter { c in !first.contains { $0 === c } } }
    reshaped()
    retune()
  }

  func listen(_ on: Bool) {
    switches.forEach { $0.remove() }
    guard on else { return switches = [] }
    switches = [
      HotKey(keyCode: kVK_Tab, modifiers: optionKey) { [weak self] in self?.turn(1) },
      HotKey(keyCode: kVK_Tab, modifiers: optionKey | shiftKey) { [weak self] in self?.turn(-1) },
    ].compactMap(\.self)
  }

  func turn(_ by: Int) { order(turned(cards, by: by)) }

  func grow(_ delta: CGFloat) {
    width = clampWidth(width + delta)
    reshaped()
  }

  // The grip's drag, from where it began. Measured on the screen: the panel grows from its corner
  // as the card does, which moves the window's own coordinates under the pointer.
  @ObservationIgnored var resizeFrom: (width: CGFloat, mouse: NSPoint)?

  func resize() {
    guard let front = cards.first else { return }
    let p = NSEvent.mouseLocation
    let from = resizeFrom ?? (width, p)
    resizeFrom = from
    let drag = CGSize(width: p.x - from.mouse.x, height: from.mouse.y - p.y)
    width = resized(from.width, aspect: front.aspect, by: drag, right: right, bottom: bottom)
    reshaped()
  }

  func endResize() { resizeFrom = nil }

  func bringForward(_ card: Card) {
    if let player = card.player {
      card.paused = player.rate > 0
      if card.paused { player.pause() } else { player.play() }
    } else if let pane = card.info.pane {
      let herdr = Herdr(machine: card.info.machine)
      DispatchQueue.global().async { _ = herdr(["agent", "focus", pane]) }
    } else if let preview = card.preview {
      NSWorkspace.shared.open(preview.url)
    } else {
      NSRunningApplication(processIdentifier: card.app)?.activate()
    }
  }

  // From the panel: the × or Close All. A request's close waits for its answer to go out.
  func close(_ card: Card, quit: Bool = true) {
    guard cards.contains(where: { $0 === card }) else { return }
    card.stop()
    withAnimation(spring) { cards.removeAll { $0 === card } }
    if cards.isEmpty {
      panel.orderOut(nil)
      fanned = false
    } else {
      reshaped()
      retune()
    }
    if quit { quitIfIdle() }
  }

  func closeCamera(quit: Bool = true) {
    camera?.close()
    camera = nil
    if quit { quitIfIdle() }
  }

  func quitIfIdle() {
    if cards.isEmpty && camera == nil && pending == 0 { NSApp.terminate(nil) }
  }

  func newCard(_ info: CardInfo, picture: CALayer, aspect: CGSize) -> Card {
    made += 1
    return Card(id: "c\(made)", info: info, picture: picture, aspect: aspect)
  }

  var scale: CGFloat { panel.screen?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2 }

  func windowCard(_ info: CardInfo) async throws -> Card {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    guard let window = content.windows.first(where: { $0.windowID == info.window }) else {
      throw Failure("window \(info.window ?? 0) is gone, or not on screen")
    }
    let picture = CALayer()
    picture.contentsGravity = .resizeAspect
    let card = newCard(info, picture: picture, aspect: window.frame.size)
    card.app = window.owningApplication?.processID ?? 0
    let capture = Capture(
      picture: picture, shape: window.frame.size,
      onShape: { [weak self, weak card] size in
        Task { @MainActor in
          card?.aspect = size
          self?.reshaped()
        }
      },
      onStop: { [weak self, weak card] in
        Task { @MainActor in if let card { self?.close(card) } }
      })
    let tier: Tier = .live
    let config = configuration(tier, pixels(fitted(window.frame.size, in: width), scale: scale))
    card.tuned = "\(tier) \(config.width)x\(config.height)"
    let stream = SCStream(
      filter: SCContentFilter(desktopIndependentWindow: window), configuration: config, delegate: capture)
    try stream.addStreamOutput(capture, type: .screen, sampleHandlerQueue: capture.queue)
    try await stream.startCapture()
    card.capture = (stream, capture)
    return card
  }

  func videoCard(_ info: CardInfo) async throws -> Card {
    guard let url = URL(string: info.url ?? "") else { throw Failure("'\(info.url ?? "")' is not a URL") }
    let item = AVPlayerItem(url: url)
    item.preferredMaximumResolution = CGSize(width: width * scale, height: width * scale)
    let player = AVPlayer(playerItem: item)
    let picture = AVPlayerLayer(player: player)
    picture.videoGravity = .resizeAspect
    let card = newCard(info, picture: picture, aspect: CGSize(width: 16, height: 9))
    card.player = player
    try await ready(item)
    // A video's shape is known once it loads
    card.watches.append(
      item.observe(\.presentationSize, options: [.initial, .new]) { [weak self, weak card] item, _ in
        let size = item.presentationSize
        guard size.width > 0, size.height > 0 else { return }
        Task { @MainActor in
          card?.aspect = size
          self?.reshaped()
        }
      })
    player.play()
    return card
  }

  func fileCard(_ info: CardInfo) async throws -> Card {
    let url = URL(fileURLWithPath: info.path ?? "")
    guard FileManager.default.isReadableFile(atPath: url.path) else { throw Failure("cannot read \(url.path)") }
    let picture = CALayer()
    let preview: FilePreview, shape: CGSize
    do { (preview, shape) = try await FilePreview.load(url, into: picture) } catch {
      throw Failure("Quick Look cannot show \(url.path)")
    }
    let card = newCard(info, picture: picture, aspect: shape)
    card.preview = preview
    preview.reshaped = { [weak self, weak card] shape in
      guard let card, shape != card.aspect else { return }
      card.aspect = shape
      self?.reshaped()
    }
    return card
  }

  // The terminal's look, read once
  @ObservationIgnored var look: Look?

  func paneCard(_ info: CardInfo) async throws -> Card {
    let id = info.pane ?? ""
    let herdr = Herdr(machine: info.machine)
    let dark = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
    let known = look
    // herdr and Ghostty are asked off the main thread
    struct Found: Sendable {
      var known = false, agent: String?, title: String?
      var grid: (cols: Int, rows: Int)?
      var look: Look
    }
    let found = await Task.detached { () -> Found in
      var f = Found(look: known ?? currentLook(dark: dark))
      guard let data = herdr(["pane", "get", id]),
        let pane = ((try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["result"] as? [String: Any])?[
          "pane"] as? [String: Any]
      else { return f }
      f.known = true
      f.agent = pane["agent"] as? String
      f.title = pane["terminal_title_stripped"] as? String
      f.grid = paneGrid(id, herdr)
      return f
    }.value
    let look = found.look
    self.look = look
    guard found.known else {
      let list = (["herdr"] + (info.machine.map { ["--machine", $0] } ?? []) + ["pane", "list"]).joined(separator: " ")
      throw Failure("herdr knows no pane '\(id)', or does not answer; \(list) shows them")
    }
    guard let grid = found.grid else { throw Failure("herdr gives no size for pane '\(id)'") }
    var info = info
    info.agent = found.agent
    info.title = found.title
    let picture = CALayer()
    picture.contentsGravity = .resizeAspect
    picture.backgroundColor = cgColor(look.background)
    let card = newCard(info, picture: picture, aspect: .zero)
    let feed = PaneFeed(
      pane: id, herdr: herdr, grid: grid, look: look, picture: picture,
      onGrid: { [weak self, weak card] size in
        Task { @MainActor in
          card?.aspect = size
          self?.reshaped()
        }
      },
      onGone: { [weak self, weak card] in
        Task { @MainActor in if let card { self?.close(card) } }
      })
    let aspect = feed.aspect
    let size = pixels(fitted(aspect, in: width), scale: scale)
    guard await Task.detached(operation: { feed.first(pixels: size) }).value else {
      throw Failure("herdr does not read pane '\(id)'")
    }
    card.aspect = feed.aspect
    card.feed = feed
    return card
  }

  func screenCard(_ info: CardInfo) async throws -> Card {
    let machine = info.machine ?? ""
    let picture = CALayer()
    picture.contentsGravity = .resizeAspect
    let card = newCard(info, picture: picture, aspect: CGSize(width: 16, height: 9))
    let feed = ScreenFeed(machine, picture: picture) { [weak self, weak card] size in
      Task { @MainActor in
        guard let card, card.aspect != size else { return }
        card.aspect = size
        self?.reshaped()
      }
    }
    card.aspect = try await feed.start()
    card.screen = feed
    return card
  }

  func add(_ card: Card, _ placement: Placement) {
    let first = cards.isEmpty
    if let size = placement.size { width = size }
    if first { cards = [card] } else { withAnimation(spring) { cards.insert(card, at: 0) } }
    if placement.at != nil || first {
      let s = NSScreen.main ?? NSScreen.screens[0]
      anchor(
        to: place(
          placement.at ?? "bottom-right", fitted(card.aspect, in: width), screen: s.frame, visible: s.visibleFrame
        ).insetBy(dx: -pad, dy: -pad))
    }
    fit()
    retune()
    panel.orderFrontRegardless()
  }

  func card(_ id: String) -> Card? { cards.first { $0.id == id } }

  func handle(_ request: Request) async -> Reply {
    served = true
    pending += 1
    defer { pending -= 1 }
    switch request {
    case .add(let info, let placement):
      do {
        let card =
          switch info.kind {
          case .window: try await windowCard(info)
          case .file: try await fileCard(info)
          case .pane: try await paneCard(info)
          case .screen: try await screenCard(info)
          case .video: try await videoCard(info)
          case .camera: throw Failure("use the camera command")
          }
        add(card, placement)
        return Reply(card: card.info)
      } catch {
        return Reply(error: error.localizedDescription)
      }
    case .camera(let id, let placement):
      closeCamera(quit: false)
      do {
        let window = try CameraWindow(device: id, placement: placement) { [weak self] in self?.closeCamera() }
        try await window.start()
        camera = window
        return Reply(camera: window.info)
      } catch {
        return Reply(error: error.localizedDescription)
      }
    case .list:
      return Reply(stack: cards.map(\.info), camera: camera?.info, fanned: fanned)
    case .close(nil):
      let ids = cards.map(\.id) + (camera.map { [$0.info.id ?? "camera"] } ?? [])
      cards.forEach { close($0, quit: false) }
      closeCamera(quit: false)
      return Reply(closed: ids)
    case .close(let id?):
      if let camera, id == "camera" || id == camera.info.id {
        closeCamera(quit: false)
        return Reply(closed: [id])
      }
      guard let card = card(id) else { return Reply(error: "nothing open is \(id); peek list shows what is") }
      close(card, quit: false)
      return Reply(closed: [id])
    case .front(let id):
      guard let card = card(id) else { return Reply(error: "no card \(id); peek list shows them") }
      order([card])
      return Reply(stack: cards.map(\.info))
    case .order(let ids):
      if let missing = ids.first(where: { card($0) == nil }) {
        return Reply(error: "no card \(missing); peek list shows them")
      }
      order(ids.compactMap { card($0) })
      return Reply(stack: cards.map(\.info))
    case .fan(let on):
      pinned = on
      entered = false
      fan(on)
      return Reply(fanned: on)
    }
  }

  func applicationWillTerminate(_ notification: Notification) {
    cards.forEach { $0.stop() }
    camera?.close()
    if let monitor { NSEvent.removeMonitor(monitor) }
    unlink(socketPath)  // this process holds the lock, so the socket is its own
  }
}

// A player item ready to play, or why not
@MainActor func ready(_ item: AVPlayerItem) async throws {
  final class Once: @unchecked Sendable {
    let lock = NSLock()
    var done = false
    var watch: NSKeyValueObservation?
  }
  let once = Once()
  try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
    let finish: @Sendable (Result<Void, Error>) -> Void = { result in
      once.lock.lock()
      defer { once.lock.unlock() }
      guard !once.done else { return }
      once.done = true
      once.watch?.invalidate()
      continuation.resume(with: result)
    }
    let watch = item.observe(\.status, options: [.initial, .new]) { item, _ in
      if item.status == .readyToPlay { finish(.success(())) }
      if item.status == .failed {
        finish(.failure(Failure(item.error?.localizedDescription ?? "the video does not play")))
      }
    }
    once.lock.lock()
    if once.done { watch.invalidate() } else { once.watch = watch }
    once.lock.unlock()
    // inside the command's 30 seconds, so it hears why
    DispatchQueue.global().asyncAfter(deadline: .now() + 20) {
      finish(.failure(Failure("the video did not load in 20 seconds")))
    }
  }
}

func screen(at point: NSPoint) -> NSScreen {
  NSScreen.screens.first { $0.frame.contains(point) } ?? NSScreen.main ?? NSScreen.screens[0]
}

@MainActor func serveStack() -> Int32 {
  // One stack: a second one started at the same moment finds the lock taken and leaves
  let lock = open(lockPath, O_CREAT | O_RDWR | O_EXLOCK | O_NONBLOCK | O_CLOEXEC, 0o600)
  guard lock >= 0 else { return errno == EWOULDBLOCK ? 0 : 1 }
  signal(SIGPIPE, SIG_IGN)
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  unlink(socketPath)
  guard fd >= 0, withAddress({ bind(fd, $0, $1) }) == 0, listen(fd, 16) == 0 else { return 1 }
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  let stack = Stack()
  app.delegate = stack
  // SIGTERM, from logging out or kill, ends it as quitting does: the cards stop, the socket goes
  signal(SIGTERM, SIG_IGN)
  let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
  term.setEventHandler { MainActor.assumeIsolated { NSApp.terminate(nil) } }
  term.resume()
  stack.signals = [term]
  Thread {
    while true {
      let client = accept(fd, nil, nil)
      if client < 0 {
        if errno != EINTR && errno != ECONNABORTED { usleep(100_000) }  // out of descriptors, say: wait, don't spin
        continue
      }
      prepare(client, timeout: 2)
      DispatchQueue.global(qos: .userInitiated).async {
        guard let line = receiveLine(client), let request = decode(Request.self, line) else {
          sendLine(client, encode(Reply(error: "bad request")))
          close(client)
          return
        }
        Task { @MainActor in
          let reply = await stack.handle(request)
          DispatchQueue.global(qos: .userInitiated).async {
            sendLine(client, encode(reply))
            close(client)
            // once the answer has gone out
            Task { @MainActor in stack.quitIfIdle() }
          }
        }
      }
    }
  }.start()
  // started for a request that never came
  Task { @MainActor in
    try? await Task.sleep(for: .seconds(10))
    if !stack.served { stack.quitIfIdle() }
  }
  app.run()
  close(lock)
  return 0
}
