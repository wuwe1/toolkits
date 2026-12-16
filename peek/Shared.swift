// How the command reaches the stack's process: a unix socket in a per-user temporary directory,
// which a reboot clears, one request per connection.
import Darwin
import Foundation

let runDir: String = {
  let dir = (NSTemporaryDirectory() as NSString).appendingPathComponent("peek")
  try? FileManager.default.createDirectory(
    atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
  return dir
}()
let socketPath = runDir + "/stack.sock"
// Held by the one stack process for as long as it runs: only the holder binds or removes the socket
let lockPath = runDir + "/stack.lock"

func output<T: Encodable>(_ value: T) { print(String(decoding: encode(value), as: UTF8.self)) }

@discardableResult func fail(_ message: String) -> Int32 {
  FileHandle.standardError.write(encode(["error": message]) + Data("\n".utf8))
  return 1
}

// sun_path holds 104 bytes; a longer path would be cut short and name another file
func withAddress<T>(_ body: (UnsafePointer<sockaddr>, socklen_t) -> T) -> T? {
  var address = sockaddr_un()
  address.sun_family = sa_family_t(AF_UNIX)
  let path = Array(socketPath.utf8)
  let fits = withUnsafeMutableBytes(of: &address.sun_path) { buffer in
    guard path.count < buffer.count else { return false }
    buffer.copyBytes(from: path)
    buffer[path.count] = 0
    return true
  }
  guard fits else { return nil }
  return withUnsafePointer(to: &address) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { body($0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
  }
}

// A peer that went away must not kill this process with SIGPIPE, and one that says nothing must
// not hold it up
func prepare(_ fd: Int32, timeout seconds: Int) {
  var on: Int32 = 1
  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
  var time = timeval(tv_sec: seconds, tv_usec: 0)
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &time, socklen_t(MemoryLayout<timeval>.size))
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &time, socklen_t(MemoryLayout<timeval>.size))
}

func connectStack(timeout: Int) -> Int32? {
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  guard fd >= 0 else { return nil }
  if withAddress({ connect(fd, $0, $1) }) == 0 {
    prepare(fd, timeout: timeout)
    return fd
  }
  close(fd)
  return nil
}

// Up to a newline or the end; nil when the peer sent nothing whole in time
func receiveLine(_ fd: Int32) -> Data? {
  var data = Data()
  var buffer = [UInt8](repeating: 0, count: 4096)
  while true {
    let n = read(fd, &buffer, buffer.count)
    if n < 0 && errno == EINTR { continue }
    if n < 0 { return nil }
    if n == 0 { break }
    data.append(buffer, count: n)
    if buffer[n - 1] == 10 { break }
  }
  return data.isEmpty ? nil : data
}

@discardableResult func sendLine(_ fd: Int32, _ data: Data) -> Bool {
  let line = data + Data("\n".utf8)
  return line.withUnsafeBytes { raw in
    guard let base = raw.baseAddress else { return false }
    var sent = 0
    while sent < raw.count {
      let n = write(fd, base + sent, raw.count - sent)
      if n < 0 && errno == EINTR { continue }
      if n <= 0 { return false }
      sent += n
    }
    return true
  }
}

// The stack's process outlives the command: a new session, no terminal
func launch(_ args: [String]) -> Bool {
  var attributes: posix_spawnattr_t?
  posix_spawnattr_init(&attributes)
  defer { posix_spawnattr_destroy(&attributes) }
  posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETSID))
  var files: posix_spawn_file_actions_t?
  posix_spawn_file_actions_init(&files)
  defer { posix_spawn_file_actions_destroy(&files) }
  for fd in Int32(0)..<3 { posix_spawn_file_actions_addopen(&files, fd, "/dev/null", O_RDWR, 0) }
  let argv = ([CommandLine.arguments[0]] + args).map { strdup($0) } + [nil]
  defer { argv.forEach { free($0) } }
  var pid: pid_t = 0
  guard let path = Bundle.main.executablePath else { return false }
  return posix_spawn(&pid, path, &files, &attributes, argv, environ) == 0
}
