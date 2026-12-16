import Foundation

let choice = Choice(light: "New Day", dark: "Moon")
precondition(Choice.parse("theme = Moon") == Choice(light: "Moon", dark: "Moon"))
precondition(Choice.parse("theme-extra=wrong\n theme = dark:Moon, light:New Day") == choice)
precondition(Choice.parse(choice.line) == choice)
precondition(choice.picking("New", for: .light).dark == choice.dark)
precondition(choice.picking("Dusk", for: .dark).light == choice.light)
precondition(Choice.parse("theme = light:Only") == nil)
precondition(Choice.parse("theme = light:,dark:Something") == nil)
precondition(Choice.parse("theme = ") == nil)
print("ghostty-theme-picker: all passed")
