import Foundation
import Testing
@testable import Drop

@Test(arguments: [
  "http://mac.example.ts.net", "https://evil.ts.net.example.org", "https://u@mac.example.ts.net",
  "https://mac.example.ts.net/extra", "https://mac.example.ts.net?key=1", "",
])
func rejectsInvalidAddress(_ input: String) {
  #expect(Receiver(input) == nil)
}

@Test func acceptsServeAddress() {
  #expect(Receiver(" https://host.example.ts.net/\n")?.base.host() == "host.example.ts.net")
}

@Test(arguments: [200, 201])
func acceptsOriginalOrDuplicateReceipt(_ status: Int) throws {
  let id = UUID()
  let data = try JSONEncoder().encode(["id": id.uuidString.lowercased()])
  #expect(try Receiver.receipt(data, status: status) == id)
}

@Test(arguments: [200, 403, 413, 415, 500])
func refusesBadReceipt(_ status: Int) {
  #expect(throws: DeliveryError.self) { try Receiver.receipt(Data(), status: status) }
}

@Test func keepsDraftUntilMatchingReceipt() async throws {
  let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  let library = Library(root: root)
  let data = Data("audio".utf8)
  try data.write(to: library.file(for: UUID(), in: .draft))
  let draft = try #require(library.recordings().first)
  await #expect(throws: DeliveryError.self) { try await library.send(draft) { _ in UUID() } }
  await #expect(throws: URLError.self) { try await library.send(draft) { _ in throw URLError(.timedOut) } }
  #expect(try Library(root: root).recordings() == [draft])
  try await library.send(draft) { $0.id }
  let sent = try #require(library.recordings().first)
  #expect(sent.id == draft.id)
  #expect(sent.location == .sent)
  #expect(try Data(contentsOf: sent.file) == data)
  await #expect(throws: DeliveryError.self) {
    try await library.send(sent) { _ in
      Issue.record("Sent twice"); return UUID()
    }
  }
}
