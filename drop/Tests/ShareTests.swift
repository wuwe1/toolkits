import AVFoundation
import Testing
import UniformTypeIdentifiers

@MainActor
struct ShareTests {
  private func sample(_ bytes: Data) throws -> AudioImport {
    let provider = NSItemProvider()
    provider.registerDataRepresentation(for: .mpeg4Audio, visibility: .all) { completion in
      completion(bytes, nil)
      return nil
    }
    return try #require(AudioImport(provider))
  }

  @Test func ignoresText() {
    #expect(AudioImport(NSItemProvider(object: "text" as NSString)) == nil)
  }

  @Test func noAudioDoesNotUpload() async {
    let transfer = Transfer(items: [])
    await transfer.send { _, id in
      Issue.record("Unexpected upload")
      return id
    }
    guard case .failed = transfer.phase else { Issue.record("Expected an error"); return }
    #expect(transfer.sent == 0)
  }

  @Test func retriesOnlyTheUnconfirmedRecording() async throws {
    let first = try sample(Data([1]))
    let second = try sample(Data([2]))
    let transfer = Transfer(items: [first, second])
    var ids: [UUID] = []
    var pendingFile: URL?
    await transfer.send { file, id in
      ids.append(id)
      if id == first.id {
        #expect(try Data(contentsOf: file) == Data([1]))
        return id
      }
      pendingFile = file
      throw URLError(.notConnectedToInternet)
    }
    guard case .failed = transfer.phase else { Issue.record("Expected offline error"); return }
    #expect(transfer.sent == 1)
    let saved = try #require(pendingFile)
    #expect(try Data(contentsOf: saved) == Data([2]))
    await transfer.send { file, id in
      ids.append(id)
      #expect(file == saved)
      return UUID()
    }
    #expect(transfer.sent == 1)
    await transfer.send { file, id in
      ids.append(id)
      #expect(file == saved)
      return id
    }
    #expect(transfer.phase == .complete)
    #expect(transfer.sent == 2)
    #expect(ids == [first.id, second.id, second.id, second.id])
    #expect(!FileManager.default.fileExists(atPath: saved.path))
  }

  @Test func cancellationPreservesOriginal() async throws {
    let original = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".m4a")
    defer { try? FileManager.default.removeItem(at: original) }
    try Data([1, 2, 3]).write(to: original)
    let provider = try #require(NSItemProvider(contentsOf: original))
    let transfer = Transfer(items: [try #require(AudioImport(provider))])
    var temporary: URL?
    let task = Task {
      await transfer.send { file, _ in
        temporary = file
        withUnsafeCurrentTask { $0?.cancel() }
        throw CancellationError()
      }
    }
    await task.value
    let copy = try #require(temporary)
    #expect(!FileManager.default.fileExists(atPath: copy.path))
    #expect(try Data(contentsOf: original) == Data([1, 2, 3]))
    #expect(transfer.sent == 0)
  }

  @Test func convertsWaveToM4A() async throws {
    let wave = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".wav")
    defer { try? FileManager.default.removeItem(at: wave) }
    do {
      let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1))
      let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 8000))
      buffer.frameLength = buffer.frameCapacity
      let file = try AVAudioFile(forWriting: wave, settings: format.settings)
      try file.write(from: buffer)
    }
    let provider = try #require(NSItemProvider(contentsOf: wave))
    let transfer = Transfer(items: [try #require(AudioImport(provider))])
    await transfer.send { file, id in
      #expect(file.pathExtension == "m4a")
      let audio = try AVAudioFile(forReading: file)
      #expect(audio.length > 0)
      return id
    }
    #expect(transfer.phase == .complete)
  }
}
