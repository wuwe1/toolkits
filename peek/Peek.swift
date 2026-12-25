// peek: keep windows, videos, files and terminal panes in view, above everything, while something else has the screen;
// made for agents, which drive a browser behind other windows. They gather in one stack at a screen
// edge, like Stage Manager's strip: the front card full size, the rest peeking out behind it.
//
//   peek list                     the stack, front first, the camera, and what can be shown (JSON)
//   peek window <query>           mirror a window on top of the stack: its id, bundle id, app name, or part of a title
//   peek video <file|url>         play a video on top of the stack
//   peek file <path>              a file as Quick Look shows it, shown again when it changes
//   peek pane [machine] <pane>    a herdr pane's screen, live, in the terminal's font and colors
//   peek screen <machine>         a Windows machine's screen, live, over ssh
//   peek front <id>               bring a card to the front
//   peek order <id>...            put these cards first, in this order
//   peek fan [off]                spread the stack out until the pointer has come and gone
//   peek camera [name|id]         the camera in its own circle: that one, else the built-in one;
//                                 ⌘⇧2 then takes a photo, saved where screenshots go
//   peek close [id]               close a card or the camera (id camera), or everything
//
//   --at POSITION  where the stack (or the camera) sits: top-left, top, top-right, bottom-left,
//                  bottom, bottom-right (default), or X,Y: its top-left corner in points from the
//                  screen's top-left
//   --size N       the front card's longer side in points (default 480; the camera's diameter, default 220)
//
// Commands print JSON once the card shows, or {"error": ...} on stderr. One process holds the
// stack and the camera and leaves with the last of them. Hover the stack to spread it into a
// column: click a card to bring it front, × closes it; ⌥⇥ and ⌥⇧⇥ go through the cards. Drag the piled-up stack to move it; scroll
// or pinch on it to resize. Double-click a window's card to bring its app forward, a video's to
// pause or play, a file's to open it, a pane's to go to it in herdr. A window behind others still
// shows; a minimized one does not. Mirroring needs Screen Recording for the terminal, the camera
// needs Camera.
import AVFoundation
import AppKit

// The command finds windows with CoreGraphics, not ScreenCaptureKit: when a process that used
// ScreenCaptureKit exits, the system cuts off the streams of every other process of the same app
// (the terminal) with error -3805, so the stack's windows went dark after each command
func windows() -> [Window] {
  let infos =
    CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  var apps: [pid_t: (bundleId: String?, names: [String])] = [:]
  return infos.compactMap { info in
    guard info[kCGWindowLayer as String] as? Int == 0, let pid = info[kCGWindowOwnerPID as String] as? pid_t,
      pid != getpid(),
      let id = info[kCGWindowNumber as String] as? UInt32,
      let bounds = info[kCGWindowBounds as String] as? NSDictionary,
      let rect = CGRect(dictionaryRepresentation: bounds),
      rect.width > 80, rect.height > 80
    else { return nil }
    if apps[pid] == nil {
      let app = NSRunningApplication(processIdentifier: pid)
      // infoDictionary is the bundle's own, unlocalized: Finder, not 访达
      let plist = app?.bundleURL.flatMap { Bundle(url: $0)?.infoDictionary } ?? [:]
      let names = [
        app?.localizedName, plist["CFBundleName"] as? String, plist["CFBundleDisplayName"] as? String,
        app?.bundleURL?.deletingPathExtension().lastPathComponent,
      ]
      apps[pid] = (app?.bundleIdentifier, names.compactMap { $0 })
    }
    return Window(
      id: id, app: info[kCGWindowOwnerName as String] as? String ?? "", bundleId: apps[pid]?.bundleId,
      title: info[kCGWindowName as String] as? String ?? "",
      onScreen: info[kCGWindowIsOnscreen as String] as? Bool ?? false,
      width: Int(rect.width), height: Int(rect.height), names: apps[pid]?.names ?? [])
  }
}

struct CameraEntry: Encodable {
  let id: String, name: String
}

// Asked here, in the terminal's process, so a refusal is reported; the panel has no terminal
func cameraAccess() async -> String? {
  var status = AVCaptureDevice.authorizationStatus(for: .video)
  if status == .notDetermined {
    status = await AVCaptureDevice.requestAccess(for: .video) ? .authorized : .denied
  }
  return status == .authorized
    ? nil : "no camera access; allow the terminal app in System Settings > Privacy & Security > Camera"
}

// A request to the stack; `start` starts it when none runs. nil when there is no stack. A card
// replies once it shows, which a video over the network can take a while to.
func ask(_ request: Request, start: Bool = false) -> Reply? {
  var fd = connectStack(timeout: 30)
  if fd == nil && start && launch(["--serve-stack"]) {
    for _ in 0..<50 where fd == nil {
      usleep(100_000)
      fd = connectStack(timeout: 30)
    }
  }
  guard let fd else { return nil }
  defer { close(fd) }
  guard sendLine(fd, encode(request)) else { return Reply(error: "the stack did not take the request") }
  shutdown(fd, SHUT_WR)
  return receiveLine(fd).flatMap { decode(Reply.self, $0) } ?? Reply(error: "the stack did not answer")
}

