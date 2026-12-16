// Backstage: every launchd job on this Mac, as launchd and the plists state it. A sidebar of
// filters, a table with one fact per column, and an inspector for the selected job, as the Human
// Interface Guidelines lay out a Mac app that browses a collection. launchd's own terms are shown
// as they are (KeepAlive, StartInterval=600, gui/501): they are what the plist and launchctl say.
import AppKit
import SwiftUI

// What the window shows lives in Store and Selection, not in @State: in macOS 26's SDK @State is a
// macro whose plugin comes with Xcode, not with nixpkgs' Swift. Building against that SDK is what
// gives the app macOS 26's look, so the state moved rather than the SDK going back.
@MainActor let store = Store()
@MainActor let selected = Selection()

/// What is picked and asked in the one window
@MainActor @Observable
final class Selection {
  var filter: Filter? = .all
  var job: Job.ID?
  var search = ""
  var sortOrder = [KeyPathComparator(\Job.label)]
  var showInspector = true
  var confirmingStop = false
  // What launchctl and the log say of the picked job, read when it is picked
  var detail: Detail?
  var log: String?
}

@main @MainActor
struct Backstage: App {
  var body: some Scene {
    Window("Backstage", id: "main") {
      ContentView()
        .environment(store)
        .environment(selected)
        .frame(minWidth: 900, minHeight: 420)
    }
    .defaultSize(width: 1280, height: 720)
    .commands {
      CommandGroup(after: .sidebar) {
        Button("Refresh") { Task { await store.refresh() } }
          .keyboardShortcut("r")
        Toggle("Show Apple's Jobs", isOn: Bindable(store).includeApple)
          .keyboardShortcut("a", modifiers: [.command, .shift])
      }
    }
  }
}

// MARK: Filters

enum Filter: Hashable {
  case all, running, failed, notLoaded
  case domain(Domain)
  case source(Source)

  func matches(_ job: Job) -> Bool {
    switch self {
    case .all: true
    case .running: job.loaded?.pid != nil
    case .failed: job.status.needsAttention
    case .notLoaded: job.loaded == nil
    case .domain(let d): job.domain == d
    case .source(let s): Source(job.origin) == s
    }
  }
}

enum Source: String, CaseIterable {
  case nix, app, homebrew, unknown, apple

  init(_ origin: Origin) {
    switch origin {
    case .nix: self = .nix
    case .homebrew: self = .homebrew
    case .app: self = .app
    case .unknown: self = .unknown
    case .apple: self = .apple
    }
  }
}

// MARK: Columns: one fact each, sortable

extension Source {
  var symbol: String {
    switch self {
    case .nix: "snowflake"
    case .app: "app"
    case .homebrew: "mug"
    case .unknown: "questionmark.circle"
    case .apple: "apple.logo"
    }
  }
}

// MARK: Status: one symbol, colored only when it matters

extension Status {
  var symbol: String? {
    switch self {
    case .running: "circle.fill"
    case .failed, .stopped: "exclamationmark.triangle.fill"
    case .notLoaded, .disabled: "circle.dashed"
    case .ok, .waiting: nil
    }
  }

  var tint: AnyShapeStyle {
    switch self {
    case .running: AnyShapeStyle(.green)
    case .failed: AnyShapeStyle(.red)
    case .stopped: AnyShapeStyle(.orange)
    default: AnyShapeStyle(.tertiary)
    }
  }

  // For VoiceOver; on screen the symbol says it
  var name: String {
    switch self {
    case .running(let pid): "running, pid \(pid)"
    case .failed(let code): "failed, exit \(code)"
    case .stopped: "stopped"
    case .ok: "exited 0"
    case .waiting: "waiting"
    case .notLoaded: "not loaded"
    case .disabled: "disabled"
    }
  }

  // Failed first, as the eye wants them when sorting by this column
  var rank: Int {
    switch self {
    case .failed: 0
    case .stopped: 1
    case .running: 2
    case .ok: 3
    case .waiting: 4
    case .notLoaded: 5
    case .disabled: 6
    }
  }
}

@MainActor
struct StatusGlyph: View {
  let status: Status

  var body: some View {
    Image(systemName: status.symbol ?? "circle")
      .imageScale(.small)
      .foregroundStyle(status.tint)
      .opacity(status.symbol == nil ? 0 : 1)
      .accessibilityLabel(status.name)
  }
}

@MainActor
struct SourceIcon: View {
  let origin: Origin

  var body: some View {
    if let url = appURL(origin) {
      Image(nsImage: NSWorkspace.shared.icon(forFile: url.path)).resizable()
    } else {
      Image(systemName: Source(origin).symbol).resizable().scaledToFit().foregroundStyle(.secondary)
        .opacity(origin == .unknown ? 0 : 1)
    }
  }
}

