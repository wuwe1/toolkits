import CoreGraphics
import Foundation
import ImageIO

// Pixel bounds on the original sheet, measured from its top left.
let tiles = [
  ("skydive-reader", CGRect(x: 54, y: 50, width: 555, height: 563)),
  ("ghostty-theme-picker", CGRect(x: 637, y: 50, width: 559, height: 563)),
  ("peek", CGRect(x: 54, y: 637, width: 555, height: 562)),
  ("quicklook", CGRect(x: 638, y: 637, width: 558, height: 562)),
]

let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()

func canvas(_ width: Int, _ height: Int) throws -> CGContext {
  guard
    let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  else { throw CocoaError(.fileWriteUnknown) }
  context.interpolationQuality = .high
  return context
}

func png(_ canvas: CGContext) throws -> Data {
  let data = NSMutableData()
  guard let image = canvas.makeImage(),
    let output = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil)
  else { throw CocoaError(.fileWriteUnknown) }
  CGImageDestinationAddImage(output, image, nil)
  guard CGImageDestinationFinalize(output) else { throw CocoaError(.fileWriteUnknown) }
  return data as Data
}

// Follow the continuous corners of the artwork so no part of the presentation backdrop
// shows through on a dark Dock. The icon body spans 824 pixels on the 1024-pixel grid.
func master(_ artwork: CGImage) throws -> CGImage {
  let context = try canvas(1024, 1024)
  context.translateBy(x: 512, y: 512)
  context.scaleBy(x: 824.0 / 560, y: 824.0 / 560)
  let body = CGMutablePath()
  body.move(to: CGPoint(x: -100, y: -280))
  for corner in 0..<4 {
    let turn = CGAffineTransform(rotationAngle: CGFloat(corner) * .pi / 2)
    body.addLine(to: CGPoint(x: 100, y: -280), transform: turn)
    body.addCurve(
      to: CGPoint(x: 236, y: -236), control1: CGPoint(x: 164, y: -280),
      control2: CGPoint(x: 196, y: -277), transform: turn)
    body.addCurve(
      to: CGPoint(x: 280, y: -100), control1: CGPoint(x: 277, y: -196),
      control2: CGPoint(x: 280, y: -164), transform: turn)
  }
  body.closeSubpath()
  context.saveGState()
  context.setShadow(offset: CGSize(width: 0, height: -8), blur: 19, color: CGColor(gray: 0, alpha: 0.28))
  context.addPath(body)
  context.fillPath()
  context.restoreGState()
  context.addPath(body)
  context.clip()
  context.draw(artwork, in: CGRect(x: -280, y: -280, width: 560, height: 560))
  guard let image = context.makeImage() else { throw CocoaError(.fileWriteUnknown) }
  return image
}

// ICNS lengths include the four-character type and big-endian length itself.
func entry(_ type: String, _ payload: Data) -> Data {
  var size = UInt32(8 + payload.count).bigEndian
  return Data(type.utf8) + withUnsafeBytes(of: &size) { Data($0) } + payload
}

func pack(_ image: CGImage) throws -> Data {
  let sizes = [
    (16, "icp4", "ic11"), (32, "icp5", "ic12"), (128, "ic07", "ic13"), (256, "ic08", "ic14"), (512, "ic09", "ic10"),
  ]
  var icons = Data()
  for (points, standard, retina) in sizes {
    for (pixels, type) in [(points, standard), (2 * points, retina)] {
      let output = try canvas(pixels, pixels)
      output.draw(image, in: CGRect(x: 0, y: 0, width: pixels, height: pixels))
      icons += entry(type, try png(output))
    }
  }
  return entry("icns", icons)
}

// Render the preview from decoded ICNS entries, checking both densities before writing.
func verify(_ file: Data, column: Int, preview: CGContext) throws {
  guard let source = CGImageSourceCreateWithData(file as CFData, nil) else { throw CocoaError(.fileReadCorruptFile) }
  var sizes: [Int] = []
  for index in 0..<CGImageSourceGetCount(source) {
    guard let image = CGImageSourceCreateImageAtIndex(source, index, nil), image.width == image.height else {
      throw CocoaError(.fileReadCorruptFile)
    }
    let size = image.width
    if !sizes.contains(size) {
      let rect: CGRect?
      switch size {
      case 256: rect = CGRect(x: 0, y: 62, width: 256, height: 256)
      case 32: rect = CGRect(x: 92, y: 20, width: 32, height: 32)
      case 16: rect = CGRect(x: 146, y: 28, width: 16, height: 16)
      default: rect = nil
      }
      if let rect { preview.draw(image, in: rect.offsetBy(dx: CGFloat(column * 256), dy: 0)) }
    }
    sizes.append(size)
  }
  guard sizes.sorted() == [16, 32, 32, 64, 128, 256, 256, 512, 512, 1024] else {
    throw CocoaError(.fileReadCorruptFile)
  }
}

let sheetURL = URL(filePath: "Icons/Artwork.png")
guard let source = CGImageSourceCreateWithURL(sheetURL as CFURL, nil),
  let sheet = CGImageSourceCreateImageAtIndex(source, 0, nil), sheet.width == 1254, sheet.height == 1254
else { throw CocoaError(.fileReadCorruptFile) }
let preview = try canvas(1024, 320)
preview.setFillColor(CGColor(gray: 0.94, alpha: 1))
preview.fill(CGRect(x: 0, y: 0, width: 1024, height: 320))
for (column, (name, bounds)) in tiles.enumerated() {
  guard let tile = sheet.cropping(to: bounds) else { throw CocoaError(.fileReadCorruptFile) }
  let data = try pack(master(tile))
  try verify(data, column: column, preview: preview)
  let folder = URL(filePath: name).appending(path: "Icon")
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  try data.write(to: folder.appending(path: "AppIcon.icns"), options: .atomic)
}
try png(preview).write(to: URL(filePath: "Icons/preview.png"), options: .atomic)
