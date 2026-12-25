# peek

Keep windows, videos, files, terminal panes and other machines in view, above everything, while something else has the screen. Made for
agents, which drive a browser behind other windows: the person sees what the agent sees without the
window coming forward. They gather in one stack at a screen edge, like Stage Manager's strip: the
front card full size, the others peeking out behind it. Your camera gets a circle of its own, for
screen recordings and talks.

```sh
peek list                       # the stack, the camera, and the windows and cameras that can be shown (JSON)
peek record <id> <seconds|-> <new.mov>  # record just this window on macOS 15+
peek window <query>             # mirror a window on top of the stack: its id, bundle id, app name, or part of a title
peek video <file|url>           # play a video on top of the stack
peek file <path>                # a file as Quick Look shows it (image, PDF, Markdown, ...), shown again when it changes
peek pane <herdr-pane>          # a herdr pane's screen, live, in Ghostty's font and colors (ids from herdr pane list)
peek pane <machine> <pane>      # the same on another machine, by its name in herdr machine list
peek screen <machine>           # a Windows machine's screen, live, by its name in ssh
peek front <id>                 # bring a card to the front
peek order <id>...              # put these cards first, in this order
peek fan [off]                  # spread the stack out, to show everything at once
peek camera [name|id]           # your camera in a circle; a name or id picks one, e.g. iPhone
peek close [id]                 # close a card, the camera (id camera), or everything

peek window Safari --at top-left --size 360
peek camera --at top-right --size 280
```

Commands print JSON once the card shows, or `{"error": ...}` on stderr. A window is found by its id,
then its bundle id, then its app's name in any language (`Finder` and `访达` both work), then part of
the app's name, then part of a title; on-screen and larger windows win ties. One process holds the
stack and the camera and leaves with the last of them.
`--at` is `top-left`, `top`, `top-right`, `bottom-left`, `bottom`, `bottom-right` (the default) or
`X,Y` (the top-left corner, in points from the screen's top-left); `--size` is the front card's
longer side in points (480 by default; for the camera, its diameter, 220).

Hover the stack and it spreads into a column; the front card stays where it is, the others line
up beyond it. Click a card to bring it to the front, × closes it. ⌥⇥ and ⌥⇧⇥, in any app, go
through the cards while there is more than one.
Piled up, drag the stack to move it; scroll, pinch or drag the grip at its inner corner to resize it. Double-click a window's card to
bring its app forward, a video's to pause or play, a file's to open it, a pane's to go to it in
herdr. Around the cards, clicks go through to what is
underneath. The camera: drag to move, scroll or pinch to resize, double-click to hide its ring, Esc closes it.
While it is open, ⌘⇧2 in any app takes a photo: the whole frame, not mirrored, saved where the system's screenshots go.
The circle blinks white when it is saved, red when it is not.

A screen is to look at, not to work on. Every machine stays connected, so switching waits for nothing.
When a connection goes, its last picture stays, faded, until the machine answers again.

A pane card reads `herdr pane read` four times a second while it is in front or spread out, every
two seconds as an edge behind, not at all when hidden; it closes when herdr no longer knows the
pane. A window behind others still shows; a minimized one does not. Mirroring uses ScreenCaptureKit and
needs Screen Recording for the terminal app; the camera needs Camera, which the first
`peek camera` asks for (System Settings > Privacy & Security).

## Install

macOS 14 or later.

```sh
nix profile install github:wuwe1/toolkits#peek
```

## Watch a Windows machine

`peek screen` needs ssh to it without a password, somebody logged in at its desktop, an NVIDIA card,
and ffmpeg 8.1 or later (for `gfxcapture`) with its DLLs in `%LOCALAPPDATA%\peek\bin`. Any build with
`gfxcapture` and `h264_nvenc` will do, e.g. `win64-gpl-shared` from
[BtbN](https://github.com/BtbN/FFmpeg-Builds/releases). Nothing else is installed and no port is opened: ffmpeg runs while
the card is there, and its pictures (1920 wide, up to 60 a second and 10 Mbit/s; next to nothing while the
screen stands still) come through ssh. The lock screen and administrator prompts cannot be captured.

## Record a window

Use a numeric ID from `peek list`. Run `peek record "$WINDOW_ID" 10 take.mov` to capture ten seconds. The window can be covered. Keep it open and on screen. Screen Recording permission is required. This command runs in its own process without opening a preview card or operating the app. The H.264 movie excludes audio, the pointer and other windows.

For scripts run `peek record "$WINDOW_ID" - take.mov` with stdin piped. Wait for a JSON line containing `started` (Unix seconds from the recording callback), `pid` and `window` before starting work. Send a newline or close stdin to stop. Wait for exit code zero and a final JSON line containing `file`. The destination must be new. The recorder finalizes a temporary movie before moving it into place.