func appURL(_ origin: Origin) -> URL? {
  guard case .app(let id) = origin else { return nil }
  if id.hasPrefix("/") { return FileManager.default.fileExists(atPath: id) ? URL(fileURLWithPath: id) : nil }
  return NSWorkspace.shared.urlForApplication(withBundleIdentifier: id)
}

extension Job {
  var statusRank: Int { status.rank }
  var pidSort: Int { loaded?.pid ?? -1 }
  var exitSort: Int { loaded?.lastExit ?? Int.min }
  var domainText: String { domain == .user ? "gui/\(getuid())" : "system" }
  var triggerText: String { triggers.joined(separator: " ") }
  var programText: String { program ?? "" }
  var sourceText: String {
    switch origin {
    case .nix: "nix"
    case .homebrew: "homebrew"
    case .apple: "apple"
    case .unknown: ""
    case .app(let id): id.hasPrefix("/") ? (id as NSString).lastPathComponent : id
    }
  }
}

// MARK: Window

@MainActor
struct ContentView: View {
  @Environment(Store.self) private var store
  @Environment(Selection.self) private var selected

  private var rows: [Job] {
    let filter = selected.filter ?? .all
    let query = selected.search
    return store.jobs
      .filter { filter.matches($0) }
      .filter { job in
        query.isEmpty
          || [job.label, job.programText, job.sourceText].contains { $0.localizedCaseInsensitiveContains(query) }
      }
      .sorted(using: selected.sortOrder)
  }

  private var job: Job? { store.jobs.first { $0.id == selected.job } }

  var body: some View {
    NavigationSplitView {
      Sidebar()
        .navigationSplitViewColumnWidth(min: 170, ideal: 190)
    } detail: {
      JobTable(rows: rows)
        .searchable(text: Bindable(selected).search, placement: .toolbar, prompt: "Label, program or source")
        .overlay {
          if rows.isEmpty && !selected.search.isEmpty { ContentUnavailableView.search(text: selected.search) }
        }
    }
    .inspector(isPresented: Bindable(selected).showInspector) {
      Inspector(job: job)
        .inspectorColumnWidth(min: 280, ideal: 340, max: 560)
    }
    .toolbar { Actions(job: job) }
    // launchd says nothing when a job changes; reading it costs two launchctl calls
    .task {
      while !Task.isCancelled {
        await store.refresh()
        try? await Task.sleep(for: .seconds(5))
      }
    }
    .task(id: job?.id) {
      selected.detail = nil
      selected.log = nil
      guard let job else { return }
      selected.detail = await store.detail(job)
      let path = job.logs.first
      selected.log = await Task.detached { path.flatMap { tail($0, lines: 100) } }.value
    }
    .alert(
      "The Command Failed",
      isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } }),
      presenting: store.error
    ) { _ in
      Button("OK") {}
    } message: { message in
      Text(message)
    }
  }
}

@MainActor
struct Sidebar: View {
  @Environment(Store.self) private var store
  @Environment(Selection.self) private var selected

  var body: some View {
    List(selection: Bindable(selected).filter) {
      Section {
        row(Text("All"), "tray.full", .all)
        row(Text("Running"), "play.circle", .running)
        row(Text("Failed"), "exclamationmark.triangle", .failed)
        row(Text("Not Loaded"), "circle.dashed", .notLoaded)
      }
      Section("Domain") {
        row(Text(verbatim: "gui/\(getuid())"), "person", .domain(.user))
        row(Text(verbatim: "system"), "gearshape.2", .domain(.system))
      }
      Section("Source") {
        ForEach(Source.allCases.filter { $0 != .apple || store.includeApple }, id: \.self) { s in
          row(Text(verbatim: s.rawValue), s.symbol, .source(s))
        }
      }
    }
  }

  private func row(_ title: Text, _ symbol: String, _ filter: Filter) -> some View {
    let count = store.jobs.filter { filter.matches($0) }.count
    // Red only where something has failed, so the one row that wants a look stands out
    return Label {
      title
    } icon: {
      Image(systemName: symbol).foregroundStyle(
        filter == .failed && count > 0 ? AnyShapeStyle(.red) : AnyShapeStyle(.tint))
    }
    .badge(count)
    .tag(filter)
  }
}

@MainActor
struct JobTable: View {
  @Environment(Selection.self) private var selected
  let rows: [Job]

