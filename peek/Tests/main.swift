// Model.swift's tests: swiftc builds them with it, without AppKit, and runs them (flake.nix checks)
import CoreGraphics
import Foundation

nonisolated(unsafe) var failures = 0
func expect<T: Equatable>(_ got: T, _ want: T, _ what: String, line: Int = #line) {
  if got != want {
    failures += 1
    print("✗ line \(line): \(what)\n  got  \(got)\n  want \(want)")
  }
}

// The command line
func parsed(_ s: String) -> Result<(Command, Placement), ParseError> { parse(s.split(separator: " ").map(String.init)) }
func command(_ s: String) -> Command? { if case .success(let (c, _)) = parsed(s) { c } else { nil } }
expect(command("list"), .list, "list")
expect(command("window Finder"), .window("Finder"), "a window by name")
expect(command("order c2 c1"), .order(["c2", "c1"]), "order takes several ids")
expect(command("fan"), .fan(true), "fan")
expect(command("fan off"), .fan(false), "fan off")
expect(command("fan on"), nil, "fan takes only off")
expect(command("close"), .close(nil), "close everything")
expect(command("camera FaceTime"), .camera("FaceTime"), "a camera by name")
expect(command("window"), nil, "window needs a query")
if case .success(let (c, p)) = parsed("window --at top-left Chrome --size 320") {
  expect(c, .window("Chrome"), "options go anywhere")
  expect(p, Placement(at: "top-left", size: 320), "--at and --size")
} else { expect(true, false, "options go anywhere") }
expect(parsed("window x --size 10").map { _ in 0 }, .failure(.message("--size takes a number of points, 80 or more, not '10'")), "too small")
expect(parsed("window x --at middle").map { _ in 0 }, .failure(.message("--at takes top-left, top, top-right, bottom-left, bottom, bottom-right or X,Y like 900,120, not 'middle'")), "no such position")
expect(parsed("window x --at 900,120").map { $0.1.at }, .success("900,120"), "X,Y")

// Picking a window
let finder = Window(id: 10, app: "访达", bundleId: "com.apple.finder", title: "下载", onScreen: true, width: 900, height: 600, names: ["访达", "Finder"])
let safari = Window(id: 20, app: "Safari", bundleId: "com.apple.Safari", title: "Apple", onScreen: true, width: 800, height: 600, names: ["Safari"])
let chrome = Window(id: 30, app: "Google Chrome", bundleId: "com.google.Chrome", title: "Safari vs Chrome", onScreen: true, width: 1500, height: 900, names: ["Google Chrome", "Chrome"])
let hidden = Window(id: 40, app: "Google Chrome", bundleId: "com.google.Chrome", title: "big", onScreen: false, width: 3000, height: 2000, names: ["Google Chrome"])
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
expect(fitted(CGSize(width: 1000, height: 1000), inside: CGSize(width: 480, height: 270)), CGSize(width: 270, height: 270), "a square in a wide box")
let screen = CGRect(x: 0, y: 0, width: 1512, height: 982), visible = CGRect(x: 0, y: 0, width: 1512, height: 949)
expect(place("bottom-right", CGSize(width: 100, height: 50), screen: screen, visible: visible), CGRect(x: 1396, y: 16, width: 100, height: 50), "bottom-right")
expect(place("top-left", CGSize(width: 100, height: 50), screen: screen, visible: visible), CGRect(x: 16, y: 883, width: 100, height: 50), "top-left")
expect(place("900,120", CGSize(width: 100, height: 50), screen: screen, visible: visible), CGRect(x: 900, y: 812, width: 100, height: 50), "X,Y from the top-left")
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
  .add(CardInfo(kind: "window", window: 7, app: "访达", bundleId: "com.apple.finder", title: "t", width: 1, height: 2), Placement(at: "top", size: 300)),
  .add(CardInfo(kind: "video", url: "https://x/y.m3u8"), Placement()),
  .camera(id: "uid", Placement()), .list, .front("c1"), .order(["c2", "c1"]), .fan(false), .close(nil), .close("camera"),
]
for r in requests { expect(decode(Request.self, encode(r)), r, "\(r) survives the socket") }
let reply = Reply(card: CardInfo(id: "c1", kind: "video", url: "https://a/b"))
expect(decode(Reply.self, encode(reply)), reply, "a reply survives the socket")
expect(String(decoding: encode(CardInfo(id: "c1", kind: "video", url: "https://a/b")), as: UTF8.self), #"{"id":"c1","kind":"video","url":"https://a/b"}"#, "unset fields are left out, slashes as they are")
expect(String(decoding: encode(finder), as: UTF8.self).contains("names"), false, "a window's other names are not printed")

print(failures == 0 ? "✓ all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
