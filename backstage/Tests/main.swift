// Model.swift's tests: swiftc builds them with it, without SwiftUI, and runs them (flake.nix checks).
// The launchctl text is real output from macOS 26, cut short.
import Foundation

var failures = 0
@MainActor func expect<T: Equatable>(_ got: T, _ want: T, _ what: String, line: Int = #line) {
  if got != want {
    failures += 1
    print("✗ line \(line): \(what)\n  got  \(got)\n  want \(want)")
  }
}

// launchctl print gui/<uid>
let domain = """
  gui/501 = {
  \ttype = gui
  \tservices = {
  \t\t     847      - \tcom.apple.syncdefaultsd
  \t\t       0      0 \tfleet.mount
  \t\t       0     78 \tcom.lilto.relay
  \t\t       0     -9 \tcom.example.killed
  \t\t   31366      - \tfleet.asr
  \t\t       0      - \tcom.raycast.macos.updater
  \t}
  \tdisabled services = {
  \t\t"com.rogueamoeba.loopbackd" => enabled
  \t\t"com.youqu.todesk.client.startup" => disabled
  \t}
  }
  """
let list = parseDomain(domain)
expect(list.services["fleet.asr"], Loaded(pid: 31366, lastExit: nil), "running, has not exited")
expect(list.services["fleet.mount"], Loaded(pid: nil, lastExit: 0), "ran and finished well")
expect(list.services["com.lilto.relay"], Loaded(pid: nil, lastExit: 78), "failed")
expect(list.services["com.example.killed"], Loaded(pid: nil, lastExit: -9), "killed by a signal")
expect(list.services.count, 6, "every service line")
expect(list.disabled, ["com.youqu.todesk.client.startup"], "only those marked disabled")
expect(
  unexplained(list, known: ["fleet.mount", "fleet.asr"]),
  ["com.example.killed", "com.lilto.relay", "com.raycast.macos.updater"], "not Apple's, without a plist")

// launchctl print gui/<uid>/<label>
let detail = parseDetail(
  """
  gui/501/fleet.asr = {
  \tactive count = 1
  \tpath = /Users/x/Library/LaunchAgents/fleet.asr.plist
  \tstate = running
  \tprogram = /bin/sh
  \targuments = {
  \t\t/bin/sh
  \t\t-c
  \t\t/bin/wait4path /nix/store && exec /nix/store/abc-fleet-asr/bin/server
  \t}
  \tstdout path = /Users/x/Library/Logs/fleet-asr.log
  \tstderr path = /Users/x/Library/Logs/fleet-asr.log
  \tenvironment = {
  \t\truns = not this one
  \t}
  \truns = 3
  \tparent bundle identifier = com.raycast.macos
  }
  """)
expect(detail.program, "/bin/sh", "program")
expect(detail.state, "running", "state")
expect(detail.arguments.count, 3, "arguments")
expect(detail.runs, 3, "runs, from the job's own keys, not a section's")
expect(detail.stderr, "/Users/x/Library/Logs/fleet-asr.log", "stderr")
expect(detail.parentBundle, "com.raycast.macos", "the app that registered it")

// plists
expect(
  parseConfig(["Label": "a", "ProgramArguments": ["/bin/x"], "KeepAlive": true, "RunAtLoad": true])?.triggers,
  ["KeepAlive", "RunAtLoad"], "always on")
expect(
  parseConfig(["Label": "a", "Program": "/bin/x", "StartInterval": 600, "RunAtLoad": true])?.triggers,
  ["RunAtLoad", "StartInterval=600"], "an interval")
expect(
  parseConfig(["Label": "a", "KeepAlive": ["SuccessfulExit": false]])?.keepAlive, true, "kept alive on conditions")
