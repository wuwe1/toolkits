import Foundation

func event(_ line: String) throws -> SpeechEvent {
  try JSONDecoder().decode(SpeechEvent.self, from: Data(line.utf8))
}

var reading = Reading()
precondition(reading.submit("还未就绪", at: 1) == nil)
let ready = try event(#"{"event":"ready","startup_ms":654,"warmup_ms":123}"#)
reading.receive(ready)
precondition(reading.submit(" \n ", at: 2) == nil)
let first = reading.submit(" 你好。\n第二行。 ", at: 3)
let wire = try first?.line() ?? Data()
precondition(wire.last == 10 && wire.filter { $0 == 10 }.count == 1)
struct Request: Decodable {
  let id: Int
  let op: String
  let text: String
  let at: Double
}
let request = try JSONDecoder().decode(Request.self, from: wire)
precondition(request.id == 1 && request.op == "say" && request.text == "你好。\n第二行。" && request.at == 3)
_ = reading.submit("接着读。", at: 4)
reading.receive(try event(#"{"event":"playing","id":1,"first_ms":90,"output_ms":115}"#))
precondition(reading.history.isEmpty && reading.phase == .playing)
let one = try event(#"{"event":"done","id":1,"first_ms":90,"output_ms":115,"compute_ms":502,"gaps":0}"#)
let two = try event(#"{"event":"done","id":2,"first_ms":88,"output_ms":900,"compute_ms":510,"gaps":0}"#)
reading.receive(two)
precondition(reading.history.isEmpty)
reading.receive(one)
reading.receive(one)
reading.receive(two)
precondition(reading.history.map(\.id) == [2, 1] && reading.queue.isEmpty)
_ = reading.submit("打断。", at: 5)
_ = reading.submit("不要播放。", at: 6)
let stop = reading.stop()
let stopLine = try stop?.line()
precondition(stopLine == Data("{\"op\":\"stop\"}\n".utf8))
precondition(reading.submit("等待确认。", at: 7) == nil)
reading.receive(try event(#"{"event":"stopped"}"#))
_ = reading.submit("恢复。", at: 8)
reading.receive(try event(#"{"event":"done","id":3,"first_ms":1,"output_ms":2,"compute_ms":3,"gaps":0}"#))
precondition(reading.queue.map(\.id) == [5] && reading.history.count == 2)
reading.receive(try event(#"{"event":"error","message":"audio disconnected"}"#))
reading.receive(.exit)
precondition(reading.phase == .failed("audio disconnected"))
reading.restart()
reading.receive(ready)
precondition(reading.accepting && reading.queue.isEmpty && reading.history.count == 2)
for bad in ["{}", #"{"event":"done"}"#, #"{"event":"unknown"}"#] {
  precondition((try? event(bad)) == nil)
}
print("skydive-reader: wire format, order, interruption and recovery passed")
