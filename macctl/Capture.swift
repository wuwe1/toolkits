import AppKit
import ScreenCaptureKit
import UniformTypeIdentifiers
import os

private struct Shot: Sendable {
  let width: Int
  let height: Int
  let scale: Double
}

private func shoot(_ id: CGWindowID, to url: URL) async throws -> Shot {
  let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
  guard let window = content.windows.first(where: { $0.windowID == id }) else {
    throw Failure("window_unavailable")
  }
  let filter = SCContentFilter(desktopIndependentWindow: window)
  let scale = CGFloat(filter.pointPixelScale)
  let config = SCStreamConfiguration()
  config.width = Int((filter.contentRect.width * scale).rounded())
  config.height = Int((filter.contentRect.height * scale).rounded())
  config.showsCursor = false
  config.ignoreShadowsSingleWindow = true
  let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
  guard let file = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
  else { throw Failure("write_failed") }
  CGImageDestinationAddImage(file, image, nil)
  try require(CGImageDestinationFinalize(file), "write_failed")
  return Shot(width: image.width, height: image.height, scale: Double(scale))
}

// The CG window ID of an AX window: public AX has none, so require one window of the process with
// the same frame and title, on screen unless asked otherwise.
@MainActor func windowID(_ window: AXUIElement, pid: pid_t, onScreen: Bool = true) throws -> CGWindowID {
  let frame = try bounds(window)
  let title = attr(window, kAXTitleAttribute) as? String
  let rows =
    CGWindowListCopyWindowInfo(
      [onScreen ? .optionOnScreenOnly : .optionAll, .excludeDesktopElements], kCGNullWindowID) as? [Object]
  let ids = (rows ?? []).compactMap { row -> CGWindowID? in
    guard row[kCGWindowOwnerPID as String] as? pid_t == pid, row[kCGWindowLayer as String] as? Int == 0,
      let rect = row[kCGWindowBounds as String] as? NSDictionary, CGRect(dictionaryRepresentation: rect) == frame,
      title == nil || row[kCGWindowName as String] as? String == title
    else { return nil }
    return row[kCGWindowNumber as String] as? CGWindowID
  }
  guard ids.count == 1, let id = ids.first else { throw Failure("window_not_unique") }
  return id
}

// Writes the window, covered or not, as a PNG at its display's pixel scale. ScreenCaptureKit is
// async; this CLI is not, so wait on the main run loop, which ScreenCaptureKit may call back on.
@MainActor func capture(_ id: CGWindowID, _ req: Object) throws -> Object {
  guard let path = req["path"] as? String, path.hasPrefix("/"), path.lowercased().hasSuffix(".png")
  else { throw Failure("bad_path") }
  let url = URL(fileURLWithPath: path)
  var directory: ObjCBool = false
  try require(
    FileManager.default.fileExists(atPath: url.deletingLastPathComponent().path, isDirectory: &directory)
      && directory.boolValue, "bad_path")
  try require(CGPreflightScreenCaptureAccess(), "screen_recording_required")
  let outcome = OSAllocatedUnfairLock<Result<Shot, Error>?>(initialState: nil)
  Task.detached {
    let result: Result<Shot, Error>
    do { result = .success(try await shoot(id, to: url)) } catch { result = .failure(error) }
    outcome.withLock { $0 = result }
  }
  let deadline = Date(timeIntervalSinceNow: 10)
  while outcome.withLock({ $0 }) == nil && Date() < deadline {
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01))
  }
  guard let result = outcome.withLock({ $0 }) else { throw Failure("capture_timeout") }
  let shot: Shot
  do { shot = try result.get() } catch let failure as Failure { throw failure } catch {
    throw Failure("capture_failed")
  }
  return ["path": path, "window": id, "width": shot.width, "height": shot.height, "scale": shot.scale]
}

// The window's frame and whether it is on screen, as the window server has it now; nil once gone.
// Asked for by its ID alone, the window server leaves out a window off screen.
func windowState(_ id: CGWindowID) -> (frame: CGRect, onScreen: Bool)? {
  let rows = CGWindowListCopyWindowInfo(.optionAll, kCGNullWindowID) as? [Object] ?? []
  guard let row = rows.first(where: { $0[kCGWindowNumber as String] as? CGWindowID == id }),
    let rect = row[kCGWindowBounds as String] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: rect)
  else { return nil }
  return (frame, row[kCGWindowIsOnscreen as String] as? Bool ?? false)
}

// Pixels per point on the display under the middle of the rectangle, as a capture of a window there.
func displayScale(_ rect: CGRect) throws -> CGFloat {
  var display: CGDirectDisplayID = 0
  var count: UInt32 = 0
  guard CGGetDisplaysWithPoint(CGPoint(x: rect.midX, y: rect.midY), 1, &display, &count) == .success, count == 1,
    let mode = CGDisplayCopyDisplayMode(display), mode.width > 0
  else { throw Failure("no_display") }
  return CGFloat(mode.pixelWidth) / CGFloat(mode.width)
}
