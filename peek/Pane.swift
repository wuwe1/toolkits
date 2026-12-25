// A herdr pane as a card: its visible screen, read from herdr and drawn in the terminal's look
// (Ghostty's font and colors), cell by cell on a grid, scaled to the card rather than wrapped.
@preconcurrency import AppKit
import CoreText

// herdr here, or on a machine it has saved
struct Herdr: Sendable {
  var machine: String?

  private func run(_ args: [String], complaints: Bool = false) -> (data: Data, status: Int32)? {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    process.arguments = ["herdr"] + (machine.map { ["--machine", $0] } ?? []) + args
    let out = Pipe()
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = out
    process.standardError = complaints ? out : FileHandle.nullDevice
    guard (try? process.run()) != nil else { return nil }
    let data = out.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    return (data, process.terminationStatus)
  }

  // Its output, or nil when it is not there or fails
  func callAsFunction(_ args: [String]) -> Data? {
    guard let answer = run(args), answer.status == 0 else { return nil }
    return answer.data
  }

  // Whether the pane has closed. A machine that does not answer has not said so; herdr here not
  // answering has quit, and its panes with it.
  func closed(_ pane: String) -> Bool {
    guard let answer = run(["pane", "get", pane], complaints: true) else { return machine == nil }
    if answer.status == 0 { return false }
    return machine == nil || answer.data.range(of: Data("pane_not_found".utf8)) != nil
  }
}

// The pane's size in cells, from the layout of its tab
func paneGrid(_ pane: String, _ herdr: Herdr) -> (cols: Int, rows: Int)? {
  guard let data = herdr(["pane", "layout", "--pane", pane]),
    let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let layout = (json["result"] as? [String: Any])?["layout"] as? [String: Any],
    let panes = layout["panes"] as? [[String: Any]],
    let rect = panes.first(where: { $0["pane_id"] as? String == pane })?["rect"] as? [String: Any],
    let cols = rect["width"] as? Int, let rows = rect["height"] as? Int, cols > 0, rows > 0
  else { return nil }
  return (cols, rows)
}

// Ghostty's resolved colors and font. +show-config resolves the theme for one appearance; in dark
// mode the dark theme's own file is laid over it, which is right whichever one it resolved.
func currentLook(dark: Bool) -> Look {
  for bin in ["/usr/bin/env", "/Applications/Ghostty.app/Contents/MacOS/ghostty"] {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: bin)
    process.arguments = (bin == "/usr/bin/env" ? ["ghostty"] : []) + ["+show-config"]
    let out = Pipe()
    process.standardOutput = out
    process.standardError = FileHandle.nullDevice
    guard (try? process.run()) != nil else { continue }
    let data = out.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else { continue }
    var look = parseLook(String(decoding: data, as: UTF8.self))
    if dark, let theme = look.theme {
      let name = themeFor(theme, dark: true)
      let dirs = [
        NSHomeDirectory() + "/.config/ghostty/themes", "/Applications/Ghostty.app/Contents/Resources/ghostty/themes",
      ]
      if let file = dirs.map({ $0 + "/" + name }).first(where: { FileManager.default.fileExists(atPath: $0) }),
        let text = try? String(contentsOfFile: file, encoding: .utf8)
      {
        look = parseLook(text, into: look)
      }
    }
    return look
  }
  return fallbackLook
}

func cgColor(_ c: RGB, alpha: Double = 1) -> CGColor {
  CGColor(srgbRed: CGFloat(c.r) / 255, green: CGFloat(c.g) / 255, blue: CGFloat(c.b) / 255, alpha: alpha)
}

// The font at size 1 and its four faces; a cell's width and height in points per point of size
final class Typeface: @unchecked Sendable {
  let regular: CTFont, bold: CTFont, italic: CTFont, boldItalic: CTFont
  let cell: CGSize
  let ascent: CGFloat