  var body: some View {
    // Domain is a sidebar filter and the program is in the inspector: what is left fits in a row
    Table(rows, selection: Bindable(selected).job, sortOrder: Bindable(selected).sortOrder) {
      TableColumn(Text(verbatim: ""), value: \.statusRank) { job in StatusGlyph(status: job.status) }
        .width(16)
      TableColumn(Text(verbatim: "Label"), value: \.label)
        .width(min: 200, ideal: 300)
      TableColumn(Text(verbatim: "PID"), value: \.pidSort) { job in
        Text(job.loaded?.pid.map(String.init) ?? "").monospacedDigit()
      }
      .width(min: 50, ideal: 60)
      TableColumn(Text(verbatim: "Last Exit"), value: \.exitSort) { job in
        Text(job.loaded?.lastExit.map(String.init) ?? "").monospacedDigit()
      }
      .width(min: 60, ideal: 70)
      TableColumn(Text(verbatim: "Triggers"), value: \.triggerText)
        .width(min: 120, ideal: 240)
      TableColumn(Text(verbatim: "Source"), value: \.sourceText) { job in
        HStack(spacing: 5) {
          SourceIcon(origin: job.origin).frame(width: 14, height: 14)
          Text(job.sourceText)
        }
      }
      .width(min: 80, ideal: 180)
    }
    .tableStyle(.inset(alternatesRowBackgrounds: true))
  }
}

// MARK: Inspector

@MainActor
struct Inspector: View {
  @Environment(Selection.self) private var selected
  let job: Job?

  var body: some View {
    if let job {
      Form {
        Section {
          value("domain", job.domainText)
          value("state", selected.detail?.state ?? (job.loaded == nil ? "not loaded" : ""))
          value("pid", job.loaded?.pid.map(String.init) ?? "")
          value("runs", selected.detail?.runs.map(String.init) ?? "")
          value("last exit code", selected.detail?.lastExit ?? job.loaded?.lastExit.map(String.init) ?? "")
          value("source", job.sourceText)
        } header: {
          HStack(spacing: 6) {
            StatusGlyph(status: job.status)
            Text(job.label).font(.headline).textSelection(.enabled)
          }
        } footer: {
          if job.origin == .nix {
            Text("Generated by Nix: a change here lasts until the next rebuild.")
          }
        }

        if let entries = job.config?.entries, !entries.isEmpty {
          Section("Plist") {
            ForEach(entries, id: \.self) { e in value(e.key, e.value) }
          }
        } else if !job.arguments.isEmpty {
          Section("launchctl print") {
            value("program", job.programText)
            value("arguments", job.arguments.joined(separator: " "))
          }
        }

        Section("Files") {
          if let path = job.plistPath { file(path) }
          ForEach(job.logs, id: \.self) { file($0) }
        }

        if let log = selected.log, !log.isEmpty {
          Section("Log") {
            Text(log).font(.caption.monospaced()).textSelection(.enabled)
          }
        }
      }
      .formStyle(.grouped)
    } else {
      ContentUnavailableView("No Selection", systemImage: "sidebar.trailing")
    }
  }

  // A short value beside its key; a long one (a path, arguments) under it, left-aligned, as
  // Xcode's inspector does, instead of right-aligned and broken into ragged lines
  @ViewBuilder private func value(_ key: String, _ value: String) -> some View {
    if value.count <= 24 {
      LabeledContent {
        Text(value).font(.callout.monospaced()).textSelection(.enabled)
      } label: {
        Text(verbatim: key)
      }
    } else {
      VStack(alignment: .leading, spacing: 3) {
        Text(verbatim: key)
        Text(value).font(.callout.monospaced()).foregroundStyle(.secondary).textSelection(.enabled).lineLimit(8)
      }
    }
  }

  private func file(_ path: String) -> some View {
    HStack {
      Text(path).font(.callout.monospaced()).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
      Spacer()
      Button("Show in Finder", systemImage: "arrow.right.circle") {
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
      }
      .labelStyle(.iconOnly)
      .buttonStyle(.borderless)
      .help("Show in Finder")
      .disabled(!FileManager.default.fileExists(atPath: path))
    }
  }
}

// MARK: Toolbar

@MainActor
struct Actions: ToolbarContent {
  @Environment(Store.self) private var store
  @Environment(Selection.self) private var selected
  let job: Job?

  var body: some ToolbarContent {
    ToolbarItemGroup {
      Button("Start", systemImage: "play.fill") { run(.start) }
        .help("launchctl kickstart \(target)")
        .disabled(job?.loaded == nil || running)
      Button("Restart", systemImage: "arrow.clockwise") { run(.restart) }
        .help("launchctl kickstart -k \(target)")
        .disabled(!running)
      // launchd starts a KeepAlive job again at once, so stopping one means nothing
      Button("Stop", systemImage: "stop.fill") { selected.confirmingStop = true }
        .help("launchctl kill SIGTERM \(target)")
        .disabled(!running || job?.keepAlive == true)
        .confirmationDialog("Stop \(job?.label ?? "")?", isPresented: Bindable(selected).confirmingStop) {
          Button("Stop", role: .destructive) { run(.stop) }
        }
    }
    ToolbarItem {
      Button("Inspector", systemImage: "sidebar.trailing") { selected.showInspector.toggle() }
        .help("Show or hide the inspector")
    }
  }

  private var running: Bool { job?.loaded?.pid != nil }
  private var target: String { job.map(Store.target) ?? "" }

  private func run(_ action: Store.Action) {
    guard let job else { return }
    Task { await store.perform(action, on: job) }
  }
}