expect(parseConfig(["Label": "a", "KeepAlive": false])?.triggers, [], "KeepAlive false keeps nothing alive")
expect(parseConfig(["Label": "a", "RunAtLoad": 1])?.triggers, [], "the number 1 is not true")
expect(
  parseConfig(["Label": "a", "StartCalendarInterval": ["Hour": 3], "MachServices": ["a": true]])?.triggers,
  ["StartCalendarInterval", "MachServices"], "the other keys that start it")
expect(parseConfig(["ProgramArguments": ["/bin/x"]]) == nil, true, "no Label, no job")
expect(
  parseConfig(["Label": "a", "BundleProgram": "Contents/MacOS/x"])?.program, "Contents/MacOS/x",
  "a program inside an app")
expect(
  parseConfig([
    "Label": "a", "ProgramArguments": ["/bin/sh", "-c", "x"], "KeepAlive": ["SuccessfulExit": false], "Nice": 5,
    "RunAtLoad": true,
  ])?.entries,
  [
    Entry(key: "KeepAlive", value: "{ SuccessfulExit = false }"),
    Entry(key: "Label", value: "a"),
    Entry(key: "Nice", value: "5"),
    Entry(key: "ProgramArguments", value: "/bin/sh -c x"),
    Entry(key: "RunAtLoad", value: "true"),
  ], "every key, written out, in order")

// where it came from
expect(
  origin(
    label: "fleet.asr", plistPath: "/Users/x/Library/LaunchAgents/fleet.asr.plist", program: "/bin/sh",
    arguments: ["/bin/sh", "-c", "exec /nix/store/abc/bin/x"], parentBundle: nil), .nix, "runs from the Nix store")
expect(
  origin(label: "org.nixos.nix-daemon", plistPath: nil, program: nil, arguments: [], parentBundle: nil), .nix,
  "Nix's own")
expect(
  origin(
    label: "homebrew.mxcl.redis", plistPath: nil, program: "/opt/homebrew/opt/redis/bin/redis-server", arguments: [],
    parentBundle: nil), .homebrew, "Homebrew")
expect(
  origin(
    label: "com.raycast.macos.updater", plistPath: nil, program: nil, arguments: [], parentBundle: "com.raycast.macos"),
  .app("com.raycast.macos"), "registered by an app")
expect(
  origin(
    label: "com.rogueamoeba.loopbackd", plistPath: nil,
    program: "/Applications/Loopback.app/Contents/Resources/loopbackd", arguments: [], parentBundle: nil),
  .app("/Applications/Loopback.app"), "runs from inside an app")
expect(
  origin(
    label: "com.openssh.ssh-agent", plistPath: nil, program: "/usr/bin/ssh-agent", arguments: [], parentBundle: nil),
  .apple, "a macOS program")
expect(
  origin(label: "com.apple.mlhostd", plistPath: nil, program: nil, arguments: [], parentBundle: nil), .apple,
  "Apple's label")
expect(
  origin(
    label: "com.penna.app", plistPath: "/Users/x/Library/LaunchAgents/com.penna.app.plist", program: "/usr/bin/open",
    arguments: [], parentBundle: nil), .unknown, "a third party's plist running a macOS program is not Apple's")
expect(
  origin(
    label: "com.penna.app", plistPath: "/Users/x/Library/LaunchAgents/com.penna.app.plist", program: "/usr/bin/open",
    arguments: ["/usr/bin/open", "-a", "/Applications/Penna.app", "--args", "--background"], parentBundle: nil),
  .app("/Applications/Penna.app"), "an app it opens")
expect(
  origin(
    label: "dev.orbstack.OrbStack.privhelper",
    plistPath: "/Library/LaunchDaemons/dev.orbstack.OrbStack.privhelper.plist",
    program: "/Library/PrivilegedHelperTools/dev.orbstack.OrbStack.privhelper", arguments: [], parentBundle: nil,
    app: "dev.kdrag0n.MacVirt"), .app("dev.kdrag0n.MacVirt"), "the app its plist names")
