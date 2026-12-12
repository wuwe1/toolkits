# porthole

Your camera in a floating circle, above every window. For screen recordings
and talks on macOS: start it from the terminal, record your screen, and your
face is in the corner.

```sh
porthole                      # bottom-right, 220 pt
porthole --at top-right --size 280
porthole --at 900,120          # top-left corner of the circle, points from the screen's top-left
porthole --camera iPhone      # a Continuity Camera or any camera whose name holds "iPhone"
porthole --list               # the cameras it can see
```

In the circle: drag to move, scroll or pinch to resize, double-click to hide
the ring, Esc or right-click > Quit to quit (or Ctrl-C in the terminal).
`porthole --help` lists every option.

It has no Dock icon and never takes the focus. It stays above full-screen apps
and on every Space.

## Install

macOS 14 or later.

```sh
nix profile install 'github:wuwe1/toolkits?dir=porthole'
```

Or with Swift 5.10 or later (Xcode or the Command Line Tools): `swift build -c release` in this
directory, then put `.build/release/porthole` on your PATH.

The first run asks for camera access for your terminal app. If you said no,
allow it in System Settings > Privacy & Security > Camera.

## License

MIT
