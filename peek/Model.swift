// What needs neither a screen nor a running app, so tests can run it: the command line, how a query
// picks a window, where things go, how hard each card works, and what the command and the stack
// say to each other.
import CoreGraphics
import Foundation

// MARK: The command line

struct Placement: Codable, Equatable, Sendable {
  var at: String?
  var size: Double?
}

enum Command: Equatable, Sendable {
  case list
  case window(String)
  case video(String)
  case front(String)
  case order([String])
  case fan(Bool)
  case camera(String?)
  case close(String?)
}

enum ParseError: Error, Equatable {
  case usage
  case message(String)
}

let positions = ["top-left", "top", "top-right", "bottom-left", "bottom", "bottom-right"]

func parse(_ all: [String]) -> Result<(Command, Placement), ParseError> {
  // --at and --size, for the stack and the camera; what is left is the verb and its operands
  var placement = Placement()
  var args: [String] = []
  var i = 0
  while i < all.count {
    let a = all[i]
    i += 1
    guard a == "--at" || a == "--size" else {
      args.append(a)
      continue
    }
    guard i < all.count else { return .failure(.message("\(a) needs a value")) }
    let v = all[i]
    i += 1
    if a == "--size" {
      guard let n = Double(v.trimmingCharacters(in: .whitespaces)), n >= 80 else {
        return .failure(.message("--size takes a number of points, 80 or more, not '\(v)'"))
      }
      placement.size = n
      continue
    }
    let xy = v.split(separator: ",", omittingEmptySubsequences: false)
    guard positions.contains(v) || (xy.count == 2 && xy.allSatisfy { Double($0.trimmingCharacters(in: .whitespaces)) != nil }) else {
      return .failure(.message("--at takes \(positions.joined(separator: ", ")) or X,Y like 900,120, not '\(v)'"))
    }
    placement.at = v
  }
  let command: Command? =
    switch (args.first ?? "", args.count) {
    case ("list", 1): .list
    case ("window", 2): .window(args[1])
    case ("video", 2): .video(args[1])
    case ("front", 2): .front(args[1])
    case ("order", 2...): .order(Array(args.dropFirst()))
    case ("fan", 1): .fan(true)
    case ("fan", 2) where args[1] == "off": .fan(false)
    case ("camera", 1...2): .camera(args.count == 2 ? args[1] : nil)
    case ("close", 1...2): .close(args.count == 2 ? args[1] : nil)
    default: nil
    }
  guard let command else { return .failure(.usage) }
  return .success((command, placement))
}

// MARK: Picking a window

struct Window: Codable, Equatable, Sendable {
  let id: UInt32
  let app: String
  var bundleId: String?
  let title: String
  let onScreen: Bool
  let width: Int
  let height: Int
  // Every name the app goes by: the localized one the system shows (访达), the one in its bundle
  // (Finder), the .app file's. Not printed.
  var names: [String] = []

  enum CodingKeys: String, CodingKey { case id, app, bundleId, title, onScreen, width, height }
}

private let loose: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive, .widthInsensitive]
private func same(_ a: String, _ b: String) -> Bool { a.compare(b, options: loose) == .orderedSame }
private func holds(_ a: String, _ b: String) -> Bool { a.range(of: b, options: loose) != nil }

// A window id; else, tier by tier, an app's bundle id, an app's name, part of an app's name, part
// of a title. Within the first tier that has any: one on screen before one that is not, then the
// largest. So "Finder" finds Finder on a Chinese system, and "Safari" a Safari window before a
// Chrome window whose title mentions Safari.
func find(_ windows: [Window], _ query: String) -> Window? {
  if let n = UInt32(query) { return windows.first { $0.id == n } }
  let tiers: [(Window) -> Bool] = [
    { $0.bundleId.map { same($0, query) } ?? false },
    { w in ([w.app] + w.names).contains { same($0, query) } },
    { w in ([w.app] + w.names).contains { holds($0, query) } },
    { holds($0.title, query) },
  ]
  for tier in tiers {
    let hits = windows.filter(tier)
    if let best = hits.max(by: { a, b in a.onScreen != b.onScreen ? b.onScreen : a.width * a.height < b.width * b.height }) {
      return best
    }
  }
  return nil
}

