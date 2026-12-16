import Foundation
import Observation

@MainActor @Observable
final class Transfer {
  enum Phase: Equatable {
    case idle
    case preparing
    case sending
    case failed(String)
    case complete
  }

  private(set) var phase = Phase.idle
  private(set) var sent = 0
  private let items: [AudioImport]
  private let directory: URL
  private var prepared: URL?
  var count: Int { items.count }

  init(items: [AudioImport], temporaryDirectory: URL = FileManager.default.temporaryDirectory) {
    self.items = items
    directory = temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
  }

  func send(upload: (URL, UUID) async throws -> UUID) async {
    switch phase {
    case .idle, .failed: break
    case .preparing, .sending, .complete: return
    }
    do {
      guard !items.isEmpty else { throw AudioImportError.missing }
      while sent < items.count {
        try Task.checkCancellation()
        let item = items[sent]
        let file: URL
        if let prepared {
          file = prepared
        } else {
          phase = .preparing
          try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
          file = try await item.prepare(in: directory)
          prepared = file
        }
        try Task.checkCancellation()
        phase = .sending
        let receipt = try await upload(file, item.id)
        guard receipt == item.id else { throw URLError(.badServerResponse) }
        sent += 1
        discardCopy()
      }
      phase = .complete
    } catch {
      if prepared == nil || Task.isCancelled { discardCopy() }
      phase = .failed(error.localizedDescription)
    }
  }

  func discardCopy() {
    prepared = nil
    try? FileManager.default.removeItem(at: directory)
  }
}
