# peek

Keep a window or a video in a small panel above everything, so it stays in view while something
else has the screen. Made for agents, which drive a browser behind other windows: the person sees
what the agent sees without the window coming forward.

```sh
peek list              # windows that can be shown, and the panels open now (JSON)
peek window <query>    # mirror a window: its id, or part of its app name or title
peek video <file|url>  # play a video
peek close [pid]       # close one panel, or all of them
```

`window` and `video` print the panel as JSON and return at once; the panel runs in its own process.
Clicking a mirrored window's panel brings that window's app forward. A window behind others still
shows; a minimized one does not.

Mirroring uses ScreenCaptureKit and needs Screen Recording for the terminal app (System Settings >
Privacy & Security).

## Install

```sh
nix profile install 'github:wuwe1/toolkits?dir=peek'
```
