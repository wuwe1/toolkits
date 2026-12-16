// What needs no window, so tests can run it: reading launchd's lists and the jobs' plists, and
// telling where a job came from and how it is doing. launchd has no
// API for any of this; `launchctl print` is meant for people and its format may change, so every
// parser here is pinned by tests on real output.
import Foundation

enum Domain: String, Sendable, Hashable, CaseIterable {
  case user  // gui/<uid>: agents, run as you while you are logged in
  case system  // daemons, run as root from boot
}

// MARK: launchctl print

/// A line of `services = { pid status label }`
struct Loaded: Equatable, Sendable {
  var pid: Int?  // nil: not running
  var lastExit: Int?  // nil: has not exited since it was loaded; below 0: killed by that signal
}

/// `launchctl print gui/<uid>` or `system`: the jobs loaded in that domain and which are disabled
struct DomainList: Equatable, Sendable {
  var services: [String: Loaded] = [:]
  var disabled: Set<String> = []
}

func parseDomain(_ text: String) -> DomainList {
  var list = DomainList()
  var section: String?
  for raw in text.split(separator: "\n", omittingEmptySubsequences: false) {
    let line = raw.trimmingCharacters(in: .whitespaces)
    if raw.hasPrefix("\t") && !raw.hasPrefix("\t\t") {
      section = line.hasSuffix("= {") ? String(line.dropLast(3)).trimmingCharacters(in: .whitespaces) : nil
      continue
    }
    switch section {
    case "services":
      let f = line.split(whereSeparator: { $0 == " " || $0 == "\t" })
      guard f.count == 3, let pid = Int(f[0]) else { continue }
      list.services[String(f[2])] = Loaded(pid: pid == 0 ? nil : pid, lastExit: Int(f[1]))
    case "disabled services":
      // "label" => disabled
      let parts = line.components(separatedBy: " => ")
      if parts.count == 2, parts[1] == "disabled" {
        list.disabled.insert(parts[0].trimmingCharacters(in: CharacterSet(charactersIn: "\"")))
      }
    default: continue
    }
  }
  return list
}

/// `launchctl print <domain>/<label>`: what the plist does not say, or what an app registered
/// without one (SMAppService)
struct Detail: Equatable, Sendable {
  var state: String?
  var lastExit: String?
  var program: String?
  var arguments: [String] = []
  var parentBundle: String?
  var runs: Int?
  var stdout: String?
  var stderr: String?
}

func parseDetail(_ text: String) -> Detail {
  var d = Detail()
  var inArguments = false
  for raw in text.split(separator: "\n") {
    let line = raw.trimmingCharacters(in: .whitespaces)
    // Only the job's own keys, one tab in; deeper ones belong to its sections
    let top = raw.hasPrefix("\t") && !raw.hasPrefix("\t\t")
    if inArguments {
      if line == "}" { inArguments = false } else { d.arguments.append(line) }
      continue
    }
    guard top, let eq = line.range(of: " = ") else { continue }
    let key = String(line[..<eq.lowerBound])
    let value = String(line[eq.upperBound...])
    switch key {
    case "state": d.state = value
    case "last exit code": d.lastExit = value
    case "program": d.program = value
    case "arguments": inArguments = value == "{"
    case "parent bundle identifier": d.parentBundle = value
    case "runs": d.runs = Int(value)
    case "stdout path": d.stdout = value
    case "stderr path": d.stderr = value
    default: break
    }
  }
  return d
}

// MARK: The plist

struct Config: Equatable, Sendable {
  var label: String
  var program: String?
  var arguments: [String] = []
  // The keys that start it, as the plist names them
  var triggers: [String] = []
  var keepAlive = false
  var stdout: String?
  var stderr: String?
  var disabled = false  // the plist's own Disabled key
  // The app the job belongs to, as the plist names it; macOS's Login Items settings go by it too
  var app: String?
  // Every key of the plist, its value written out
  var entries: [Entry] = []
}

struct Entry: Equatable, Sendable, Hashable {
  var key: String
  var value: String
}

