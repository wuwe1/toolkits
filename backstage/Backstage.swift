// Backstage: every launchd job on this Mac, what it is and how it is doing, in plain words. A
// window with a sidebar, a table and an inspector, as the Human Interface Guidelines lay out a Mac
// app that browses a collection; system colors, SF Symbols and the system's own controls, so it
// follows light and dark mode, the accent color and accessibility settings without code of its own.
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
  var confirmingStop = false
  // What launchctl and the log say of the picked job, read when it is picked
  var detail: Detail?
  var log: String?
  var logUpdated: Date?
}

@main @MainActor
struct Backstage: App {

  var body: some Scene {
    Window("Backstage", id: "main") {
      ContentView()
        .environment(store)
        .environment(selected)
        .frame(minWidth: 960, minHeight: 480)
    }
    .defaultSize(width: 1400, height: 800)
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

// MARK: Sidebar

enum Filter: Hashable {
  case all
  case attention
  case source(Source)
}

enum Source: CaseIterable {
  case nix, apps, homebrew, unknown, apple

  init(_ origin: Origin) {
    switch origin {
    case .nix: self = .nix
    case .homebrew: self = .homebrew
    case .app: self = .apps
    case .unknown: self = .unknown
    case .apple: self = .apple
    }
  }

  var title: LocalizedStringKey {
    switch self {
    case .nix: "Nix"
    case .apps: "Apps"
    case .homebrew: "Homebrew"
    case .unknown: "Unknown Origin"
    case .apple: "Apple"
    }
  }

  var symbol: String {
    switch self {
    case .nix: "snowflake"
    case .apps: "square.grid.2x2"
    case .homebrew: "mug"
    case .unknown: "questionmark.circle"
    case .apple: "apple.logo"
    }
  }
}

@MainActor
struct ContentView: View {
  @Environment(Store.self) private var store
  @Environment(Selection.self) private var selected

  private var shown: [Job] {
    store.jobs.filter { job in
      let matches: Bool =
        switch selected.filter ?? .all {
        case .all: true
        case .attention: job.status.needsAttention
        case .source(let s): Source(job.origin) == s
        }
      guard matches else { return false }
      if selected.search.isEmpty { return true }
      let haystack: [String] = [job.label, job.program ?? "", appName(job.origin) ?? ""]
      return haystack.contains { $0.localizedCaseInsensitiveContains(selected.search) }
    }
  }

  var body: some View {
    NavigationSplitView {
      List(selection: Bindable(selected).filter) {
        Section {
          Label("All Jobs", systemImage: "list.bullet").badge(store.jobs.count).tag(Filter.all)
          Label("Needs Attention", systemImage: "exclamationmark.triangle")
            .badge(store.jobs.filter(\.status.needsAttention).count)
            .tag(Filter.attention)
        }
        Section("Installed By") {
          ForEach(Source.allCases.filter { $0 != .apple || store.includeApple }, id: \.self) { s in
            Label(s.title, systemImage: s.symbol)
              .badge(store.jobs.filter { Source($0.origin) == s }.count)
              .tag(Filter.source(s))
          }
        }
      }
      .navigationSplitViewColumnWidth(min: 180, ideal: 200)
    } content: {
      JobTable(jobs: shown, selection: Bindable(selected).job)
        .navigationSplitViewColumnWidth(min: 480, ideal: 620)
        .searchable(text: Bindable(selected).search, placement: .toolbar, prompt: "Label, program or app")
        .overlay {
          if shown.isEmpty && !store.loading {
            if selected.search.isEmpty {
              ContentUnavailableView("No Jobs", systemImage: "checkmark.circle", description: Text("Nothing here needs you."))
            } else {
              ContentUnavailableView.search(text: selected.search)
            }
          }
        }
    } detail: {
      Group {
        if let job = store.jobs.first(where: { $0.id == selected.job }) {
          JobDetail(job: job)
        } else {
          ContentUnavailableView("No Selection", systemImage: "sidebar.right", description: Text("Select a job to see what it does."))
        }
      }
      .navigationSplitViewColumnWidth(min: 340, ideal: 420)
    }
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Button("Refresh", systemImage: "arrow.clockwise") { Task { await store.refresh() } }
          .help("Read launchd's jobs again")
      }
    }
    // launchd keeps no history to be told about changes; reading it every few seconds costs two
    // launchctl calls
    .task {
      while !Task.isCancelled {
        await store.refresh()
        try? await Task.sleep(for: .seconds(5))
      }
    }
    .alert(
      "The Action Didn't Work",
      isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } }),
      presenting: store.error
    ) { _ in
      Button("OK") {}
    } message: { message in
      Text(message)
    }
  }
}

