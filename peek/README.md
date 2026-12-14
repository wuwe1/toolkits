# peek

Keep a window, a video or your camera in a small panel above everything, so it stays in view while
something else has the screen. Made for agents, which drive a browser behind other windows: the
person sees what the agent sees without the window coming forward. The camera, in a circle, is for
screen recordings and talks: your face in the corner.

```sh
peek list                       # windows and cameras that can be shown, and the panels open now (JSON)
peek window <query>             # mirror a window: its id, or part of its app name or title
peek video <file|url>           # play a video
peek camera [name]              # your camera in a circle; a name picks one, e.g. iPhone
peek close [pid]                # close one panel, or all of them

peek camera --at top-right --size 280
peek window Safari --at 900,120  # top-left corner, in points from the screen's top-left
```

`window`, `video` and `camera` print the panel as JSON and return at once; the panel runs in its
own process. `--at` is `top-left`, `top`, `top-right`, `bottom-left`, `bottom`, `bottom-right`
(the default) or `X,Y`; `--size` is the width in points (480 by default; for the camera, its
diameter, 220).

In a panel: drag to move, scroll or pinch to resize, right-click > Close. Clicking a mirrored
window's panel brings that window's app forward; double-clicking the camera hides its ring, Esc
closes it. A window behind others still shows; a minimized one does not. Panels stay on every
Space; the camera stays above full-screen apps too, and never takes the focus.

Mirroring uses ScreenCaptureKit and needs Screen Recording for the terminal app; the camera needs
Camera, which the first `peek camera` asks for (System Settings > Privacy & Security).

## Install

macOS 14 or later.

```sh
nix profile install github:wuwe1/toolkits#peek
```
