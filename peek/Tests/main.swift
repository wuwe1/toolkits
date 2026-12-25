// Model.swift's tests: swiftc builds them with it, without AppKit, and runs them (flake.nix checks)
import CoreGraphics
import Foundation

var failures = 0
@MainActor func expect<T: Equatable>(_ got: T, _ want: T, _ what: String, line: Int = #line) {
  if got != want {
    failures += 1
    print("✗ line \(line): \(what)\n  got  \(got)\n  want \(want)")
  }
}

// The command line
func parsed(_ s: String) -> Result<(Command, Placement), ParseError> { parse(s.split(separator: " ").map(String.init)) }
func command(_ s: String) -> Command? { if case .success(let (c, _)) = parsed(s) { c } else { nil } }
expect(command("record 7 0.5 take.mov"), .record(7, 0.5, "take.mov"), "record for a duration")
expect(command("record 7 - take.mov"), .record(7, nil, "take.mov"), "record until stdin closes")
for invalid in ["0 1 a.mov", "1 nan a.mov", "1 0 a.mov", "1 - a.txt", "Finder 1 a.mov", "1 1 a.mov --size 80"] {
  expect(command("record " + invalid), nil, "invalid recording arguments")
}
expect(command("list"), .list, "list")
expect(command("window Finder"), .window("Finder"), "a window by name")
expect(command("order c2 c1"), .order(["c2", "c1"]), "order takes several ids")
expect(command("fan"), .fan(true), "fan")
expect(command("fan off"), .fan(false), "fan off")
expect(command("fan on"), nil, "fan takes only off")
expect(command("close"), .close(nil), "close everything")
expect(command("camera FaceTime"), .camera("FaceTime"), "a camera by name")
expect(command("window"), nil, "window needs a query")
expect(command("file a.png"), .file("a.png"), "a file")
expect(command("pane w1:p2"), .pane("w1:p2", on: nil), "a herdr pane")
expect(command("pane studio w1:p2"), .pane("w1:p2", on: "studio"), "a pane on another machine")
expect(command("pane"), nil, "pane needs an id")
expect(command("screen studio"), .screen("studio"), "another machine's screen")
expect(command("screen -oProxyCommand=x"), nil, "a machine is not an option for ssh")
if case .success(let (c, p)) = parsed("window --at top-left Chrome --size 320") {
  expect(c, .window("Chrome"), "options go anywhere")
  expect(p, Placement(at: "top-left", size: 320), "--at and --size")
} else {
  expect(true, false, "options go anywhere")
}
expect(
  parsed("window x --size 10").map { _ in 0 },
  .failure(.message("--size takes a number of points, 80 or more, not '10'")), "too small")
expect(
  parsed("window x --at middle").map { _ in 0 },
  .failure(
    .message("--at takes top-left, top, top-right, bottom-left, bottom, bottom-right or X,Y like 900,120, not 'middle'")
  ), "no such position")
expect(parsed("window x --at 900,120").map { $0.1.at }, .success("900,120"), "X,Y")

// Picking a window
let finder = Window(
  id: 10, app: "访达", bundleId: "com.apple.finder", title: "下载", onScreen: true, width: 900, height: 600,
  names: ["访达", "Finder"])
let safari = Window(
  id: 20, app: "Safari", bundleId: "com.apple.Safari", title: "Apple", onScreen: true, width: 800, height: 600,
  names: ["Safari"])
let chrome = Window(
  id: 30, app: "Google Chrome", bundleId: "com.google.Chrome", title: "Safari vs Chrome", onScreen: true, width: 1500,
  height: 900, names: ["Google Chrome", "Chrome"])
let hidden = Window(
  id: 40, app: "Google Chrome", bundleId: "com.google.Chrome", title: "big", onScreen: false, width: 3000, height: 2000,
  names: ["Google Chrome"])
let all = [finder, safari, chrome, hidden]
for (query, want) in [("Finder", 10), ("finder", 10), ("访达", 10), ("com.apple.finder", 10), ("20", 20)] {
  expect(find(all, query)?.id, UInt32(want), "'\(query)' finds window \(want)")
}
expect(find(all, "Safari")?.id, 20, "an app's name beats a title that mentions it")
expect(find(all, "chrome")?.id, 30, "on screen beats larger but hidden")
expect(find(all, "Chr")?.id, 30, "part of a name")
expect(find(all, "下载")?.id, 10, "part of a title")
expect(find(all, "ＦＩＮＤＥＲ")?.id, 10, "full-width letters")
expect(find(all, "Notes")?.id, nil, "nothing")
expect(find(all, "99")?.id, nil, "an id that is not there")