// MARK: Table

@MainActor
struct JobTable: View {
  let jobs: [Job]
  @Binding var selection: Job.ID?

  var body: some View {
    Table(jobs, selection: $selection) {
      TableColumn("Job") { job in
        HStack(spacing: 8) {
          OriginIcon(origin: job.origin).frame(width: 18, height: 18)
          VStack(alignment: .leading, spacing: 1) {
            Text(appName(job.origin) ?? job.label).lineLimit(1)
            if appName(job.origin) != nil {
              Text(job.label).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
          }
        }
      }
      .width(min: 180, ideal: 240)
      TableColumn("Status") { job in StatusLabel(status: job.status).lineLimit(1) }
        .width(min: 150, ideal: 170)
      TableColumn("Runs") { job in Text(describe(job.schedules, domain: job.domain)).foregroundStyle(.secondary).lineLimit(1) }
        .width(min: 100, ideal: 150)
    }
  }
}

// MARK: Detail

@MainActor
struct JobDetail: View {
  @Environment(Store.self) private var store
  @Environment(Selection.self) private var selected
  let job: Job
  private var detail: Detail? { selected.detail }
  private var log: String? { selected.log }
  private var logUpdated: Date? { selected.logUpdated }

  var body: some View {
    Form {
      Section {
        LabeledContent("Status") { StatusLabel(status: job.status) }
        LabeledContent("Runs") { Text(describe(job.schedules, domain: job.domain)) }
        LabeledContent("Runs As") { Text(job.domain == .user ? "You, while you are logged in (agent)" : "root, from startup (daemon)") }
        LabeledContent("Installed By") {
          HStack(spacing: 6) {
            OriginIcon(origin: job.origin).frame(width: 16, height: 16)
            Text(originName(job.origin))
          }
        }
        if let runs = detail?.runs {
          LabeledContent("Times Started") { Text("\(runs) since it was loaded") }
        }
        if let logUpdated {
          LabeledContent("Last Wrote to Its Log") { Text(logUpdated, format: .relative(presentation: .named)) }
        }
      } header: {
        Text(appName(job.origin) ?? job.label).font(.title2.bold()).foregroundStyle(.primary).textSelection(.enabled)
      } footer: {
        if let note = note(job) { Text(note).foregroundStyle(.secondary) }
      }

      Section("Program") {
        Text(job.program ?? String(localized: "Not given"))
          .font(.body.monospaced()).textSelection(.enabled)
        if job.arguments.count > 1 {
          Text(job.arguments.dropFirst().joined(separator: " "))
            .font(.callout.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
        }
      }

      Section("Files") {
        if let path = job.plistPath {
          FileRow(title: "Configuration", path: path)
        }
        ForEach(job.logs, id: \.self) { path in FileRow(title: "Log", path: path) }
      }

      if let log, !log.isEmpty {
        Section("Recent Log") {
          ScrollView([.horizontal, .vertical]) {
            Text(log).font(.caption.monospaced()).textSelection(.enabled).fixedSize()
          }
          .defaultScrollAnchor(.bottomLeading)
          .frame(maxHeight: 320)
        }
      }
    }
    .formStyle(.grouped)
    .toolbar { actions }
    .confirmationDialog("Stop \(appName(job.origin) ?? job.label)?", isPresented: Bindable(selected).confirmingStop) {
      Button("Stop", role: .destructive) { Task { await store.perform(.stop, on: job) } }
    } message: {
      Text("It runs again at its next scheduled time.")
    }
    .task(id: job.id) {
      selected.detail = nil
      selected.log = nil
      selected.logUpdated = nil
      selected.detail = await store.detail(job)
      let paths = job.logs
      let read = await Task.detached { () -> (String?, Date?) in
        guard let path = paths.first else { return (nil, nil) }
        let date = (try? FileManager.default.attributesOfItem(atPath: path))?[.modificationDate] as? Date
        return (tail(path), date)
      }.value
      (selected.log, selected.logUpdated) = read
    }
  }

  @ToolbarContentBuilder private var actions: some ToolbarContent {
    ToolbarItemGroup {
      switch job.status {
      case .running:
        Button("Restart", systemImage: "arrow.triangle.2.circlepath") { Task { await store.perform(.restart, on: job) } }
          .help("Stop it and start it again")
        // One that is always on is started again by launchd at once, so stopping it means nothing
        if !job.schedules.contains(.keepAlive) {
          Button("Stop", systemImage: "stop.fill") { selected.confirmingStop = true }
            .help("Ask it to quit")
        }
      case .ok, .waiting, .failed, .stopped:
        Button("Run Now", systemImage: "play.fill") { Task { await store.perform(.start, on: job) } }
          .help("Start it now, without waiting for its time")
      case .notLoaded, .disabled:
        EmptyView()
      }
    }
  }
}

@MainActor
struct FileRow: View {
  let title: LocalizedStringKey
  let path: String

