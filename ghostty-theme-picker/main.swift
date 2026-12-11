// ghostty-theme-picker: pick Ghostty's theme for light and for dark mode from the themes it ships,
// and see each one at once.
//
// The theme is the line `theme = light:A,dark:B` in ~/.config/ghostty/theme, which Ghostty's config
// includes with `config-file = ?theme`. Picking writes that line, where the file links to if it is a
// link, and sends Ghostty SIGUSR2, on which it reloads its config.
import AppKit
import SwiftUI

let ghostty = "com.mitchellh.ghostty"
let link = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(".config/ghostty/theme")

enum Mode: String, CaseIterable, Identifiable {
  case light, dark
  var id: String { rawValue }
}

struct Theme: Identifiable {
  let name: String
  let background: Color
  let foreground: Color
  let palette: [Color]
  let mode: Mode
  var id: String { name }
}

func rgb(_ s: String) -> (Double, Double, Double)? {
  let hex = s.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "#", with: "")
  guard hex.count == 6, let v = Int(hex, radix: 16) else { return nil }
  return (Double(v >> 16 & 0xff) / 255, Double(v >> 8 & 0xff) / 255, Double(v & 0xff) / 255)
}

func color(_ c: (Double, Double, Double)) -> Color { Color(red: c.0, green: c.1, blue: c.2) }

// A theme file is Ghostty config: background, foreground, and palette = N=#rrggbb
func parseTheme(_ url: URL) -> Theme? {
  guard let text = try? String(contentsOf: url, encoding: .utf8) else { return nil }
  var bg: (Double, Double, Double)?
  var fg: (Double, Double, Double)?
  var palette = [Int: Color]()
  for line in text.split(separator: "\n") {
    let kv = line.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
    guard kv.count == 2 else { continue }
    switch kv[0] {
    case "background": bg = rgb(kv[1])
    case "foreground": fg = rgb(kv[1])
    case "palette":
      let p = kv[1].split(separator: "=", maxSplits: 1).map(String.init)
      if p.count == 2, let n = Int(p[0]), let c = rgb(p[1]) { palette[n] = color(c) }
    default: break
    }
  }
  guard let bg, let fg else { return nil }
  let luminance = 0.2126 * bg.0 + 0.7152 * bg.1 + 0.0722 * bg.2
  return Theme(
    name: url.lastPathComponent, background: color(bg), foreground: color(fg),
    palette: (0..<16).compactMap { palette[$0] }, mode: luminance < 0.5 ? .dark : .light)
}

// The themes Ghostty ships, and the person's own in ~/.config/ghostty/themes, which win by name
func loadThemes() -> [Theme] {
  var dirs = [URL]()
  if let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: ghostty) {
    dirs.append(app.appendingPathComponent("Contents/Resources/ghostty/themes"))
  }
  dirs.append(link.deletingLastPathComponent().appendingPathComponent("themes"))
  var byName = [String: Theme]()
  for dir in dirs {
    let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
    for f in files { if let t = parseTheme(f) { byName[t.name] = t } }
  }
  return byName.values.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
}

// theme = light:A,dark:B, or theme = A for both
func readChoice() throws -> [Mode: String] {
  let text = try String(contentsOf: link, encoding: .utf8)
  guard let line = text.split(separator: "\n").first(where: { $0.hasPrefix("theme") }),
    let value = line.split(separator: "=", maxSplits: 1).last?.trimmingCharacters(in: .whitespaces)
  else { return [:] }
  var choice = [Mode: String]()
  for part in value.split(separator: ",") {
    let kv = part.split(separator: ":", maxSplits: 1).map(String.init)
    if kv.count == 2, let mode = Mode(rawValue: kv[0]) { choice[mode] = kv[1] } else {
      choice = [.light: value, .dark: value]
    }
  }
  return choice
}

// Written where the link points, so the link stays and the repo's file changes
func write(_ choice: [Mode: String]) throws {
  let line = "theme = light:\(choice[.light] ?? ""),dark:\(choice[.dark] ?? "")\n"
  try line.write(to: link.resolvingSymlinksInPath(), atomically: true, encoding: .utf8)
  for app in NSRunningApplication.runningApplications(withBundleIdentifier: ghostty) {
    kill(app.processIdentifier, SIGUSR2)
  }
}

