// Another machine's screen as a card: its own encoder's H.264 over ssh, decoded here in hardware.
// ssh and not a port of its own: the machine already lets this one in, and opens nothing more.
import AppKit
@preconcurrency import CoreMedia
import VideoToolbox

// Runs there, in PowerShell. A program started over ssh has no desktop to capture, so the task
// scheduler starts ffmpeg in the session of whoever is logged in, and it calls back on loopback.
// Nothing stays behind: the task goes at once, ffmpeg with this ssh connection. Whether that still
// stands is asked of sshd's process, because .NET takes a write to a broken pipe for a success.
private let onWindows = #"""
  $ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
  $bin="$env:LOCALAPPDATA\peek\bin\ffmpeg.exe"
  if(-not (Test-Path $bin)){ [Console]::Error.WriteLine("peek needs ffmpeg 8.1 or later there, at $bin"); exit 2 }
  $up=$PID; do { $up=(Get-CimInstance Win32_Process -Filter "ProcessId=$up").ParentProcessId; $ssh=Get-Process -Id $up } until($ssh.Name -like 'sshd*')
  $l=New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback),0; $l.Start(1)
  $port=$l.LocalEndpoint.Port; $name="peek-screen-$port"
  $g=Get-CimInstance Win32_VideoController | ? CurrentHorizontalResolution | Select-Object -First 1
  $h=if($g){ 2*[math]::Round(960*$g.CurrentVerticalResolution/$g.CurrentHorizontalResolution) }else{ 1080 }
  $a="--headless `"$bin`" -loglevel error -nostats -nostdin -filter_complex gfxcapture=monitor_idx=0:max_framerate=60:width=1920:height=${h}:resize_mode=scale_aspect:scale_mode=bicubic -c:v h264_nvenc -preset p4 -tune ull -zerolatency 1 -delay 0 -bf 0 -g 100000 -rc vbr -cq 26 -maxrate 10M -bufsize 1M -f flv -flvflags no_duration_filesize -flush_packets 1 tcp://127.0.0.1:$port"
  $act=New-ScheduledTaskAction -Execute conhost.exe -Argument $a
  $who=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive
  $set=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Priority 4 -ExecutionTimeLimit 0
  Register-ScheduledTask -TaskName $name -Action $act -Principal $who -Settings $set | Out-Null
  $w=$l.BeginAcceptTcpClient($null,$null)
  try { Start-ScheduledTask -TaskName $name; $ok=$w.AsyncWaitHandle.WaitOne(8000) } finally { Unregister-ScheduledTask -TaskName $name -Confirm:$false }
  if(-not $ok){ [Console]::Error.WriteLine('its screen cannot be captured; somebody has to be logged in there'); exit 3 }
  $c=$l.EndAcceptTcpClient($w); $l.Stop()
  $id=(Get-NetTCPConnection -State Established -LocalPort $c.Client.RemoteEndPoint.Port).OwningProcess | Select-Object -First 1
  $o=[Console]::OpenStandardOutput(); $s=$c.GetStream()
  $b=New-Object byte[] 65536; $still=[byte[]](18,0,0,0,0,0,0,0,0,0,0,0,0,0,11)
  try { while($true){
    $r=$s.ReadAsync($b,0,$b.Length)
    while(-not $r.Wait(1000) -and -not $ssh.HasExited){ $o.Write($still,0,15); $o.Flush() }
    if($ssh.HasExited -or $r.Result -le 0){ break }
    $o.Write($b,0,$r.Result); $o.Flush()
  } } finally { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
  """#

// Not through a shared connection: pictures would hold up its commands, and they the pictures. Five
// seconds of silence end it: the far side speaks every second.
func watching(_ machine: String) -> [String] {
  let script = onWindows.data(using: .utf16LittleEndian)?.base64EncodedString() ?? ""
  return [
    "-T", "-o", "ControlPath=none", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=3",
    "-o", "ServerAliveCountMax=2", "--", machine, "powershell -NoProfile -EncodedCommand \(script)",
  ]
}

// Pictures out of H.264, in the order they came. On the caller's queue only.
final class Decoder {
  private var session: VTDecompressionSession?
  private var format: CMVideoFormatDescription?
  private var sets: [Data] = []

  // The size of the pictures to come; nil when they cannot be decoded
  func begin(_ sets: [Data]) -> CGSize? {
    if sets != self.sets {
      end()
      let pinned = sets.map { $0 as NSData }
      var format: CMFormatDescription?
      let status = CMVideoFormatDescriptionCreateFromH264ParameterSets(
        allocator: nil, parameterSetCount: pinned.count,
        parameterSetPointers: pinned.map { $0.bytes.assumingMemoryBound(to: UInt8.self) },
        parameterSetSizes: pinned.map(\.length), nalUnitHeaderLength: 4, formatDescriptionOut: &format)
      withExtendedLifetime(pinned) {}
      guard status == noErr, let format else { return nil }
      let output: [CFString: Any] = [
        kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
        kCVPixelBufferIOSurfacePropertiesKey: [CFString: Any](),
      ]
      var session: VTDecompressionSession?
      guard
        VTDecompressionSessionCreate(
          allocator: nil, formatDescription: format, decoderSpecification: nil,
          imageBufferAttributes: output as CFDictionary, outputCallback: nil, decompressionSessionOut: &session)
          == noErr, let session
      else { return nil }
      VTSessionSetProperty(session, key: kVTDecompressionPropertyKey_RealTime, value: kCFBooleanTrue)
      self.sets = sets
      self.format = format
      self.session = session
    }
    guard let format else { return nil }
    let size = CMVideoFormatDescriptionGetDimensions(format)
    return CGSize(width: Int(size.width), height: Int(size.height))
  }

  func decode(_ picture: Data) -> CVPixelBuffer? {
    guard let session, let format else { return nil }
    var block: CMBlockBuffer?
    guard
      CMBlockBufferCreateWithMemoryBlock(
        allocator: nil, memoryBlock: nil, blockLength: picture.count, blockAllocator: nil, customBlockSource: nil,
        offsetToData: 0, dataLength: picture.count, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block)
        == noErr, let block,
      picture.withUnsafeBytes({ raw in
        raw.baseAddress.map {
          CMBlockBufferReplaceDataBytes(
            with: $0, blockBuffer: block, offsetIntoDestination: 0, dataLength: picture.count)
        }
      }) == noErr
    else { return nil }
    var sample: CMSampleBuffer?
    var size = picture.count
    guard
      CMSampleBufferCreateReady(
        allocator: nil, dataBuffer: block, formatDescription: format, sampleCount: 1, sampleTimingEntryCount: 0,
        sampleTimingArray: nil, sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &sample) == noErr,
      let sample
    else { return nil }
    // without the asynchronous flag the handler has run once the call returns
    final class Box: @unchecked Sendable { var image: CVPixelBuffer? }
    let box = Box()
    VTDecompressionSessionDecodeFrame(session, sampleBuffer: sample, flags: [], infoFlagsOut: nil) {
      _, _, image, _, _ in
      box.image = image
    }
    return box.image
  }

  func end() {
    if let session { VTDecompressionSessionInvalidate(session) }
    session = nil
    format = nil
    sets = []
  }
}

// Watches one machine for as long as its card is there. When the connection goes, the last picture
// stays, faded, so that it is not taken for the present, and the machine is asked again.
final class ScreenFeed: @unchecked Sendable {
  let machine: String
  let picture: CALayer
  let onShape: @Sendable (CGSize) -> Void
  private let queue = DispatchQueue(label: "peek.screen", qos: .userInteractive)
  private let lock = NSLock()
  // behind the lock: stop() comes from outside while the queue waits for bytes
  private var process: Process?
  private var stopped = false
  // on the queue only
  private let decoder = Decoder()
  private var shape = CGSize.zero
  private var misses = 0

  init(_ machine: String, picture: CALayer, onShape: @escaping @Sendable (CGSize) -> Void) {
    self.machine = machine
    self.picture = picture
    self.onShape = onShape
  }

  // Ready with the first picture, or with why there is none
  func start() async throws -> CGSize {
    try await withCheckedThrowingContinuation { (first: CheckedContinuation<CGSize, Error>) in
      queue.async { [self] in
        var waiting: CheckedContinuation<CGSize, Error>? = first
        let why = watch {
          waiting?.resume(returning: self.shape)
          waiting = nil
        }
        if let waiting { return waiting.resume(throwing: Failure("\(machine): \(why)")) }
        again()
      }
    }
  }

  private func again() {
    show(faded: true)
    queue.asyncAfter(deadline: .now() + patience(misses)) { [weak self] in
      guard let self, !lock.withLock({ stopped }) else { return }
      misses += 1
      _ = watch { self.misses = 0 }
      again()
    }
  }

  func stop() {
    let running = lock.withLock {
      stopped = true
      return process
    }
    running?.terminate()
  }

  // One connection, from start to end; says why it ended
  private func watch(_ arrived: () -> Void) -> String {
    let ssh = Process()
    ssh.executableURL = URL(fileURLWithPath: "/usr/bin/ssh")
    ssh.arguments = watching(machine)
    let out = Pipe(), complaints = Pipe()
    ssh.standardInput = FileHandle.nullDevice
    ssh.standardOutput = out
    ssh.standardError = complaints
    let started = lock.withLock {
      guard !stopped, (try? ssh.run()) != nil else { return false }
      process = ssh
      return true
    }
    guard started else { return "ssh does not start" }
    var flv = Flv()
    var pending = true
    while case let data = out.fileHandleForReading.availableData, !data.isEmpty, let parts = try? flv.read(data) {
      for part in parts {
        switch part {
        case .parameters(let sets):
          guard let size = decoder.begin(sets) else { break }
          if size != shape {
            shape = size
            onShape(size)
          }
        case .picture(let bytes):
          guard let image = decoder.decode(bytes) else { break }
          show(image)
          if pending { arrived() }
          pending = false
        }
      }
    }
    ssh.terminate()
    let said = String(decoding: complaints.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    ssh.waitUntilExit()
    decoder.end()
    // PowerShell puts its progress there too, as XML
    return said.split(whereSeparator: \.isNewline).last { !$0.hasPrefix("<") && !$0.hasPrefix("#<") }.map(String.init)
      ?? "no picture"
  }

  private func show(_ image: CVPixelBuffer) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    picture.contents = CVPixelBufferGetIOSurface(image)?.takeUnretainedValue()
    picture.opacity = 1
    CATransaction.commit()
  }

  private func show(faded: Bool) {
    CATransaction.begin()
    picture.opacity = faded ? 0.35 : 1
    CATransaction.commit()
  }
}
