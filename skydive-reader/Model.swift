import Foundation

struct Passage: Identifiable, Equatable, Sendable {
  let id: Int
  let text: String
  var timing = ""
}

enum Command: Encodable, Equatable, Sendable {
  case say(Passage, at: TimeInterval)
  case stop

  private enum Key: CodingKey { case op, id, text, at }

  func encode(to encoder: Encoder) throws {
    var fields = encoder.container(keyedBy: Key.self)
    switch self {
    case .say(let item, let at):
      try fields.encode("say", forKey: .op)
      try fields.encode(item.id, forKey: .id)
      try fields.encode(item.text, forKey: .text)
      try fields.encode(at, forKey: .at)
    case .stop:
      try fields.encode("stop", forKey: .op)
    }
  }

  func line() throws -> Data {
    var data = try JSONEncoder().encode(self)
    data.append(10)
    return data
  }
}

struct Latency: Decodable, Equatable, Sendable {
  let firstMS: Int
  let outputMS: Int

  enum CodingKeys: String, CodingKey {
    case firstMS = "first_ms"
    case outputMS = "output_ms"
  }

  var summary: String { "首块 \(firstMS) ms · 预计首播 \(outputMS) ms" }
}

enum SpeechEvent: Decodable, Sendable {
  case ready(startup: Int, warmup: Int)
  case playing(Int, Latency)
  case done(Int, Latency, compute: Int, gaps: Int)
  case stopped
  case error(String)
  case exit

  private enum Kind: String, Decodable { case ready, playing, done, stopped, error, exit }
  private enum Key: String, CodingKey {
    case event, id, gaps, message
    case startup = "startup_ms"
    case warmup = "warmup_ms"
    case compute = "compute_ms"
  }

  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Key.self)
    func number(_ key: Key) throws -> Int { try fields.decode(Int.self, forKey: key) }
    switch try fields.decode(Kind.self, forKey: .event) {
    case .ready: self = try .ready(startup: number(.startup), warmup: number(.warmup))
    case .playing: self = try .playing(number(.id), Latency(from: decoder))
    case .done:
      self = try .done(number(.id), Latency(from: decoder), compute: number(.compute), gaps: number(.gaps))
    case .stopped: self = .stopped
    case .error: self = try .error(fields.decode(String.self, forKey: .message))
    case .exit: self = .exit
    }
  }
}

struct Reading: Sendable {
  enum Phase: Equatable, Sendable {
    case loading, ready, playing, stopping, failed(String)
  }

  private(set) var phase = Phase.loading
  private(set) var queue: [Passage] = []
  private(set) var history: [Passage] = []
  private(set) var timing = ""
  private var nextID = 1

  var accepting: Bool { phase == .ready || phase == .playing }
  var canStop: Bool { accepting && !queue.isEmpty }

  mutating func submit(_ input: String, at: TimeInterval) -> Command? {
    let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    guard accepting, !text.isEmpty else { return nil }
    let item = Passage(id: nextID, text: text)
    nextID += 1
    queue.append(item)
    return .say(item, at: at)
  }

  mutating func stop() -> Command? {
    guard canStop else { return nil }
    phase = .stopping
    return .stop
  }

  mutating func restart() {
    queue.removeAll()
    phase = .loading
    timing = ""
  }

  mutating func receive(_ event: SpeechEvent) {
    if case .failed = phase { return }
    switch event {
    case .ready(let startup, let warmup):
      guard phase == .loading else { return }
      phase = .ready
      timing = "启动 \(startup) ms · 预热 \(warmup) ms"
    case .playing(let id, let latency):
      guard phase == .ready, queue.first?.id == id else { return }
      phase = .playing
      timing = latency.summary
    case .done(let id, let latency, let compute, let gaps):
      // Completed frames can be acknowledged before the worker processes Stop.
      guard var item = queue.first, item.id == id else { return }
      timing = "\(latency.summary) · 生成 \(compute) ms"
      if gaps > 0 { timing += " · 间隙 \(gaps)" }
      item.timing = timing
      queue.removeFirst()
      history.insert(item, at: 0)
      if phase != .stopping { phase = .ready }
    case .stopped:
      guard phase == .stopping else { return }
      queue.removeAll()
      phase = .ready
      timing = "已停止 · 已清空待播内容"
    case .error(let message): phase = .failed(message)
    case .exit: phase = .failed("语音进程已退出")
    }
  }
}