func parseConfig(_ plist: [String: Any]) -> Config? {
  guard let label = plist["Label"] as? String else { return nil }
  var c = Config(label: label)
  c.arguments = plist["ProgramArguments"] as? [String] ?? []
  c.program = plist["Program"] as? String ?? c.arguments.first ?? plist["BundleProgram"] as? String
  c.stdout = plist["StandardOutPath"] as? String
  c.stderr = plist["StandardErrorPath"] as? String
  c.disabled = isTrue(plist["Disabled"])
  c.app = plist["AssociatedBundleIdentifiers"] as? String ?? (plist["AssociatedBundleIdentifiers"] as? [String])?.first
  // KeepAlive is true, or a dictionary of conditions; a false or empty one keeps nothing alive
  c.keepAlive = isTrue(plist["KeepAlive"]) || (plist["KeepAlive"] as? [String: Any]).map { !$0.isEmpty } == true
  if c.keepAlive { c.triggers.append("KeepAlive") }
  if isTrue(plist["RunAtLoad"]) { c.triggers.append("RunAtLoad") }
  if let seconds = plist["StartInterval"] as? Int { c.triggers.append("StartInterval=\(seconds)") }
  for key in ["StartCalendarInterval", "WatchPaths", "QueueDirectories", "StartOnMount", "MachServices", "Sockets"]
  where plist[key] != nil {
    c.triggers.append(key)
  }
  c.entries = plist.sorted { $0.key < $1.key }.map { Entry(key: $0.key, value: render($0.value)) }
  return c
}

// A plist's true and false are CFBoolean, which `as? Bool` cannot tell from the numbers 1 and 0
func isTrue(_ value: Any?) -> Bool {
  guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return false }
  return n.boolValue
}

func render(_ value: Any) -> String {
  if let n = value as? NSNumber {
    return CFGetTypeID(n) == CFBooleanGetTypeID() ? (n.boolValue ? "true" : "false") : n.stringValue
  }
  if let s = value as? String { return s }
  if let a = value as? [Any] { return a.map(render).joined(separator: " ") }
  if let d = value as? [String: Any] {
    return "{ " + d.sorted { $0.key < $1.key }.map { "\($0.key) = \(render($0.value))" }.joined(separator: "; ") + " }"
  }
  if let date = value as? Date { return date.ISO8601Format() }
  if let data = value as? Data { return "<\(data.count) bytes>" }
  return String(describing: value)
}

// MARK: Where it came from

enum Origin: Hashable, Sendable {
  case nix
  case homebrew
  case app(String)  // a bundle identifier, or the path of the .app it runs from
  case unknown
  case apple
}

func origin(
  label: String, plistPath: String?, program: String?, arguments: [String], parentBundle: String?, app: String? = nil
) -> Origin {
  let paths = [program].compactMap { $0 } + arguments
  if plistPath?.hasPrefix("/System/") == true || label.hasPrefix("com.apple.") { return .apple }
  if ["org.nixos.", "org.nix-community.", "systems.determinate."].contains(where: label.hasPrefix)
    || paths.contains(where: { $0.contains("/nix/store/") })
  {
    return .nix
  }
  if label.hasPrefix("homebrew.mxcl.")
    || paths.contains(where: { $0.hasPrefix("/opt/homebrew/") || $0.hasPrefix("/usr/local/Cellar/") })
  {
    return .homebrew
  }
  if let bundle = parentBundle ?? app { return .app(bundle) }
  for p in paths {
    if let r = p.range(of: ".app/") { return .app(String(p[..<r.lowerBound]) + ".app") }
    // open -a /Applications/X.app
    if p.hasPrefix("/") && p.hasSuffix(".app") { return .app(p) }
  }
  // A macOS program says it is Apple's only when no plist outside /System put it there: a third
  // party's plist often runs /bin/sh or /usr/bin/open
  if plistPath == nil, let program,
    ["/System/", "/usr/libexec/", "/usr/sbin/", "/usr/bin/"].contains(where: program.hasPrefix)
  {
    return .apple
  }
  return .unknown
}

// MARK: How it is doing

enum Status: Equatable, Sendable {
  case failed(Int)  // its last run ended with this code, or was killed by that signal if below 0
  case stopped  // meant to be always on, and not running
  case running(Int)
  case ok  // ran and finished well, waiting for the next time
  case waiting  // loaded, has not run yet
  case notLoaded  // its plist is there, launchd has not taken it in
  case disabled

  var needsAttention: Bool {
    switch self {
    case .failed, .stopped: true
    default: false
    }
  }
}

func status(_ loaded: Loaded?, disabled: Bool, keepAlive: Bool) -> Status {
  if disabled { return .disabled }
  guard let loaded else { return .notLoaded }
  if let pid = loaded.pid { return .running(pid) }
  if let code = loaded.lastExit, code != 0 { return .failed(code) }
  if keepAlive { return .stopped }
  return loaded.lastExit == 0 ? .ok : .waiting
}