// MARK: Geometry

// A card's shape fitted into a square: a tall window is drawn narrower, not taller
func fitted(_ aspect: CGSize, in side: CGFloat) -> CGSize {
  guard aspect.width > 0, aspect.height > 0 else { return CGSize(width: side, height: side) }
  return aspect.width >= aspect.height
    ? CGSize(width: side, height: side * aspect.height / aspect.width)
    : CGSize(width: side * aspect.width / aspect.height, height: side)
}

// A card's shape as large as it fits in a box: piled up, a card behind takes the front card's box
func fitted(_ aspect: CGSize, inside box: CGSize) -> CGSize {
  guard aspect.width > 0, aspect.height > 0 else { return box }
  let scale = min(box.width / aspect.width, box.height / aspect.height)
  return CGSize(width: aspect.width * scale, height: aspect.height * scale)
}

// Where something of `size` goes on a screen. X,Y counts from the screen's top-left; AppKit counts
// y up from the bottom.
func place(_ at: String, _ size: CGSize, screen: CGRect, visible area: CGRect) -> CGRect {
  let xy = at.split(separator: ",")
  if xy.count == 2, let x = Double(xy[0].trimmingCharacters(in: .whitespaces)), let y = Double(xy[1].trimmingCharacters(in: .whitespaces)) {
    return CGRect(x: screen.minX + x, y: screen.maxY - y - size.height, width: size.width, height: size.height)
  }
  let margin: CGFloat = 16
  let x = at.hasSuffix("left") ? area.minX + margin
    : (at == "top" || at == "bottom") ? area.midX - size.width / 2
    : area.maxX - margin - size.width
  let y = at.hasPrefix("top") ? area.maxY - margin - size.height : area.minY + margin
  return CGRect(x: x, y: y, width: size.width, height: size.height)
}

// MARK: How hard a card works

// Piled up, only the front card is seen whole; up to three more show a strip; the rest are hidden.
// Each is captured as often as that warrants. A hidden card, and every card while the stack cannot
// be seen, gets a frame now and then rather than none: its stream keeps running, so it shows again
// at once, without the hundred-odd milliseconds a restarted stream takes.
enum Tier: Equatable, Sendable {
  case live, strip, still

  var secondsPerFrame: Double {
    switch self {
    case .live: 1.0 / 30
    case .strip: 0.5
    case .still: 10
    }
  }
}

func tier(index: Int, fanned: Bool, seen: Bool) -> Tier {
  guard seen else { return .still }
  if fanned || index == 0 { return .live }
  return index <= 3 ? .strip : .still
}

// Piled up, a card behind the front one is drawn this much smaller per place
let shrink: CGFloat = 0.07

// The pixels a card needs: its size on screen, at the screen's scale
func pixels(_ size: CGSize, scale: CGFloat) -> (width: Int, height: Int) {
  (max(Int((size.width * scale).rounded(.up)), 2), max(Int((size.height * scale).rounded(.up)), 2))
}

// MARK: What the command and the stack say: one line of JSON each way

struct CardInfo: Codable, Equatable, Sendable {
  var id: String?
  var kind: String  // window, video, camera
  var window: UInt32?
  var app: String?
  var bundleId: String?
  var title: String?
  var url: String?
  var name: String?
  var width: Int?
  var height: Int?
}

enum Request: Codable, Equatable, Sendable {
  case add(CardInfo, Placement)
  case camera(id: String, Placement)
  case list
  case front(String)
  case order([String])
  case fan(Bool)
  case close(String?)
}

struct Reply: Codable, Equatable, Sendable {
  var error: String?
  var card: CardInfo?
  var stack: [CardInfo]?
  var camera: CardInfo?
  var closed: [String]?
  var fanned: Bool?
}

func encode<T: Encodable>(_ value: T) -> Data {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
  return (try? encoder.encode(value)) ?? Data("{}".utf8)
}

func decode<T: Decodable>(_ type: T.Type, _ data: Data) -> T? { try? JSONDecoder().decode(type, from: data) }
