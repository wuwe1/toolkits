import CoreGraphics
import Foundation

// Stands in for the person at the Mac. `pointer` prints where the pointer is; `nudge` moves it to
// where it already is, which the HID state counts as input from someone other than macctl.
guard let location = CGEvent(source: nil)?.location else { exit(1) }
if CommandLine.arguments.dropFirst().first == "nudge" {
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: location, mouseButton: .left)?
    .post(tap: .cghidEventTap)
  usleep(20000)
} else {
  print(Int(location.x), Int(location.y))
}
