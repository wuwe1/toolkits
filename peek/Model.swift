// What needs neither a screen nor a running app, so tests can run it: the command line, how a query
// picks a window, where things go, how hard each card works, what the command and the stack say to
// each other, and how a terminal's screen reads.
import CoreGraphics
import Foundation

// MARK: The command line

struct Placement: Codable, Equatable, Sendable {
  var at: String?
  var size: Double?
}

enum Command: Equatable, Sendable {
  case list
  case record(UInt32, Double?, String)
  case window(String)
  case video(String)
  case file(String)
  case pane(String, on: String?)
  case screen(String)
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
    guard
      positions.contains(v)
        || (xy.count == 2 && xy.allSatisfy { Double($0.trimmingCharacters(in: .whitespaces)) != nil })
    else {
      return .failure(.message("--at takes \(positions.joined(separator: ", ")) or X,Y like 900,120, not '\(v)'"))
    }
    placement.at = v
  }
  let command: Command? =
    switch (args.first ?? "", args.count) {
    case ("list", 1): .list
    case ("record", 4):
      if let id = UInt32(args[1]), id > 0, args[3].hasSuffix(".mov"), placement == Placement() {
        if args[2] == "-" {
          .record(id, nil, args[3])
        } else if let seconds = Double(args[2]), seconds > 0, seconds <= 86400 {
          .record(id, seconds, args[3])
        } else {
          nil
        }
      } else {
        nil
      }
    case ("window", 2): .window(args[1])
    case ("video", 2): .video(args[1])
    case ("file", 2): .file(args[1])
    case ("pane", 2): .pane(args[1], on: nil)
    case ("pane", 3): .pane(args[2], on: args[1])
    // not an option: ssh would take it for one of its own
    case ("screen", 2) where !args[1].hasPrefix("-"): .screen(args[1])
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
    if let best = hits.max(by: { a, b in a.onScreen != b.onScreen ? b.onScreen : a.width * a.height < b.width * b.height
    }) {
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

// The stack's width: the front card's longer side, in points
func clampWidth(_ width: CGFloat) -> CGFloat { min(max(width, 80), 1600) }

// Dragging the front card's inner corner (the one facing into the screen) by `drag`, y counting
// down: the card follows the pointer with its shape kept and its outer corner where it was
func resized(_ width: CGFloat, aspect: CGSize, by drag: CGSize, right: Bool, bottom: Bool) -> CGFloat {
  let card = fitted(aspect, in: width)
  let dx = right ? -drag.width : drag.width
  let dy = bottom ? -drag.height : drag.height
  // the axis the pointer moved further along, for the card's size, leads
  let sx = (card.width + dx) / card.width, sy = (card.height + dy) / card.height
  return clampWidth(width * (abs(sx - 1) >= abs(sy - 1) ? sx : sy))
}

// Piled up, how far the edges of the cards behind the front one show
func strips(_ count: Int) -> CGFloat { 8 * CGFloat(min(max(count - 1, 0), 3)) }

// Spread out, card by card from the front: the front card keeps its piled-up size (and, laid out
// from the same corner, its place), so the × under the pointer stays put; the others line up
// beyond it, as large as the room left allows. The spread-out cards then cover every point the
// piled-up ones did, so a pointer that spread them cannot find itself outside and pile them up.
func spread(_ aspects: [CGSize], width: CGFloat, room: CGSize, gap: CGFloat) -> [CGSize] {
  guard let first = aspects.first else { return [] }
  let front = fitted(first, in: width)
  let rest = aspects.dropFirst()
  let side = min(width * 0.75, room.width)
  let left = room.height - front.height - gap * CGFloat(rest.count)
  let total = rest.reduce(0) { $0 + fitted($1, in: side).height }
  // heights grow with the side, so one factor fits them all; never smaller than a strip to click
  let fit = total > left ? max(side * left / total, max(strips(aspects.count), 24) + 1) : side
  return [front] + rest.map { fitted($0, in: fit) }
}

// Where something of `size` goes on a screen. X,Y counts from the screen's top-left; AppKit counts
// y up from the bottom.
func place(_ at: String, _ size: CGSize, screen: CGRect, visible area: CGRect) -> CGRect {
  let xy = at.split(separator: ",")
  if xy.count == 2, let x = Double(xy[0].trimmingCharacters(in: .whitespaces)),
    let y = Double(xy[1].trimmingCharacters(in: .whitespaces))
  {
    return CGRect(x: screen.minX + x, y: screen.maxY - y - size.height, width: size.width, height: size.height)
  }
  let margin: CGFloat = 16
  let x =
    at.hasSuffix("left")
    ? area.minX + margin
    : (at == "top" || at == "bottom")
      ? area.midX - size.width / 2
      : area.maxX - margin - size.width
  let y = at.hasPrefix("top") ? area.maxY - margin - size.height : area.minY + margin
  return CGRect(x: x, y: y, width: size.width, height: size.height)
}

// MARK: Photos

// Where the system's screenshots go: the folder set in its options, else the Desktop, which is also
// where they go when the folder is gone
func screenshotFolder(_ set: String?, home: URL, exists: (String) -> Bool) -> URL {
  let desktop = home.appendingPathComponent("Desktop")
  guard let set, !set.isEmpty else { return desktop }
  let path = set == "~" || set.hasPrefix("~/") ? home.path + set.dropFirst() : set
  return exists(path) ? URL(fileURLWithPath: path) : desktop
}

// To the millisecond: two quick shots do not share a name
func shotName(_ date: Date, in zone: TimeZone) -> String {
  let format = DateFormatter()
  format.locale = Locale(identifier: "en_US_POSIX")
  format.timeZone = zone
  format.dateFormat = "yyyy-MM-dd HH.mm.ss.SSS"
  return "Camera \(format.string(from: date)).jpg"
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

// MARK: The terminal's look: Ghostty's colors and font

struct RGB: Equatable, Sendable, CustomStringConvertible {
  var r: UInt8, g: UInt8, b: UInt8
  var description: String { String(format: "#%02x%02x%02x", r, g, b) }
}

extension RGB {
  init?(hex: String) {
    let digits = hex.hasPrefix("#") ? hex.dropFirst() : Substring(hex)
    guard digits.count == 6, let v = UInt32(digits, radix: 16) else { return nil }
    self.init(v)
  }

  init(_ v: UInt32) {
    self.init(r: UInt8(v >> 16 & 0xff), g: UInt8(v >> 8 & 0xff), b: UInt8(v & 0xff))
  }
}

struct Look: Equatable, Sendable {
  var background: RGB
  var foreground: RGB
  var palette: [RGB]  // the 16 terminal colors
  var font: String
  var theme: String?
}

// Without Ghostty: its Claude Light theme, as sessions shot falls back to
let fallbackLook = Look(
  background: RGB(0xfaf9f5), foreground: RGB(0x141413),
  palette: [
    0x0a0a0a, 0xa84b3a, 0x2e7c4c, 0x8a6220, 0x184e95, 0x882b4d, 0x066049, 0xb6b5aa,
    0x51504d, 0xe34a4a, 0x639900, 0xb87700, 0x3886e5, 0xd55382, 0x199f70, 0xe2e1da,
  ].map { RGB($0) },
  font: "Menlo")

// Lines of `key = value`, as in Ghostty's config, its theme files and `ghostty +show-config`. The
// first font-family is the one asked for; the rest are fallbacks.
func parseLook(_ text: String, into base: Look = fallbackLook) -> Look {
  var look = base
  var font: String?
  for line in text.split(whereSeparator: \.isNewline) {
    guard let eq = line.firstIndex(of: "=") else { continue }
    let key = line[..<eq].trimmingCharacters(in: .whitespaces)
    let value = line[line.index(after: eq)...].trimmingCharacters(in: .whitespaces)
    switch key {
    case "background": if let c = RGB(hex: value) { look.background = c }
    case "foreground": if let c = RGB(hex: value) { look.foreground = c }
    case "palette":
      let parts = value.split(separator: "=", maxSplits: 1)
      if parts.count == 2, let n = Int(parts[0]), (0..<16).contains(n), let c = RGB(hex: String(parts[1])) {
        look.palette[n] = c
      }
    case "font-family" where font == nil && !value.isEmpty:
      let family = value.trimmingCharacters(in: CharacterSet(charactersIn: "\""))
      font = family
      look.font = family
    case "theme": look.theme = value
    default: break
    }
  }
  return look
}

// `theme = light:A,dark:B` names one theme per appearance; a plain name is both
func themeFor(_ theme: String, dark: Bool) -> String {
  var parts: [String: String] = [:]
  for part in theme.split(separator: ",") {
    let p = part.trimmingCharacters(in: .whitespaces)
    for mode in ["light", "dark"] where p.hasPrefix(mode + ":") {
      parts[mode] = p.dropFirst(mode.count + 1).trimmingCharacters(in: .whitespaces)
    }
  }
  return parts[dark ? "dark" : "light"] ?? theme.trimmingCharacters(in: .whitespaces)
}

// MARK: A terminal's screen, as `herdr pane read --format ansi` prints it

enum TermColor: Equatable, Sendable {
  case index(Int)  // 0-15 the terminal's colors, 16-255 xterm's cube and grays
  case rgb(RGB)
}

struct Style: Equatable, Sendable {
  var fg: TermColor?
  var bg: TermColor?
  var bold = false, dim = false, italic = false, underline = false, reverse = false
}

// Text in one style, from a column on
struct Span: Equatable, Sendable {
  var text: String
  var style: Style
  var column: Int
}

// How many cells a character takes, as a terminal counts: CJK and emoji two, marks none
func cells(_ c: Character) -> Int {
  let scalars = c.unicodeScalars
  guard let first = scalars.first else { return 0 }
  if scalars.contains(where: { $0.value == 0xFE0F }) || first.properties.isEmojiPresentation { return 2 }
  switch first.properties.generalCategory {
  case .nonspacingMark, .enclosingMark, .format: return 0
  default: break
  }
  let v = first.value
  let wide: [ClosedRange<UInt32>] = [
    0x1100...0x115F, 0x2E80...0x303E, 0x3041...0x33FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xA000...0xA4CF,
    0xAC00...0xD7A3, 0xF900...0xFAFF, 0xFE30...0xFE4F, 0xFF00...0xFF60, 0xFFE0...0xFFE6,
    0x1F300...0x1F64F, 0x1F900...0x1F9FF, 0x20000...0x3FFFD,
  ]
  return wide.contains { $0.contains(v) } ? 2 : 1
}

// Rows of spans. SGR sets the style (16, 256 and true colors; bold, dim, italic, underline,
// reverse); every other escape, OSC included, is dropped.
func parseScreen(_ text: String) -> [[Span]] {
  var rows: [[Span]] = [[]]
  var style = Style()
  var column = 0
  var run = "", runColumn = 0
  func flush() {
    if !run.isEmpty { rows[rows.count - 1].append(Span(text: run, style: style, column: runColumn)) }
    run = ""
  }
  var chars = text[...]
  while let c = chars.popFirst() {
    switch c {
    case "\u{1B}":
      guard let kind = chars.popFirst() else { break }
      if kind == "[" {
        var params = ""
        while let p = chars.popFirst() {
          guard let a = p.asciiValue, !(0x40...0x7E).contains(a) else {
            if p == "m" {
              flush()
              apply(params, to: &style)
            }
            break
          }
          params.append(p)
        }
      } else if kind == "]" {
        // OSC: up to BEL or ESC \\
        while let p = chars.popFirst() {
          if p == "\u{07}" { break }
          if p == "\u{1B}" {
            if chars.first == "\\" { chars.removeFirst() }
            break
          }
        }
      }
    case "\n", "\r\n":
      flush()
      rows.append([])
      column = 0
    case "\t":
      flush()
      column = (column / 8 + 1) * 8
    default:
      if let a = c.asciiValue, a < 0x20 || a == 0x7F { continue }
      if run.isEmpty { runColumn = column }
      run.append(c)
      column += cells(c)
    }
  }
  flush()
  if rows.count > 1 && rows[rows.count - 1].isEmpty { rows.removeLast() }  // the line ending the last row
  return rows
}

func apply(_ params: String, to style: inout Style) {
  // ; and : both separate: 38:5:n is 38;5;n
  let p = params.split(separator: ";", omittingEmptySubsequences: false).flatMap {
    $0.split(separator: ":", omittingEmptySubsequences: false)
  }.map { Int($0) }
  if p.isEmpty || p == [nil] {
    style = Style()
    return
  }
  var i = 0
  func color() -> TermColor? {
    // after 38 or 48: 5;n or 2;r;g;b (or 2::r:g:b, with an empty color space)
    guard i + 1 < p.count else { return nil }
    if p[i + 1] == 5, i + 2 < p.count, let n = p[i + 2] {
      i += 2
      return .index(max(0, min(n, 255)))
    }
    if p[i + 1] == 2 {
      var j = i + 2
      if j < p.count, p[j] == nil, p.count - j >= 4 { j += 1 }
      guard j + 2 < p.count, let r = p[j], let g = p[j + 1], let b = p[j + 2] else { return nil }
      i = j + 2
      return .rgb(RGB(r: UInt8(clamping: r), g: UInt8(clamping: g), b: UInt8(clamping: b)))
    }
    return nil
  }
  while i < p.count {
    switch p[i] ?? 0 {
    case 0: style = Style()
    case 1: style.bold = true
    case 2: style.dim = true
    case 3: style.italic = true
    case 4: style.underline = true
    case 7: style.reverse = true
    case 22: style.bold = false; style.dim = false
    case 23: style.italic = false
    case 24: style.underline = false
    case 27: style.reverse = false
    case let n where (30...37).contains(n): style.fg = .index(n - 30)
    case let n where (90...97).contains(n): style.fg = .index(n - 90 + 8)
    case 38: style.fg = color() ?? style.fg
    case 39: style.fg = nil
    case let n where (40...47).contains(n): style.bg = .index(n - 40)
    case let n where (100...107).contains(n): style.bg = .index(n - 100 + 8)
    case 48: style.bg = color() ?? style.bg
    case 49: style.bg = nil
    default: break
    }
    i += 1
  }
}

func resolve(_ color: TermColor, _ look: Look) -> RGB {
  switch color {
  case .rgb(let c): return c
  case .index(let n) where n < 16: return look.palette[n]
  case .index(let n) where n < 232:
    let levels: [UInt8] = [0, 95, 135, 175, 215, 255]
    let m = n - 16
    return RGB(r: levels[m / 36], g: levels[m / 6 % 6], b: levels[m % 6])
  case .index(let n):
    let v = UInt8(8 + 10 * (n - 232))
    return RGB(r: v, g: v, b: v)
  }
}

// What a style paints: its text color, at full or half strength, and a background, if any
struct Ink: Equatable, Sendable {
  var fg: RGB
  var bg: RGB?
  var alpha: Double
}

func ink(_ style: Style, _ look: Look) -> Ink {
  var fg = style.fg.map { resolve($0, look) } ?? look.foreground
  var bg = style.bg.map { resolve($0, look) }
  if style.reverse { (fg, bg) = (bg ?? look.background, fg) }
  return Ink(fg: fg, bg: bg, alpha: style.dim ? 0.5 : 1)
}

// MARK: Another machine's screen, as it arrives: H.264 in FLV

// FLV gives each picture's length before the picture, so one is decoded as soon as it is all here.
// Bare H.264 ends a picture only where the next begins: always a frame late.
struct Flv {
  enum Part: Equatable, Sendable {
    case parameters([Data])  // SPS and PPS, before the first picture and after a change
    case picture(Data)  // its NAL units, each after its length in four bytes
  }

  struct Malformed: Error, Equatable {}

  private var rest = Data()
  private var started = false

  // Whole parts out of what has come so far. Anything but video is passed over: the far side sends
  // an empty script tag every second in which its screen stands still.
  mutating func read(_ data: Data) throws(Malformed) -> [Part] {
    rest.append(data)
    var bytes = rest[...]
    var parts: [Part] = []
    if !started {
      guard bytes.count >= 13 else { return [] }
      guard bytes.starts(with: Array("FLV".utf8)) else { throw Malformed() }
      bytes = bytes.dropFirst(13)
      started = true
    }
    while bytes.count >= 11 {
      let size = big(bytes.dropFirst(1).prefix(3))
      guard bytes.count >= 11 + size + 4 else { break }
      if bytes[bytes.startIndex] == 9, let part = try video(bytes.dropFirst(11).prefix(size)) { parts.append(part) }
      bytes = bytes.dropFirst(11 + size + 4)
    }
    rest = Data(bytes)
    return parts
  }

  // Frame type and codec, packet type, three bytes of composition time, then the packet
  private func video(_ body: Data) throws(Malformed) -> Part? {
    guard body.count >= 5, body[body.startIndex] & 0x0f == 7 else { throw Malformed() }
    let packet = body.dropFirst(5)
    switch body[body.startIndex + 1] {
    case 0: return .parameters(try parameterSets(packet))
    case 1: return .picture(Data(packet))
    default: return nil  // the end of the sequence
    }
  }

  // An AVCDecoderConfigurationRecord: six bytes, the last counting the SPS, then those, then a count
  // of PPS and those, each after its length in two bytes
  private func parameterSets(_ record: Data) throws(Malformed) -> [Data] {
    var bytes = record.dropFirst(5)
    var sets: [Data] = []
    for mask: UInt8 in [0x1f, 0xff] {
      guard let count = bytes.first else { throw Malformed() }
      bytes = bytes.dropFirst()
      for _ in 0..<(count & mask) {
        guard bytes.count >= 2 else { throw Malformed() }
        let size = big(bytes.prefix(2))
        guard bytes.count >= 2 + size else { throw Malformed() }
        sets.append(Data(bytes.dropFirst(2).prefix(size)))
        bytes = bytes.dropFirst(2 + size)
      }
    }
    guard sets.count >= 2 else { throw Malformed() }
    return sets
  }
}

private func big(_ bytes: Data) -> Int { bytes.reduce(0) { $0 << 8 | Int($1) } }

// The next card to the front and the front one to the back, or the other way round: pressed over and
// over, it comes past every card
func turned<T>(_ cards: [T], by step: Int) -> [T] {
  step > 0 ? Array(cards.dropFirst() + cards.prefix(1)) : Array(cards.suffix(1) + cards.dropLast())
}

// How long to wait before asking a machine again, after so many times without a picture
func patience(_ misses: Int) -> Double { min(pow(2, Double(misses)), 30) }

// MARK: What the command and the stack say: one line of JSON each way

struct CardInfo: Codable, Equatable, Sendable {
  var id: String?
  enum Kind: String, Codable, Sendable {
    case window, video, file, pane, screen, camera
  }
  var kind: Kind
  var window: UInt32?
  var path: String?
  var pane: String?
  var agent: String?
  var machine: String?  // the one this card shows, when it is not this one
  var app: String?
  var bundleId: String?
  var title: String?
  var url: String?
  var name: String?
  var width: Int?
  var height: Int?
  var shortcut: String?  // takes a photo; absent when another app holds the keys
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
