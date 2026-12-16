import AVFoundation
import Observation

@MainActor @Observable
final class Recorder: NSObject, AVAudioRecorderDelegate {
  enum Activity {
    case idle
    case requestingAccess
    case recording(AVAudioRecorder, Date)
    case sending(Recording.ID)
  }

  private let library: Library
  private(set) var activity = Activity.idle
  private(set) var recordings: [Recording] = []
  var problem: String?

  init(library: Library) {
    self.library = library
    super.init()
    reload()
  }

  var busy: Bool {
    if case .idle = activity { return false }
    return true
  }

  private func reload() {
    do { recordings = try library.recordings() } catch { problem = error.localizedDescription }
  }

  func start() async {
    guard !busy else { return }
    activity = .requestingAccess
    guard await AVAudioApplication.requestRecordPermission() else {
      activity = .idle
      problem = "请在「设置」里允许 Drop 使用麦克风。"
      return
    }
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(.record, mode: .default)
      try session.setActive(true)
      let url = try library.file(for: UUID(), in: .draft)
      let recorder = try AVAudioRecorder(
        url: url,
        settings: [
          AVFormatIDKey: kAudioFormatMPEG4AAC,
          AVSampleRateKey: 44_100,
          AVNumberOfChannelsKey: 1,
          AVEncoderBitRateKey: 64_000,
        ])
      recorder.delegate = self
      guard recorder.record() else { throw CocoaError(.fileWriteUnknown) }
      activity = .recording(recorder, .now)
    } catch {
      activity = .idle
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      problem = error.localizedDescription
    }
  }

  func stop() {
    guard case .recording(let recorder, _) = activity else { return }
    recorder.delegate = nil
    recorder.stop()
    activity = .idle
    let session = AVAudioSession.sharedInstance()
    try? session.setActive(false, options: .notifyOthersOnDeactivation)
    try? session.setCategory(.playback)
    reload()
  }

  nonisolated func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
    let id = ObjectIdentifier(recorder)
    Task { @MainActor in
      guard case .recording(let current, _) = activity, ObjectIdentifier(current) == id else { return }
      stop()
      if !flag { problem = "录音意外中断，请检查草稿。" }
    }
  }

  func send(_ draft: Recording, to receiver: Receiver) async {
    guard !busy else { return }
    activity = .sending(draft.id)
    defer { activity = .idle }
    do {
      try await library.send(draft) { try await receiver.upload(file: $0.file, id: $0.id) }
      reload()
    } catch { problem = error.localizedDescription }
  }

  func remove(_ recording: Recording) {
    guard !busy else { return }
    do {
      try FileManager.default.removeItem(at: recording.file)
      reload()
    } catch { problem = error.localizedDescription }
  }
}
