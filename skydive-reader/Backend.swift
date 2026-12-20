import Foundation

enum Backend {
  static func process(arguments: [String]) throws -> Process {
    let home = FileManager.default.homeDirectoryForCurrentUser
    let python = home.appending(path: ".cache/uv/environments-v2/mlx-tts-4cf5c39ac12bf632/bin/python")
    guard let script = Bundle.main.url(forResource: "reader", withExtension: "py") else {
      throw CocoaError(.fileNoSuchFile)
    }
    let process = Process()
    process.executableURL = python
    process.arguments = ["-B", "-u", script.path] + arguments
    return process
  }

  static func run(
    commands: AsyncStream<Command>, receive: @escaping @MainActor @Sendable (SpeechEvent) -> Void
  ) async throws {
    let process = try process(arguments: ["--gui"])
    let input = Pipe()
    let output = Pipe()
    process.standardInput = input
    process.standardOutput = output
    try process.run()
    let writer = Task {
      do {
        for await command in commands {
          try input.fileHandleForWriting.write(contentsOf: command.line())
        }
      } catch {
        await receive(.error(error.localizedDescription))
        if process.isRunning { process.terminate() }
      }
    }
    defer {
      writer.cancel()
      if process.isRunning { process.terminate() }
    }
    try await withTaskCancellationHandler {
      for try await line in output.fileHandleForReading.bytes.lines {
        try Task.checkCancellation()
        let event = try JSONDecoder().decode(SpeechEvent.self, from: Data(line.utf8))
        await receive(event)
      }
      await receive(.exit)
    } onCancel: {
      if process.isRunning { process.terminate() }
    }
  }
}
