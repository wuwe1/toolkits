import Foundation

struct Recording: Identifiable, Equatable, Sendable {
  enum Location: String, CaseIterable, Sendable {
    case draft
    case sent
  }

  let id: UUID
  let created: Date
  let location: Location
  let file: URL
}

struct Library: Sendable {
  let root: URL

  func file(for id: UUID, in location: Recording.Location) throws -> URL {
    let folder = root.appending(path: location.rawValue, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder.appending(path: id.uuidString).appendingPathExtension("m4a")
  }

  func recordings() throws -> [Recording] {
    let keys: Set<URLResourceKey> = [.creationDateKey, .fileSizeKey]
    return try Recording.Location.allCases.flatMap { location -> [Recording] in
      let folder = root.appending(path: location.rawValue)
      guard FileManager.default.fileExists(atPath: folder.path) else { return [] }
      return try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))
        .compactMap { file in
          guard file.pathExtension == "m4a", let id = UUID(uuidString: file.deletingPathExtension().lastPathComponent)
          else { return nil }
          let values = try file.resourceValues(forKeys: keys)
          guard let created = values.creationDate, let size = values.fileSize, size > 0 else { return nil }
          return Recording(id: id, created: created, location: location, file: file)
        }
    }.sorted { $0.created > $1.created }
  }

  func send(_ draft: Recording, upload: @Sendable (Recording) async throws -> UUID) async throws {
    guard draft.location == .draft, try await upload(draft) == draft.id else { throw DeliveryError.noReceipt }
    try FileManager.default.moveItem(at: draft.file, to: file(for: draft.id, in: .sent))
  }
}
