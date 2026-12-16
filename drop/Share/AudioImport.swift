import AVFoundation
import UniformTypeIdentifiers

enum AudioImportError: LocalizedError {
  case missing
  case unreadable

  var errorDescription: String? {
    switch self {
    case .missing: "没有找到可发送的录音。请选择音频文件。"
    case .unreadable: "无法读取录音，请在来源 App 中确认可以播放。"
    }
  }
}

struct AudioImport: Identifiable {
  let id = UUID()
  private let provider: NSItemProvider
  private let type: UTType

  init?(_ provider: NSItemProvider) {
    let types = provider.registeredContentTypes.filter { $0.conforms(to: .audio) }
    guard let type = types.first(where: { $0.conforms(to: .mpeg4Audio) }) ?? types.first else { return nil }
    self.provider = provider
    self.type = type
  }

  @MainActor
  func prepare(in directory: URL) async throws -> URL {
    let original = directory.appending(path: "original")
    let source: URL = try await withCheckedThrowingContinuation { continuation in
      provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
        guard let url else {
          continuation.resume(throwing: error ?? AudioImportError.unreadable)
          return
        }
        // The provider removes its file when this callback returns.
        do {
          let copy = original.appendingPathExtension(url.pathExtension)
          try FileManager.default.copyItem(at: url, to: copy)
          continuation.resume(returning: copy)
        } catch { continuation.resume(throwing: error) }
      }
    }
    try Task.checkCancellation()
    if type.conforms(to: .mpeg4Audio) || source.pathExtension.lowercased() == "m4a" { return source }
    return try await Self.convert(source, to: directory.appending(path: "recording.m4a"))
  }

  private static func convert(_ source: URL, to output: URL) async throws -> URL {
    let asset = AVURLAsset(url: source)
    guard let export = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetAppleM4A) else {
      throw AudioImportError.unreadable
    }
    if #available(iOS 18, *) {
      try await export.export(to: output, as: .m4a)
    } else {
      export.outputURL = output
      export.outputFileType = .m4a
      await export.export()
      guard export.status == .completed else { throw export.error ?? AudioImportError.unreadable }
    }
    return output
  }
}