func answer(_ reply: Reply?, _ show: (Reply) -> Void) -> Int32 {
  guard let reply else { return fail("no stack is open") }
  if let error = reply.error { return fail(error) }
  show(reply)
  return 0
}

let screenRecording = "give the terminal app Screen Recording in System Settings > Privacy & Security"
let usage = """
  usage: peek list | record <window-id> <seconds|-> <new.mov>
              | window <id|app|title> | video <file|url> | file <path> | pane [machine] <herdr-pane>
              | screen <machine> | front <id> | order <id>... | fan [off] | camera [name|id] | close [id]
         window, video, file, pane, screen and camera take --at top-left|top|top-right|bottom-left|bottom|bottom-right|X,Y and --size N
  """

struct Listing: Encodable {
  let stack: [CardInfo], camera: CardInfo?, cameras: [CameraEntry]
  var windows: [Window]?, windowsError: String?
}

func run(_ command: Command, _ placement: Placement) async -> Int32 {
  switch command {
  case .list:
    let reply = ask(.list)
    var out = Listing(
      stack: reply?.stack ?? [], camera: reply?.camera,
      cameras: cameraDevices().map { CameraEntry(id: $0.uniqueID, name: $0.localizedName) })
    // without Screen Recording, windows have no titles and cannot be mirrored
    if CGPreflightScreenCaptureAccess() {
      out.windows = windows()
    } else {
      out.windowsError = "cannot see windows; \(screenRecording)"
    }
    output(out)
    return 0
  case .record(let id, let seconds, let file):
    guard #available(macOS 15, *) else { return fail("record requires macOS 15 or newer") }
    return await recordWindow(id, seconds: seconds, file: file)
  case .window(let query):
    guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
      return fail("cannot see windows; \(screenRecording)")
    }
    guard let w = find(windows(), query) else { return fail("no window matches '\(query)'; peek list shows them") }
    guard w.onScreen else {
      return fail("window \(w.id) is minimized or on another Space; it must be on screen, behind others is fine")
    }
    let card = CardInfo(
      kind: .window, window: w.id, app: w.app, bundleId: w.bundleId, title: w.title, width: w.width, height: w.height)
    return answer(ask(.add(card, placement), start: true)) { output($0.card) }
  case .video(let arg):
    let url = arg.contains("://") ? URL(string: arg) : URL(fileURLWithPath: (arg as NSString).standardizingPath)
    guard let url else { return fail("'\(arg)' is not a file or URL") }
    if url.isFileURL && !FileManager.default.fileExists(atPath: url.path) { return fail("no such file: \(url.path)") }
    return answer(ask(.add(CardInfo(kind: .video, url: url.absoluteString), placement), start: true)) {
      output($0.card)
    }
  case .file(let arg):
    let path = URL(fileURLWithPath: (arg as NSString).expandingTildeInPath).standardizedFileURL.path
    guard FileManager.default.fileExists(atPath: path) else { return fail("no such file: \(path)") }
    let card = CardInfo(kind: .file, path: path, title: (path as NSString).lastPathComponent)
    return answer(ask(.add(card, placement), start: true)) { output($0.card) }
  case .pane(let id, let machine):
    return answer(ask(.add(CardInfo(kind: .pane, pane: id, machine: machine), placement), start: true)) {
      output($0.card)
    }
  case .screen(let machine):
    let card = CardInfo(kind: .screen, machine: machine, title: machine)
    return answer(ask(.add(card, placement), start: true)) { output($0.card) }
  case .front(let id):
    return answer(ask(.front(id))) { output(["stack": $0.stack ?? []]) }
  case .order(let ids):
    return answer(ask(.order(ids))) { output(["stack": $0.stack ?? []]) }
  case .fan(let on):
    return answer(ask(.fan(on))) { output(["fanned": $0.fanned ?? on]) }
  case .camera(let query):
    let all = cameraDevices()
    let device =
      query.map { q in
        all.first { $0.uniqueID == q } ?? all.first { $0.localizedName.localizedCaseInsensitiveContains(q) }
      }
      ?? all.first { $0.deviceType == .builtInWideAngleCamera } ?? all.first
    guard let device else {
      return fail(query.map { "no camera matches '\($0)'; peek list shows them" } ?? "no camera found")
    }
    if let denied = await cameraAccess() { return fail(denied) }
    return answer(ask(.camera(id: device.uniqueID, placement), start: true)) { output($0.camera) }
  case .close(let id):
    let reply = ask(.close(id))
    if let id, reply == nil { return fail("nothing open is \(id); peek list shows what is") }
    return answer(reply ?? Reply(closed: [])) { output(["closed": $0.closed ?? []]) }
  }
}

@main
struct Peek {
  @MainActor static func main() async {
    let args = Array(CommandLine.arguments.dropFirst())
    if args == ["--serve-stack"] { exit(serveStack()) }
    switch parse(args) {
    case .success(let (command, placement)): exit(await run(command, placement))
    case .failure(.message(let message)): exit(fail(message))
    case .failure(.usage):
      FileHandle.standardError.write(Data((usage + "\n").utf8))
      exit(2)
    }
  }
}