expect(
  origin(
    label: "systems.determinate.nix-installer.nix-hook", plistPath: "/Library/LaunchDaemons/x.plist",
    program: "/bin/sh", arguments: [], parentBundle: nil), .nix, "Determinate's Nix installer")
expect(
  parseConfig(["Label": "a", "AssociatedBundleIdentifiers": ["com.x.app"]])?.app, "com.x.app",
  "AssociatedBundleIdentifiers, a list")
expect(
  parseConfig(["Label": "a", "AssociatedBundleIdentifiers": "com.x.app"])?.app, "com.x.app",
  "AssociatedBundleIdentifiers, one")
expect(
  origin(label: "com.lilto.relay", plistPath: nil, program: "/Users/x/.lilto/relay", arguments: [], parentBundle: nil),
  .unknown, "nobody claims it")

// how it is doing
expect(status(Loaded(pid: 5, lastExit: nil), disabled: false, keepAlive: true), .running(5), "running")
expect(status(Loaded(pid: nil, lastExit: 78), disabled: false, keepAlive: false), .failed(78), "failed")
expect(status(Loaded(pid: nil, lastExit: nil), disabled: false, keepAlive: true), .stopped, "always on, not running")
expect(status(Loaded(pid: nil, lastExit: 0), disabled: false, keepAlive: false), .ok, "finished well")
expect(status(Loaded(pid: nil, lastExit: nil), disabled: false, keepAlive: false), .waiting, "has not run")
expect(status(nil, disabled: false, keepAlive: false), .notLoaded, "not loaded")
expect(status(Loaded(pid: nil, lastExit: 0), disabled: true, keepAlive: false), .disabled, "turned off wins")

// the list
func fixture(_ values: [String: Any]) -> Config {
  guard let config = parseConfig(values) else { fatalError("Invalid test fixture") }
  return config
}
let mount = Plist(
  path: "/Users/x/Library/LaunchAgents/fleet.mount.plist", domain: .user,
  config: fixture(["Label": "fleet.mount", "ProgramArguments": ["/nix/store/abc/bin/mount"], "StartInterval": 300]))
let relay = Plist(
  path: "/Users/x/Library/LaunchAgents/com.lilto.relay.plist", domain: .user,
  config: fixture(["Label": "com.lilto.relay", "Program": "/Users/x/relay", "RunAtLoad": true]))
let gone = Plist(
  path: "/Library/LaunchDaemons/old.plist", domain: .system, config: fixture(["Label": "old", "Program": "/opt/old"]))
let built = buildJobs(
  plists: [mount, relay, gone], lists: [.user: list],
  details: ["user/com.raycast.macos.updater": Detail(parentBundle: "com.raycast.macos")])
expect(
  built.map(\.label), ["com.lilto.relay", "com.raycast.macos.updater", "fleet.mount", "old"],
  "what needs attention first, then by name; loaded ones without a plist only when explained")
expect(built.first?.status, .failed(78), "the failed one leads")
expect(built.last?.status, .notLoaded, "a plist launchd has not taken in")

expect(safeLabel("org.nix-community.home.sessions-capture"), true, "a reverse-DNS label")
expect(safeLabel("x'; rm -rf ~"), false, "anything else is refused")

// tail
expect(render(["z": 1, "a": "first"]), "{ a = first; z = 1 }", "dictionary order is stable")
let log = NSTemporaryDirectory() + "backstage-\(UUID()).log"
defer { try? FileManager.default.removeItem(atPath: log) }
try (1...500).map { "line \($0)" }.joined(separator: "\n").appending("\n").write(
  toFile: log, atomically: true, encoding: .utf8)
expect(tail(log, lines: 3), "line 498\nline 499\nline 500", "the last lines")
expect(tail(log, lines: 5, bytes: 20), "line 499\nline 500", "only the end is read, without the cut line")
expect(tail("/nonexistent"), nil, "no file")

if failures > 0 {
  print("\(failures) failed")
  exit(1)
}
print("backstage: all passed")