// Geometry
expect(fitted(CGSize(width: 1600, height: 900), in: 480), CGSize(width: 480, height: 270), "wide")
expect(fitted(CGSize(width: 900, height: 1600), in: 480), CGSize(width: 270, height: 480), "tall")
expect(
  fitted(CGSize(width: 1000, height: 1000), inside: CGSize(width: 480, height: 270)), CGSize(width: 270, height: 270),
  "a square in a wide box")
let screen = CGRect(x: 0, y: 0, width: 1512, height: 982), visible = CGRect(x: 0, y: 0, width: 1512, height: 949)
expect(
  place("bottom-right", CGSize(width: 100, height: 50), screen: screen, visible: visible),
  CGRect(x: 1396, y: 16, width: 100, height: 50), "bottom-right")
expect(
  place("top-left", CGSize(width: 100, height: 50), screen: screen, visible: visible),
  CGRect(x: 16, y: 883, width: 100, height: 50), "top-left")
expect(
  place("900,120", CGSize(width: 100, height: 50), screen: screen, visible: visible),
  CGRect(x: 900, y: 812, width: 100, height: 50), "X,Y from the top-left")
expect(pixels(CGSize(width: 480, height: 270.2), scale: 2).width, 960, "pixels")
expect(pixels(CGSize(width: 480, height: 270.2), scale: 2).height, 541, "pixels round up")

// How hard a card works
expect(tier(index: 0, fanned: false, seen: true), .live, "the front card")
expect(tier(index: 2, fanned: false, seen: true), .strip, "a strip behind it")
expect(tier(index: 5, fanned: false, seen: true), .still, "hidden behind")
expect(tier(index: 5, fanned: true, seen: true), .live, "spread out, all live")
expect(tier(index: 0, fanned: true, seen: false), .still, "nothing while the stack cannot be seen")