// MARK: The jobs

struct Job: Identifiable, Equatable, Sendable {
  var label: String
  var domain: Domain
  var plistPath: String?
  var config: Config?
  var detail: Detail?
  var loaded: Loaded?
  var origin: Origin
  var status: Status
  var id: String { "\(domain.rawValue)/\(label)" }
  var triggers: [String] { config?.triggers ?? [] }
  var keepAlive: Bool { config?.keepAlive ?? false }
  var program: String? { config?.program ?? detail?.program }
  var arguments: [String] {
    if let config, !config.arguments.isEmpty { return config.arguments }
    return detail?.arguments ?? []
  }
  var logs: [String] {
    var seen: [String] = []
    for p in [config?.stderr ?? detail?.stderr, config?.stdout ?? detail?.stdout].compactMap({ $0 })
    where p != "/dev/null" && !seen.contains(p) { seen.append(p) }
    return seen
  }
}

struct Plist: Sendable {
  var path: String
  var domain: Domain
  var config: Config
}

/// The jobs with a plist in a launchd folder, and those an app registered without one; launchd's own
/// and the apps' windows (application.*) are left out unless they have a plist
func buildJobs(plists: [Plist], lists: [Domain: DomainList], details: [String: Detail]) -> [Job] {
  var out: [Job] = []
  var seen = Set<String>()
  for p in plists {
    let list = lists[p.domain] ?? DomainList()
    let loaded = list.services[p.config.label]
    let detail = details["\(p.domain.rawValue)/\(p.config.label)"]
    let o = origin(
      label: p.config.label, plistPath: p.path, program: p.config.program, arguments: p.config.arguments,
      parentBundle: detail?.parentBundle, app: p.config.app)
    let disabled = list.disabled.contains(p.config.label) || (loaded == nil && p.config.disabled)
    out.append(
      Job(
        label: p.config.label, domain: p.domain, plistPath: p.path, config: p.config, detail: detail, loaded: loaded,
        origin: o, status: status(loaded, disabled: disabled, keepAlive: p.config.keepAlive)))
    seen.insert("\(p.domain.rawValue)/\(p.config.label)")
  }
  for (domain, list) in lists {
    for (label, loaded) in list.services where !seen.contains("\(domain.rawValue)/\(label)") {
      guard let detail = details["\(domain.rawValue)/\(label)"] else { continue }
      let o = origin(
        label: label, plistPath: nil, program: detail.program, arguments: detail.arguments,
        parentBundle: detail.parentBundle)
      out.append(
        Job(
          label: label, domain: domain, detail: detail, loaded: loaded, origin: o,
          status: status(loaded, disabled: false, keepAlive: false)))
    }
  }
  return out.sorted { a, b in
    a.status.needsAttention != b.status.needsAttention
      ? a.status.needsAttention : a.label.localizedStandardCompare(b.label) == .orderedAscending
  }
}

/// Loaded labels worth a `launchctl print` because no plist says what they are: not Apple's, not an
/// app's window
func unexplained(_ list: DomainList, known: Set<String>) -> [String] {
  list.services.keys.filter { !known.contains($0) && !$0.hasPrefix("com.apple.") && !$0.hasPrefix("application.") }
    .sorted()
}

/// Labels go into commands; launchd's are reverse-DNS names, so anything else is refused
func safeLabel(_ label: String) -> Bool {
  !label.isEmpty && label.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "._-".contains($0)) }
}

/// The last `lines` lines of a log, reading only its end
func tail(_ path: String, lines: Int = 200, bytes: Int = 64 * 1024) -> String? {
  guard let h = FileHandle(forReadingAtPath: path) else { return nil }
  defer { try? h.close() }
  guard let end = try? h.seekToEnd() else { return nil }
  let start = end > UInt64(bytes) ? end - UInt64(bytes) : 0
  try? h.seek(toOffset: start)
  guard let data = try? h.readToEnd(),
    let text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1)
  else { return nil }
  var all = text.split(separator: "\n", omittingEmptySubsequences: false)
  // Read from the middle of a line: that line is not whole
  if start > 0 && !all.isEmpty { all.removeFirst() }
  return all.suffix(lines + 1).joined(separator: "\n").trimmingCharacters(in: .newlines)
}
