import Foundation
import Combine

@MainActor
final class Store: ObservableObject {
  @Published private(set) var reading = Reading()
  @Published private(set) var session = UUID()
  @Published var draft = ""
  @Published var expanded = false
  private var sender: AsyncStream<Command>.Continuation?

  func connect() async {
    let id = session
    let (commands, continuation) = AsyncStream<Command>.makeStream()
    sender = continuation
    defer { continuation.finish() }
    do {
      try await Backend.run(commands: commands) { event in
        guard self.session == id else { return }
        self.reading.receive(event)
      }
    } catch {
      if session == id && !Task.isCancelled { reading.receive(.error(error.localizedDescription)) }
    }
  }

  func retry() {
    session = UUID()
    reading.restart()
  }

  func submit() {
    guard let sender, let command = reading.submit(draft, at: Date().timeIntervalSince1970) else { return }
    sender.yield(command)
    draft = ""
  }

  func stop() {
    if let command = reading.stop() { sender?.yield(command) }
  }
}