  init(_ family: String) {
    var base = CTFontCreateWithName(family as CFString, 1, nil)
    // a name the system does not have comes back as some other font
    if (CTFontCopyFamilyName(base) as String) != family { base = CTFontCreateWithName("Menlo" as CFString, 1, nil) }
    func face(_ traits: CTFontSymbolicTraits) -> CTFont {
      CTFontCreateCopyWithSymbolicTraits(base, 1, nil, traits, traits) ?? base
    }
    regular = base
    bold = face(.traitBold)
    italic = face(.traitItalic)
    boldItalic = face([.traitBold, .traitItalic])
    var glyph = CGGlyph(0)
    var m: UniChar = 0x4D  // M
    CTFontGetGlyphsForCharacters(base, &m, &glyph, 1)
    let width = CTFontGetAdvancesForGlyphs(base, .horizontal, &glyph, nil, 1)
    ascent = CTFontGetAscent(base)
    cell = CGSize(width: width, height: ascent + CTFontGetDescent(base) + CTFontGetLeading(base))
  }

  func face(_ style: Style) -> CTFont {
    switch (style.bold, style.italic) {
    case (true, true): boldItalic
    case (true, false): bold
    case (false, true): italic
    case (false, false): regular
    }
  }
}

// The screen drawn into an image of the card's pixels: the grid as large as it fits
func paint(
  _ rows: [[Span]], grid: (cols: Int, rows: Int), look: Look, type: Typeface, pixels: (width: Int, height: Int)
) -> CGImage? {
  guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
    let context = CGContext(
      data: nil, width: pixels.width, height: pixels.height, bitsPerComponent: 8, bytesPerRow: 0,
      space: colorSpace,
      bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
  else { return nil }
  context.setFillColor(cgColor(look.background))
  context.fill(CGRect(x: 0, y: 0, width: pixels.width, height: pixels.height))
  let size = min(
    CGFloat(pixels.width) / (CGFloat(grid.cols) * type.cell.width),
    CGFloat(pixels.height) / (CGFloat(grid.rows) * type.cell.height))
  let w = type.cell.width * size, h = type.cell.height * size
  let top = CGFloat(pixels.height)
  context.textMatrix = .identity
  context.setShouldSmoothFonts(false)
  var faces: [ObjectIdentifier: CTFont] = [:]
  func sized(_ font: CTFont) -> CTFont {
    let key = ObjectIdentifier(font)
    if let f = faces[key] { return f }
    let f = CTFontCreateCopyWithAttributes(font, size, nil, nil)
    faces[key] = f
    return f
  }
  for (r, row) in rows.prefix(grid.rows).enumerated() {
    let baseline = top - CGFloat(r) * h - type.ascent * size
    for span in row {
      let paint = ink(span.style, look)
      let font = sized(type.face(span.style))
      var attributes: [CFString: Any] = [
        kCTFontAttributeName: font, kCTForegroundColorAttributeName: cgColor(paint.fg, alpha: paint.alpha),
      ]
      if span.style.underline { attributes[kCTUnderlineStyleAttributeName] = CTUnderlineStyle.single.rawValue }
      // narrow characters run together, as a monospace font lays them out; a wide one gets its
      // two cells to itself, since its fallback font's width is not two of ours
      var column = span.column
      var run = "", runColumn = column
      func draw(_ text: String, at col: Int, cells n: Int, centered: Bool) {
        let line = CTLineCreateWithAttributedString(
          CFAttributedStringCreate(nil, text as CFString, attributes as CFDictionary))
        var x = CGFloat(col) * w
        if centered { x += (CGFloat(n) * w - CTLineGetTypographicBounds(line, nil, nil, nil)) / 2 }
        context.textPosition = CGPoint(x: x, y: baseline)
        CTLineDraw(line, context)
      }
      let width = span.text.reduce(0) { $0 + cells($1) }
      if let bg = paint.bg {
        context.setFillColor(cgColor(bg))
        context.fill(
          CGRect(x: CGFloat(span.column) * w, y: top - CGFloat(r + 1) * h, width: CGFloat(width) * w, height: h))
      }
      for c in span.text {
        let n = cells(c)
        if n == 2 {
          if !run.isEmpty { draw(run, at: runColumn, cells: run.count, centered: false) }
          run = ""
          draw(String(c), at: column, cells: 2, centered: true)
        } else {
          if run.isEmpty { runColumn = column }
          run.append(c)
        }
        column += n
      }
      if !run.isEmpty { draw(run, at: runColumn, cells: run.count, centered: false) }
    }
  }
  return context.makeImage()
}

// Reads the pane as often as its card is seen: four times a second in front or spread out, every
// two seconds as a strip, not at all when hidden. All on a queue of its own.
final class PaneFeed: @unchecked Sendable {
  let pane: String
  let herdr: Herdr
  let picture: CALayer
  let look: Look
  let type: Typeface
  let queue = DispatchQueue(label: "peek.pane", qos: .userInitiated)
  let onGrid: @Sendable (CGSize) -> Void
  let onGone: @Sendable () -> Void
  // on the queue only
  private var grid: (cols: Int, rows: Int)
  private var pixels: (width: Int, height: Int) = (960, 600)
  private var tier: Tier = .live
  private var timer: DispatchSourceTimer?
  private var last: Data?
  private var drawn = ""
  private var ticks = 0
  private var misses = 0

  init(
    pane: String, herdr: Herdr, grid: (cols: Int, rows: Int), look: Look, picture: CALayer,
    onGrid: @escaping @Sendable (CGSize) -> Void, onGone: @escaping @Sendable () -> Void
  ) {
    self.pane = pane
    self.herdr = herdr
    self.grid = grid
    self.look = look
    self.type = Typeface(look.font)
    self.picture = picture
    self.onGrid = onGrid
    self.onGone = onGone
  }

  // The card's shape: the grid in cells of the font
  var aspect: CGSize { queue.sync { shape(grid) } }
  private func shape(_ g: (cols: Int, rows: Int)) -> CGSize {
    CGSize(width: CGFloat(g.cols) * type.cell.width, height: CGFloat(g.rows) * type.cell.height)
  }

  // The first picture, before the card is shown; false when the pane cannot be read
  func first(pixels: (width: Int, height: Int)) -> Bool {
    queue.sync {
      self.pixels = pixels
      return tick()
    }
  }

  func tune(_ tier: Tier, pixels: (width: Int, height: Int)) {
    queue.async { [self] in
      let changed = tier != self.tier || pixels != self.pixels
      self.tier = tier
      self.pixels = pixels
      guard changed else { return }
      timer?.cancel()
      timer = nil
      let seconds: Double? =
        switch tier {
        case .live: 0.25
        case .strip: 2
        case .still: nil
        }
      guard let seconds else { return }
      let t = DispatchSource.makeTimerSource(queue: queue)
      t.schedule(deadline: .now(), repeating: seconds, leeway: .milliseconds(Int(seconds * 100)))
      t.setEventHandler { [weak self] in _ = self?.tick() }
      t.resume()
      timer = t
    }
  }

  func stop() {
    queue.async { [self] in
      timer?.cancel()
      timer = nil
    }
  }

  // The last screen stays while a machine does not answer, but not as if it were the present
  private func fade(_ on: Bool) {
    CATransaction.begin()
    picture.opacity = on ? 0.35 : 1
    CATransaction.commit()
  }

  @discardableResult private func tick() -> Bool {
    ticks += 1
    // a pane resized: every two seconds or so is soon enough
    if ticks % 8 == 0, let g = paneGrid(pane, herdr), g != grid {
      grid = g
      onGrid(shape(g))
    }
    guard let data = herdr(["pane", "read", pane, "--source", "visible", "--format", "ansi"]) else {
      misses += 1
      if misses == 3 { fade(true) }
      if misses >= 3 && herdr.closed(pane) { onGone() }
      return false
    }
    if misses >= 3 { fade(false) }
    misses = 0
    let key = "\(pixels.width)x\(pixels.height) \(grid.cols)x\(grid.rows)"
    guard data != last || key != drawn else { return true }
    last = data
    drawn = key
    guard
      let image = paint(
        parseScreen(String(decoding: data, as: UTF8.self)), grid: grid, look: look, type: type, pixels: pixels)
    else { return false }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    picture.contents = image
    CATransaction.commit()
    return true
  }
}
