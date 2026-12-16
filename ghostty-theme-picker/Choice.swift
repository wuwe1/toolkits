import Foundation

enum Mode: String, CaseIterable, Identifiable {
  case light, dark
  var id: String { rawValue }
}

struct Choice: Equatable {
  var light: String
  var dark: String

  subscript(mode: Mode) -> String {
    switch mode {
    case .light: light
    case .dark: dark
    }
  }

  func picking(_ name: String, for mode: Mode) -> Self {
    switch mode {
    case .light: Self(light: name, dark: dark)
    case .dark: Self(light: light, dark: name)
    }
  }

  var line: String { "theme = light:\(light),dark:\(dark)\n" }

  static func parse(_ text: String) -> Self? {
    for line in text.split(whereSeparator: \.isNewline) {
      let pair = line.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
      guard pair.count == 2, pair[0] == "theme", !pair[1].isEmpty else { continue }
      let value = pair[1]
      guard value.hasPrefix("light:") || value.hasPrefix("dark:") else {
        return Self(light: value, dark: value)
      }
      var choices: [Mode: String] = [:]
      for part in value.split(separator: ",") {
        let item = part.split(separator: ":", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
        guard item.count == 2, let mode = Mode(rawValue: item[0]), !item[1].isEmpty, choices[mode] == nil else {
          return nil
        }
        choices[mode] = item[1]
      }
      guard let light = choices[.light], let dark = choices[.dark] else { return nil }
      return Self(light: light, dark: dark)
    }
    return nil
  }
}
