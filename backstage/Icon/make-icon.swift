// Draws Backstage's icon: a stage curtain drawn back from a list of jobs, each with the status dot
// the app uses. Drawn, not an SF Symbol: Apple's license keeps those out of app icons. Run it with
// make-icon.sh, which turns the PNG into AppIcon.icns; both are committed, since iconutil is
// macOS's and not in the Nix build.
import AppKit

let size: CGFloat = 1024
let image = NSImage(size: NSSize(width: size, height: size), flipped: false) { _ in
  // macOS's icon grid: an 824-point body centered in 1024, corner radius 185
  let body = NSRect(x: 100, y: 100, width: 824, height: 824)
  let shape = NSBezierPath(roundedRect: body, xRadius: 185, yRadius: 185)

  NSGraphicsContext.saveGraphicsState()
  let shadow = NSShadow()
  shadow.shadowColor = .black.withAlphaComponent(0.35)
  shadow.shadowOffset = NSSize(width: 0, height: -12)
  shadow.shadowBlurRadius = 28
  shadow.set()
  NSColor(srgbRed: 0.10, green: 0.10, blue: 0.12, alpha: 1).setFill()
  shape.fill()
  NSGraphicsContext.restoreGraphicsState()

  NSGraphicsContext.saveGraphicsState()
  shape.addClip()
  NSGradient(
    starting:
      NSColor(srgbRed: 0.20, green: 0.21, blue: 0.25, alpha: 1),
    ending: NSColor(srgbRed: 0.08, green: 0.08, blue: 0.10, alpha: 1))?.draw(in: body, angle: -90)

  // The jobs: three rows, a dot and a bar each
  let rows: [(NSColor, CGFloat)] = [
    (NSColor(srgbRed: 0.20, green: 0.78, blue: 0.35, alpha: 1), 0.62),
    (NSColor(srgbRed: 0.20, green: 0.78, blue: 0.35, alpha: 1), 0.48),
    (NSColor(white: 1, alpha: 0.28), 0.56),
  ]
  for (i, (dot, length)) in rows.enumerated() {
    let y = 590 - CGFloat(i) * 120
    dot.setFill()
    NSBezierPath(ovalIn: NSRect(x: 300, y: y - 24, width: 48, height: 48)).fill()
    NSColor(white: 1, alpha: 0.82 - CGFloat(i) * 0.18).setFill()
    NSBezierPath(
      roundedRect: NSRect(x: 384, y: y - 16, width: 340 * length / 0.62, height: 32), xRadius: 16, yRadius: 16
    ).fill()
  }

  // The curtain: a drape on each side, drawn back, and the valance across the top
  let red = NSGradient(
    starting:
      NSColor(srgbRed: 0.62, green: 0.10, blue: 0.14, alpha: 1),
    ending: NSColor(srgbRed: 0.34, green: 0.04, blue: 0.07, alpha: 1))
  for side in [CGFloat(1), -1] {
    let drape = NSBezierPath()
    let edge = side == 1 ? body.minX : body.maxX
    drape.move(to: NSPoint(x: edge, y: body.maxY))
    drape.line(to: NSPoint(x: edge + side * 200, y: body.maxY))
    drape.curve(
      to: NSPoint(x: edge + side * 70, y: body.minY + 40),
      controlPoint1: NSPoint(x: edge + side * 130, y: 560),
      controlPoint2: NSPoint(x: edge + side * 30, y: 330))
    drape.line(to: NSPoint(x: edge, y: body.minY))
    drape.close()
    red?.draw(in: drape, angle: side == 1 ? 0 : 180)
    // Folds
    NSColor(white: 0, alpha: 0.12).setStroke()
    for f in 1...2 {
      let fold = NSBezierPath()
      let x0 = edge + side * CGFloat(f) * 60
      fold.move(to: NSPoint(x: x0, y: body.maxY))
      fold.curve(
        to: NSPoint(x: edge + side * CGFloat(f) * 22, y: body.minY + 60),
        controlPoint1: NSPoint(x: x0 - side * 20, y: 600),
        controlPoint2: NSPoint(x: edge + side * CGFloat(f) * 15, y: 340))
      fold.lineWidth = 8
      fold.stroke()
    }
  }
  let valance = NSBezierPath()
  valance.move(to: NSPoint(x: body.minX, y: body.maxY))
  valance.line(to: NSPoint(x: body.maxX, y: body.maxY))
  valance.line(to: NSPoint(x: body.maxX, y: 800))
  let scallops = 5
  let w = body.width / CGFloat(scallops)
  for i in stride(from: scallops, to: 0, by: -1) {
    let x1 = body.minX + CGFloat(i - 1) * w
    valance.curve(
      to: NSPoint(x: x1, y: 800),
      controlPoint1: NSPoint(x: x1 + w * 0.75, y: 755),
      controlPoint2: NSPoint(x: x1 + w * 0.25, y: 755))
  }
  valance.close()
  red?.draw(in: valance, angle: -90)

  // A soft top light, as on glass
  NSGradient(starting: NSColor(white: 1, alpha: 0.10), ending: NSColor(white: 1, alpha: 0))?
    .draw(in: NSRect(x: body.minX, y: body.midY, width: body.width, height: body.height / 2), angle: -90)
  NSGraphicsContext.restoreGraphicsState()

  NSColor(white: 1, alpha: 0.12).setStroke()
  shape.lineWidth = 3
  shape.stroke()
  return true
}

guard
  let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
    isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
else { throw CocoaError(.fileWriteUnknown) }
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
image.draw(in: NSRect(x: 0, y: 0, width: 1024, height: 1024))
NSGraphicsContext.restoreGraphicsState()
guard let png = rep.representation(using: .png, properties: [:]) else { throw CocoaError(.fileWriteUnknown) }
try png.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