// What the command and the stack say
let requests: [Request] = [
  .add(
    CardInfo(kind: .window, window: 7, app: "访达", bundleId: "com.apple.finder", title: "t", width: 1, height: 2),
    Placement(at: "top", size: 300)),
  .add(CardInfo(kind: .video, url: "https://x/y.m3u8"), Placement()),
  .camera(id: "uid", Placement()), .list, .front("c1"), .order(["c2", "c1"]), .fan(false), .close(nil),
  .close("camera"),
]
for r in requests { expect(decode(Request.self, encode(r)), r, "\(r) survives the socket") }
expect(decode(CardInfo.self, Data(#"{"kind":"bogus"}"#.utf8)), nil, "unknown card kinds cannot launch a video")
let reply = Reply(card: CardInfo(id: "c1", kind: .video, url: "https://a/b"))
expect(decode(Reply.self, encode(reply)), reply, "a reply survives the socket")
expect(
  String(decoding: encode(CardInfo(id: "c1", kind: .video, url: "https://a/b")), as: UTF8.self),
  #"{"id":"c1","kind":"video","url":"https://a/b"}"#, "unset fields are left out, slashes as they are")
expect(
  String(decoding: encode(finder), as: UTF8.self).contains("names"), false, "a window's other names are not printed")

// Spread out
let wide = CGSize(width: 16, height: 9), tall = CGSize(width: 9, height: 16)
for (aspects, room) in [
  ([wide, wide, tall], CGSize(width: 1400, height: 860)),
  ([tall, wide], CGSize(width: 1400, height: 860)),
  ([wide, tall, tall, tall, wide, wide], CGSize(width: 1400, height: 500)),
  ([wide], CGSize(width: 1400, height: 860)),
] {
  let sizes = spread(aspects, width: 480, room: room, gap: 10)
  let piled = fitted(aspects[0], in: 480)
  expect(sizes[0], piled, "the front card keeps its piled-up size")
  let box = CGSize(
    width: sizes.map(\.width).max() ?? 0, height: sizes.map(\.height).reduce(0, +) + 10 * CGFloat(sizes.count - 1))
  expect(
    box.width >= piled.width && box.height >= piled.height + strips(aspects.count), true,
    "spread out covers piled up: \(aspects.count) cards")
  if aspects.count < 6 { expect(box.height <= room.height, true, "fits the room: \(aspects.count) cards") }
}

// Dragging the front card's inner corner
expect(
  resized(480, aspect: wide, by: CGSize(width: -48, height: 0), right: true, bottom: true), 528,
  "stack at bottom-right: left grows it")
expect(
  resized(480, aspect: wide, by: CGSize(width: 48, height: 0), right: true, bottom: true), 432, "and right shrinks it")
expect(
  resized(480, aspect: wide, by: CGSize(width: 0, height: -27), right: true, bottom: true), 528,
  "up grows it, the shape kept")
expect(
  resized(480, aspect: wide, by: CGSize(width: 48, height: 27), right: false, bottom: false), 528,
  "stack at top-left: down-right grows it")
expect(
  resized(480, aspect: wide, by: CGSize(width: 2000, height: 0), right: true, bottom: true), 80, "never smaller than 80"
)
expect(
  resized(480, aspect: tall, by: CGSize(width: -5000, height: 0), right: true, bottom: true), 1600,
  "never larger than 1600")

// The terminal's look
let shown = """
  font-family = "Ioskeley Mono Term"
  font-family = Symbols Nerd Font
  background = #faf9f5
  foreground = 141413
  palette = 1=#a84b3a
  palette = 15=#e2e1da
  palette = 16=#ffffff
  theme = light:Claude Light,dark:Claude Dark
  """
let look = parseLook(
  shown,
  into: Look(
    background: RGB(r: 0, g: 0, b: 0), foreground: RGB(r: 255, g: 255, b: 255),
    palette: Array(repeating: RGB(r: 1, g: 1, b: 1), count: 16), font: "Menlo"))
expect(look.font, "Ioskeley Mono Term", "the first font-family, unquoted")
expect(look.background, RGB(r: 0xfa, g: 0xf9, b: 0xf5), "background")
expect(look.foreground, RGB(r: 0x14, g: 0x14, b: 0x13), "a color without #")
expect(look.palette[1], RGB(r: 0xa8, g: 0x4b, b: 0x3a), "palette 1")
expect(look.palette[15], RGB(r: 0xe2, g: 0xe1, b: 0xda), "palette 15")
expect(look.palette[2], RGB(r: 1, g: 1, b: 1), "a slot not named keeps the base's")
expect(look.theme, "light:Claude Light,dark:Claude Dark", "theme")
expect(themeFor("light:Claude Light,dark:Claude Dark", dark: true), "Claude Dark", "the dark half")
expect(themeFor("light:Claude Light,dark:Claude Dark", dark: false), "Claude Light", "the light half")
expect(themeFor("Dracula", dark: true), "Dracula", "one theme for both")

// A terminal's screen
let esc = "\u{1B}"
let rows = parseScreen("\r\nab\(esc)[1;38;5;7mcd\(esc)[0m e\r\n\(esc)[48;2;1;2;3m中x\(esc)]0;title\u{07}y\r\n")
expect(rows.count, 3, "rows, the last line ending adds none")
expect(rows[0], [], "an empty row")
expect(
  rows[1],
  [
    Span(text: "ab", style: Style(), column: 0),
    Span(text: "cd", style: Style(fg: .index(7), bold: true), column: 2),
    Span(text: " e", style: Style(), column: 4),
  ], "bold and a 256 color, then reset")
expect(
  rows[2], [Span(text: "中xy", style: Style(bg: .rgb(RGB(r: 1, g: 2, b: 3))), column: 0)], "true color; OSC dropped")
expect(parseScreen("中x\(esc)[31my")[0].last?.column, 3, "a CJK character takes two columns")
expect(
  parseScreen("\(esc)[38:2::10:20:30mz")[0].first?.style.fg, .rgb(RGB(r: 10, g: 20, b: 30)),
  "colons, with an empty color space")
expect(
  parseScreen("\(esc)[2;3;4;7;91;104mz\(esc)[22;23;24;27;39;49mw")[0].map(\.style),
  [
    Style(fg: .index(9), bg: .index(12), dim: true, italic: true, underline: true, reverse: true), Style(),
  ], "every attribute on, then each off")
expect(
  parseScreen("a\(esc)[2Kb\tc")[0],
  [Span(text: "ab", style: Style(), column: 0), Span(text: "c", style: Style(), column: 8)],
  "other escapes dropped; a tab")
expect(cells("a"), 1, "a letter")
expect(cells("界"), 2, "CJK")
expect(cells("✳️"), 2, "an emoji")
expect(cells("—"), 1, "an ambiguous dash is narrow")
expect(resolve(.index(1), fallbackLook), fallbackLook.palette[1], "the terminal's own red")
expect(resolve(.index(196), fallbackLook), RGB(r: 255, g: 0, b: 0), "the cube")
expect(resolve(.index(244), fallbackLook), RGB(r: 128, g: 128, b: 128), "the grays")
expect(
  ink(Style(reverse: true), fallbackLook), Ink(fg: fallbackLook.background, bg: fallbackLook.foreground, alpha: 1),
  "reverse with default colors")
expect(ink(Style(fg: .index(2), dim: true), fallbackLook).alpha, 0.5, "dim")

// Photos
let home = URL(fileURLWithPath: "/Users/me")
@MainActor func folder(_ set: String?, exists: Bool = true) -> String {
  screenshotFolder(set, home: home) { _ in exists }.path
}
expect(folder(nil), "/Users/me/Desktop", "no folder set")
expect(folder("~/Downloads"), "/Users/me/Downloads", "a folder under home")
expect(folder("/Volumes/x"), "/Volumes/x", "a full path")
expect(folder("/Volumes/x", exists: false), "/Users/me/Desktop", "a folder that is gone")
expect(
  shotName(Date(timeIntervalSince1970: 0.25), in: .gmt), "Camera 1970-01-01 00.00.00.250.jpg",
  "a photo's name")

// Another machine's screen
func tag(_ kind: UInt8, _ body: [UInt8]) -> Data {
  let n = body.count
  return Data(
    [kind, UInt8(n >> 16), UInt8(n >> 8 & 0xff), UInt8(n & 0xff), 0, 0, 0, 0, 0, 0, 0] + body + [0, 0, 0, 0])
}
let flvHead = Data("FLV".utf8) + Data([1, 1, 0, 0, 0, 9, 0, 0, 0, 0])
let record: [UInt8] = [0x17, 0, 0, 0, 0, 1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 2, 0x67, 0x64, 1, 0, 1, 0x68]
let stream =
  flvHead + tag(18, [2, 0, 0]) + tag(9, record) + tag(9, [0x17, 1, 0, 0, 0, 0, 0, 0, 1, 0x65]) + tag(18, [])
  + tag(9, [0x27, 1, 0, 0, 0, 0, 0, 0, 1, 0x41])
let parts: [Flv.Part] = [
  .parameters([Data([0x67, 0x64]), Data([0x68])]), .picture(Data([0, 0, 0, 1, 0x65])),
  .picture(Data([0, 0, 0, 1, 0x41])),
]
var whole = Flv()
expect(try? whole.read(stream), parts, "parameters and pictures, the rest passed over")
var bitwise = Flv()
expect(stream.flatMap { (try? bitwise.read(Data([$0]))) ?? [] }, parts, "the same, a byte at a time")
var early = Flv()
expect(try? early.read(stream.dropLast(4)).count, 2, "a picture waits for its end")
expect(try? early.read(stream.suffix(4)), [parts[2]], "and no longer")
var wrong = Flv()
expect((try? wrong.read(Data("Permission denied.".utf8))) == nil, true, "something other than video")
var cut = Flv()
expect((try? cut.read(flvHead + tag(9, Array(record.prefix(14))))) == nil, true, "a record cut short")
expect(turned([1, 2, 3], by: 1), [2, 3, 1], "the next card")
expect(turned([1, 2, 3], by: -1), [3, 1, 2], "the one before")
expect(turned([1], by: 1), [1], "nothing to turn to")
expect([0, 1, 4, 9].map(patience), [1, 2, 16, 30], "asked less and less often, but asked")

print(failures == 0 ? "✓ all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
