# backstage

Every launchd job on this Mac in one window, as launchd and the plists state it: label, pid, last
exit code, what starts it, and the app or package manager it came from; the selected job's
`launchctl print` fields, plist keys, files and log in the inspector. Start, restart or stop a job;
a daemon asks for an administrator's password.

```sh
backstage        # opens Backstage.app
```

It reads `launchctl` and the plists in launchd's folders every five seconds while open. Apple's
own jobs are hidden until View → Show Apple's Jobs. macOS 14 or later.

## Icon

A stage curtain drawn back from what runs behind it: three jobs, each with the status dot the app
uses (green while running, gray when idle), so the icon shows what the window holds.

It is code, not a drawing file: `Icon/make-icon.swift` paints it with AppKit on a 1024-pixel
canvas, in layers from back to front:

1. The body on macOS's icon grid: an 824-point rounded square, corner radius 185, with a soft shadow
2. A graphite gradient, the depth of the stage
3. The jobs: a dot and a rounded bar per row, each row fainter than the one above
4. The drapes, Bézier curves from the top corners, in a dark red gradient with two folds each
5. The valance across the top, its lower edge five scallops
6. A faint white light over the upper half and a thin rim, as on glass

To change it, edit the numbers in `make-icon.swift` and run `Icon/make-icon.sh`, which renders it,
scales it to every size macOS asks for (16 to 512 points, at 1x and 2x) with `sips`, and packs
them into `Icon/AppIcon.icns` with `iconutil`.

- Not SF Symbols: Apple's license for them excludes app icons.
- `AppIcon.icns` is committed rather than built: `sips` and `iconutil` come with macOS, not with
  Nix, so the Nix build only copies it into the bundle.
- The first draft's curtain was bright and wide and drew the eye from the jobs; it was darkened and
  narrowed until the dots lead.
