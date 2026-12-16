// Reads what launchd has and does what the buttons ask, off the main thread; the views only show it
import AppKit
import Foundation
import Observation

@MainActor @Observable
final class Store {
  private(set) var jobs: [Job] = []
  var loading: Bool { currentRefresh != nil }
  var error: String?

  // launchd's own folders; /System's are Apple's and hidden unless asked for
  nonisolated static let folders: [(String, Domain)] = [
    (NSHomeDirectory() + "/Library/LaunchAgents", .user),
    ("/Library/LaunchAgents", .user),
    ("/Library/LaunchDaemons", .system),
  ]
  nonisolated static let appleFolders: [(String, Domain)] = [
    ("/System/Library/LaunchAgents", .user),
    ("/System/Library/LaunchDaemons", .system),
  ]

  var includeApple = false {
    didSet { Task { await refresh() } }
  }

  private var currentRefresh: UUID?

  func refresh() async {
    let id = UUID()
    currentRefresh = id
    let apple = includeApple
    let result = await Task.detached { Self.read(includeApple: apple) }.value
    guard id == currentRefresh else { return }
    jobs = result
    currentRefresh = nil
  }

  nonisolated static func target(_ job: Job) -> String {
    job.domain == .user ? "gui/\(getuid())/\(job.label)" : "system/\(job.label)"
  }

  nonisolated static func read(includeApple: Bool) -> [Job] {
    var plists: [Plist] = []
    for (folder, domain) in folders + (includeApple ? appleFolders : []) {
      let names = (try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? []
      for name in names.sorted() where name.hasSuffix(".plist") {
        let path = folder + "/" + name
        guard let data = FileManager.default.contents(atPath: path),
          let dict = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
          let config = parseConfig(dict)
        else { continue }
        plists.append(Plist(path: path, domain: domain, config: config))
      }
    }
    var lists: [Domain: DomainList] = [:]
    lists[.user] = parseDomain(launchctl(["print", "gui/\(getuid())"]) ?? "")
    lists[.system] = parseDomain(launchctl(["print", "system"]) ?? "")
    var details: [String: Detail] = [:]
    for (domain, list) in lists {
      let known = Set(plists.filter { $0.domain == domain }.map(\.config.label))
      for label in unexplained(list, known: known) where safeLabel(label) {
        let prefix = domain == .user ? "gui/\(getuid())" : "system"
        if let text = launchctl(["print", "\(prefix)/\(label)"]) {
          details["\(domain.rawValue)/\(label)"] = parseDetail(text)
        }
      }
    }
    // Without the folders in /System, Apple's jobs still come in loaded without a plist (sshd, cron)
    return buildJobs(plists: plists, lists: lists, details: details).filter { includeApple || $0.origin != .apple }
  }

  /// launchctl's own account of one job: how many times it has run, and what a plist leaves out
  func detail(_ job: Job) async -> Detail? {
    guard safeLabel(job.label) else { return nil }
    let target = Self.target(job)
    return await Task.detached { Self.launchctl(["print", target]).map(parseDetail) }.value
  }

  enum Action: Sendable {
    case start  // run it now
    case restart  // stop it and run it again
    case stop  // send it SIGTERM; one that is always on is started again by launchd
  }

  func perform(_ action: Action, on job: Job) async {
    guard safeLabel(job.label) else { return }
    let args: [String] =
      switch action {
      case .start: ["kickstart", Self.target(job)]
      case .restart: ["kickstart", "-k", Self.target(job)]
      case .stop: ["kill", "SIGTERM", Self.target(job)]
      }
    let domain = job.domain
    let failure: String? = await Task.detached {
      // A daemon is root's: macOS asks for an administrator's password, as for any system change
      domain == .user ? Self.run("/bin/launchctl", args).error : Self.asAdministrator(["/bin/launchctl"] + args)
    }.value
    error = failure
    try? await Task.sleep(for: .milliseconds(300))
    await refresh()
  }

  nonisolated static func launchctl(_ args: [String]) -> String? {
    let r = run("/bin/launchctl", args)
    return r.error == nil ? r.output : nil
  }

  nonisolated static func run(_ path: String, _ args: [String]) -> (output: String, error: String?) {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: path)
    p.arguments = args
    let out = Pipe()
    p.standardOutput = out
    p.standardError = out
    do { try p.run() } catch { return ("", error.localizedDescription) }
    // Read before waiting: a full pipe would block the child forever
    let output = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    p.waitUntilExit()
    return (
      output,
      p.terminationStatus == 0
        ? nil
        : output.isEmpty ? "exit \(p.terminationStatus)" : output.trimmingCharacters(in: .whitespacesAndNewlines)
    )
  }

  // The arguments are labels that passed safeLabel and fixed words, so quoting them is enough
  nonisolated static func asAdministrator(_ command: [String]) -> String? {
    let shell = command.map { "'\($0)'" }.joined(separator: " ")
    let r = run("/usr/bin/osascript", ["-e", "do shell script \"\(shell)\" with administrator privileges"])
    // -128: the person pressed Cancel
    return r.error?.contains("-128") == true ? nil : r.error
  }
}
