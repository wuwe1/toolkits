import AVFoundation
import AppKit
import ScreenCaptureKit

@available(macOS 15, *)
private final class Recorder: NSObject, SCRecordingOutputDelegate, SCStreamDelegate {
  enum Event: Sendable {
    case started(Double)
    case stop
    case finished
    case failed(String)
  }

  let (events, signal) = AsyncStream.makeStream(of: Event.self)

  func recordingOutputDidStartRecording(_ output: SCRecordingOutput) {
    signal.yield(.started(Date().timeIntervalSince1970))
  }

  func recordingOutputDidFinishRecording(_ output: SCRecordingOutput) {
    signal.yield(.finished)
  }

  func recordingOutput(_ output: SCRecordingOutput, didFailWithError error: Error) {
    signal.yield(.failed(error.localizedDescription))
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    signal.yield(.failed(error.localizedDescription))
  }
}

@available(macOS 15, *)
@MainActor func recordWindow(_ id: UInt32, seconds: Double?, file: String) async -> Int32 {
  let url = URL(fileURLWithPath: file).standardizedFileURL
  let fm = FileManager.default
  guard !fm.fileExists(atPath: url.path) else { return fail("output exists") }
  guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else { return fail(screenRecording) }
  _ = NSApplication.shared
  do {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    guard let w = content.windows.first(where: { $0.windowID == id }), w.windowLayer == 0,
      w.frame.width > 80, w.frame.height > 80, let owner = w.owningApplication
    else { return fail("window unavailable") }
    let filter = SCContentFilter(desktopIndependentWindow: w)
    let cfg = SCStreamConfiguration()
    cfg.ignoreShadowsSingleWindow = true
    cfg.showsCursor = false
    cfg.showMouseClicks = false
    cfg.capturesAudio = false
    cfg.minimumFrameInterval = CMTime(value: 1, timescale: 30)
    let scale = min(CGFloat(filter.pointPixelScale), 4096 / w.frame.width, 2304 / w.frame.height)
    cfg.width = Int(w.frame.width * scale / 2) * 2
    cfg.height = Int(w.frame.height * scale / 2) * 2
    let delegate = Recorder()
    let stream = SCStream(filter: filter, configuration: cfg, delegate: delegate)
    let config = SCRecordingOutputConfiguration()
    let temp = url.deletingLastPathComponent().appendingPathComponent(".peek-" + UUID().uuidString + ".mov")
    defer { try? fm.removeItem(at: temp) }
    config.outputURL = temp
    config.outputFileType = .mov
    config.videoCodecType = .h264
    let recording = SCRecordingOutput(configuration: config, delegate: delegate)
    try stream.addRecordingOutput(recording)
    try await stream.startCapture()
    var stopping = false
    for await event in delegate.events {
      switch event {
      case .started(let time):
        struct Ready: Encodable {
          let started: Double
          let pid: pid_t
          let window: UInt32
        }
        FileHandle.standardOutput.write(encode(Ready(started: time, pid: owner.processID, window: id)) + Data([10]))
        if let seconds {
          DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { [signal = delegate.signal] in
            signal.yield(.stop)
          }
        } else {
          DispatchQueue.global().async { [signal = delegate.signal] in
            _ = readLine()
            signal.yield(.stop)
          }
        }
      case .stop:
        stopping = true
        try await stream.stopCapture()
      case .failed(let reason): return fail(reason)
      case .finished:
        guard stopping else { return fail("recording interrupted") }
        try fm.moveItem(at: temp, to: url)
        output(["file": url.path])
        return 0
      }
    }
    return fail("missing recording")
  } catch { return fail(error.localizedDescription) }
}