struct Swatch: View {
  let theme: Theme
  var body: some View {
    HStack(spacing: 8) {
      Text("Aa")
        .font(.system(size: 12, weight: .semibold, design: .monospaced))
        .foregroundStyle(theme.foreground)
        .frame(width: 34, height: 22)
        .background(theme.background, in: RoundedRectangle(cornerRadius: 4))
        .overlay(RoundedRectangle(cornerRadius: 4).stroke(.separator))
      HStack(spacing: 2) {
        ForEach(Array(theme.palette.prefix(8).enumerated()), id: \.offset) { _, c in
          RoundedRectangle(cornerRadius: 2).fill(c).frame(width: 10, height: 18)
        }
      }
      .padding(2)
      .background(theme.background, in: RoundedRectangle(cornerRadius: 4))
      Text(theme.name)
    }
  }
}

// Not @State: the SDK in nixpkgs makes it a macro, whose plugin comes only with Xcode
final class Model: ObservableObject {
  let themes = loadThemes()
  @Published var choice: [Mode: String] = [:]
  @Published var mode: Mode = systemMode()
  @Published var query = ""
  @Published var all = false
  @Published var problem: String?

  init() {
    do { choice = try readChoice() } catch {
      problem = "\(link.path): \(error.localizedDescription) (include it in Ghostty's config: config-file = ?theme)"
    }
  }

  var shown: [Theme] {
    themes.filter {
      (all || $0.mode == mode || $0.name == choice[mode])
        && (query.isEmpty || $0.name.localizedCaseInsensitiveContains(query))
    }
  }

  func pick(_ name: String?) {
    guard let name, name != choice[mode] else { return }
    choice[mode] = name
    do { try write(choice); problem = nil } catch { problem = error.localizedDescription }
  }

  var status: String {
    let showing = systemMode()
    let note = mode == showing ? "" : " · Ghostty shows the \(showing.rawValue) theme now"
    return "light: \(choice[.light] ?? "-") · dark: \(choice[.dark] ?? "-")\(note)"
  }
}

// Read before NSApp is up, as the model is made with the app
func systemMode() -> Mode {
  UserDefaults.standard.string(forKey: "AppleInterfaceStyle") == "Dark" ? .dark : .light
}

struct PickerView: View {
  @ObservedObject var m: Model

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Picker("", selection: $m.mode) {
          ForEach(Mode.allCases) { Text($0.rawValue.capitalized).tag($0) }
        }
        .pickerStyle(.segmented)
        .fixedSize()
        TextField("Search", text: $m.query).textFieldStyle(.roundedBorder)
        Toggle("All themes", isOn: $m.all)
      }
      .padding(10)
      ScrollViewReader { proxy in
        List(m.shown, selection: Binding(get: { m.choice[m.mode] }, set: m.pick)) {
          Swatch(theme: $0).tag($0.name)
        }
        .onAppear { proxy.scrollTo(m.choice[m.mode], anchor: .center) }
        .onChange(of: m.mode) { proxy.scrollTo(m.choice[m.mode], anchor: .center) }
      }
      Text(m.problem ?? m.status)
        .font(.caption)
        .foregroundStyle(m.problem == nil ? Color.secondary : Color.red)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(8)
    }
    .frame(minWidth: 460, minHeight: 560)
  }
}

final class Delegate: NSObject, NSApplicationDelegate {
  // Started from a terminal, not as an app bundle: come forward like one
  func applicationDidFinishLaunching(_: Notification) {
    NSApp.setActivationPolicy(.regular)
    NSApp.activate(ignoringOtherApps: true)
  }
  func applicationShouldTerminateAfterLastWindowClosed(_: NSApplication) -> Bool { true }
}

@main
struct GhosttyTheme: App {
  @NSApplicationDelegateAdaptor(Delegate.self) var delegate
  let model = Model()
  var body: some Scene {
    WindowGroup("Ghostty theme") { PickerView(m: model) }
  }
}
