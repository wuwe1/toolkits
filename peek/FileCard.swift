// A file as a card: Quick Look's picture of it (images, PDFs, text, videos, whatever Finder
// shows), drawn again when the file changes. Editors that save by writing a new file and
// renaming it over the old one replace what is watched, so the watch opens the path again.
//
// A picture, not a live QLPreviewView: that view renders HTML previews (Markdown's, from a
// third-party extension) with WebKit inside this process, and here WebKit's content process
// crashes as it starts ("Couldn't connect to launchservicesd"), so the view loaded the page
// again four times a second and the card flashed black. Thumbnails are drawn in another process.
import AppKit
import QuickLookThumbnailing

@MainActor final class FilePreview {
  let url: URL
  let picture: CALayer
  private var source: DispatchSourceFileSystemObject?
  private var settling: Task<Void, Never>?
  private var tier: Tier = .live
  private var pixels = (width: 960, height: 960)
  private var drawn = (width: 0, height: 0)  // the size the shown picture was drawn for
  private var stale = false  // changed while it could not be seen
  private var asked = 0  // draws overlap (a save while the card grows): only the last one shows
  // drawn again: the file's shape may have changed with it
  var reshaped: ((CGSize) -> Void)?

  private init(url: URL, picture: CALayer) {
    self.url = url
    self.picture = picture
  }

  // Ready once its first picture is: the card takes that picture's shape
  static func load(_ url: URL, into picture: CALayer) async throws -> (FilePreview, CGSize) {
    let preview = FilePreview(url: url, picture: picture)
    guard let shape = try await preview.draw() else { throw CancellationError() }
    preview.watch()
    return (preview, shape)
  }

  private func draw() async throws -> CGSize? {
    asked += 1
    let ask = asked, size = pixels
    let request = QLThumbnailGenerator.Request(
      fileAt: url, size: CGSize(width: size.width, height: size.height), scale: 1, representationTypes: .thumbnail)
    let image = try await QLThumbnailGenerator.shared.generateBestRepresentation(for: request).cgImage
    guard ask == asked else { return nil }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    picture.contents = image
    CATransaction.commit()
    drawn = size
    stale = false
    return CGSize(width: image.width, height: image.height)
  }

  private func redraw() {
    Task { @MainActor [weak self] in
      guard let self, let shape = try? await draw() else { return }
      reshaped?(shape)
    }
  }

  private func watch() {
    source?.cancel()
    source = nil
    let fd = open(url.path, O_EVTONLY)
    guard fd >= 0 else {
      // between an editor's delete and its rename: look again shortly
      settling = Task { @MainActor [weak self] in
        try? await Task.sleep(for: .milliseconds(250))
        guard let self, !Task.isCancelled else { return }
        watch()
        changed()
      }
      return
    }
    let s = DispatchSource.makeFileSystemObjectSource(
      fileDescriptor: fd, eventMask: [.write, .extend, .delete, .rename, .attrib], queue: .main)
    s.setEventHandler { [weak self] in
      MainActor.assumeIsolated {
        guard let self, let s = self.source else { return }
        if !s.data.isDisjoint(with: [.delete, .rename]) { self.watch() }
        self.changed()
      }
    }
    s.setCancelHandler { close(fd) }
    s.resume()
    source = s
  }

  // A save comes as a burst of events: draw it once they stop
  private func changed() {
    settling?.cancel()
    settling = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(150))
      guard let self, !Task.isCancelled else { return }
      if tier == .still { stale = true } else { redraw() }
    }
  }

  // Drawn again when it is seen larger than it was drawn, or changed while unseen
  func tune(_ tier: Tier, pixels: (width: Int, height: Int)) {
    self.tier = tier
    let larger = pixels.width > drawn.width || pixels.height > drawn.height
    if larger { self.pixels = (max(pixels.width, drawn.width), max(pixels.height, drawn.height)) }
    if tier != .still && (stale || larger) { redraw() }
  }

  func stop() {
    settling?.cancel()
    source?.cancel()
    source = nil
  }
}