  var body: some View {
    LabeledContent(title) {
      HStack {
        Text(path).font(.callout.monospaced()).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
        Button("Show in Finder", systemImage: "magnifyingglass.circle") {
          NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
        .help("Show in Finder")
        .disabled(!FileManager.default.fileExists(atPath: path))
      }
    }
  }
}

// MARK: Pieces

@MainActor
struct StatusLabel: View {
  let status: Status

  var body: some View {
    // A symbol and words, never color alone
    switch status {
    case .failed(let code) where code < 0:
      Label("Killed (signal \(-code))", systemImage: "xmark.octagon.fill").foregroundStyle(.red)
    case .failed(let code):
      Label("Failed (exit \(code))", systemImage: "xmark.octagon.fill").foregroundStyle(.red)
    case .stopped:
      Label("Stopped", systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
    case .running:
      Label("Running", systemImage: "circle.fill").foregroundStyle(.green)
    case .ok:
      Label("Finished OK", systemImage: "checkmark.circle").foregroundStyle(.secondary)
    case .waiting:
      Label("Waiting", systemImage: "clock").foregroundStyle(.secondary)
    case .notLoaded:
      Label("Not Loaded", systemImage: "circle.dashed").foregroundStyle(.secondary)
    case .disabled:
      Label("Turned Off", systemImage: "nosign").foregroundStyle(.secondary)
    }
  }
}

@MainActor
struct OriginIcon: View {
  let origin: Origin

  var body: some View {
    if let url = appURL(origin) {
      Image(nsImage: NSWorkspace.shared.icon(forFile: url.path)).resizable()
    } else {
      Image(systemName: Source(origin).symbol).resizable().scaledToFit().foregroundStyle(.secondary)
    }
  }
}

func appURL(_ origin: Origin) -> URL? {
  guard case .app(let id) = origin else { return nil }
  if id.hasPrefix("/") { return FileManager.default.fileExists(atPath: id) ? URL(fileURLWithPath: id) : nil }
  return NSWorkspace.shared.urlForApplication(withBundleIdentifier: id)
}

func appName(_ origin: Origin) -> String? {
  appURL(origin).map { FileManager.default.displayName(atPath: $0.path).replacingOccurrences(of: ".app", with: "") }
}

func originName(_ origin: Origin) -> String {
  switch origin {
  case .nix: String(localized: "Nix (fleet or home-manager)")
  case .homebrew: "Homebrew"
  case .app(let id): appName(origin) ?? id
  case .unknown: String(localized: "Unknown")
  case .apple: "Apple"
  }
}

/// What the job's origin means for changing it
func note(_ job: Job) -> String? {
  switch job.origin {
  case .nix: String(localized: "Nix wrote this job: what you do here lasts until the next rebuild. To change it for good, change its Nix configuration.")
  case .unknown: String(localized: "No app or package manager claims this job. The program path is the best clue to what it is.")
  case .apple: String(localized: "Part of macOS.")
  default: nil
  }
}

func describe(_ schedules: [Schedule], domain: Domain) -> String {
  // Always on already starts it when loaded
  let shown = schedules.contains(.keepAlive) ? schedules.filter { $0 != .atLoad } : schedules
  let parts = shown.map { s -> String in
    switch s {
    case .keepAlive: String(localized: "Always on")
    case .interval(let seconds):
      switch seconds {
      case 60: String(localized: "Every minute")
      case 3600: String(localized: "Every hour")
      case 86400: String(localized: "Every day")
      case let s where s % 3600 == 0: String(localized: "Every \(s / 3600) hours")
      case let s where s % 60 == 0: String(localized: "Every \(s / 60) minutes")
      default: String(localized: "Every \(seconds) seconds")
      }
    case .calendar: String(localized: "At set times")
    case .atLoad: domain == .user ? String(localized: "At login") : String(localized: "At startup")
    case .watchPaths: String(localized: "When files change")
    case .onDemand: String(localized: "When needed")
    }
  }
  return ListFormatter.localizedString(byJoining: parts)
}
