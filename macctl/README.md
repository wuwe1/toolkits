# macctl

A small local macOS driver for scripts. It targets one already running app by bundle ID and optionally PID. Use a trusted terminal with Accessibility access in an interactive login session. No server, screenshot, OCR or model is required.

From the toolkits root, build with `nix build "path:$PWD#macctl" -o result-macctl`. Inspect a running TextEdit instance with an open document.

```sh
result-macctl/bin/macctl com.apple.TextEdit status
result-macctl/bin/macctl com.apple.TextEdit tree
```

Use the same process for a sequence. The example brings TextEdit forward, binds to its current main window and inspects it.

```sh
result-macctl/bin/macctl com.apple.TextEdit <<'EOF_JSON'
{"op":"activate"}
{"op":"pin"}
{"op":"tree"}
EOF_JSON
```

## Protocol

`macctl windows` lists every app's windows at the normal level, front to back: CG window ID, PID, bundle ID, app name, title, frame in screen points and whether it is on screen. Off screen (minimized, hidden or on another Space) it lists only titled windows, since apps keep many untitled helpers there. Titles need Screen Recording; `titles` says whether they could be read.

`macctl BUNDLE launch [/path/App.app]` opens the app unless it already runs, without bringing it forward, and waits until it has finished launching; it reports the PID and whether it launched it. LaunchServices finds the app by bundle ID, but not one in a temporary folder: name its path then, and its bundle ID must match. `quit`, as a verb or an op with an optional `"timeout"` (default 10 s), asks the app to quit as Cmd+Q does and waits for it to exit; an app that asks to save or refuses gives `quit_refused` and keeps running.

`macctl BUNDLE [--pid N] [status|tree|activate|quit]`. Without a verb, write one JSON object per line to stdin. Read one `{"ok":true,"result":{...}}` per request. The first error returns `{"ok":false,"error":"code"}` and exits 1. EOF closes the session. Do not feed untrusted input directly to this program.

| op | Arguments | Behavior |
|---|---|---|
| status | | PID, frontmost and Accessibility flags, main, focused and all window frames |
| activate | | Explicitly bring the target forward |
| pin | | Require the same main window, focus and frame on subsequent input |
| tree | | Main window AX roles, identifiers, titles, frames, values and enabled flags in depth-first order, up to 2,000 nodes and depth 64; a text value past 200 characters is cut, with `valueLength` |
| get | `"match":{"identifier":"name"}` | One element's role, subrole, title, identifier, description, frame, value, enabled, selected, focused and actions, each when the element has it |
| wait | `"match":{...}`, `"until":"present"` or `"absent"`, or `"field":"value","equals":"Done"`; `"timeout":5` (up to 60) | Polls every 0.1 s for exactly one match, none, or one whose `get` field equals the value; returns seconds `waited`, or `wait_timeout` |
| press, focus | `"match":{"role":"AXButton","title":"Save"}` | Exact unique AX match on role, identifier or title, combined with AND |
| press | optional `"action":"AXIncrement"` | Another AX action instead of AXPress: AXShowMenu, AXIncrement, AXDecrement, AXRaise, AXConfirm or AXCancel, if the element lists it (`get` shows `actions`); returns the value read back |
| window | one of `"move":[x,y]`, `"size":[w,h]`, `"minimize":true` or `false`, `"close":true`; optional `"title":"Name"` | The main window, or the app's one window with that title, through AX, in screen points from the top left; confirmed from the window server's frame. Needs no front |
| menu | `"path":["File","Export…"]` | Press a menu bar item by its exact titles, without opening the menus; `menu_disabled` if the app has it disabled. The application menu's title is the app's name |
| key | `"key":"cmd+shift+s"`, optional `"restore":true` | Physical US keys: letters, digits, ``- = [ ] \ ; ' , . / ` ``, f1–f12, arrows, home, end, pageup, pagedown, enter, tab, escape, space, delete, forwarddelete; cmd/ctrl/opt/shift |
| click, drag | `"at":[40,80]`, also `"to":[50,120]` for drag, optional `"restore":true` and `"idle":3` | Points from top left of main window, including title bar; `"px"` and `"toPx"` take pixels of a capture instead |
| click | optional `"button":"right"`, `"count":2` (up to 3), `"hold":1.5` (seconds, up to 10) | Right click, double or triple click, long press |
| scroll | `"at":[40,80]` or `"px"`, `"dx":0`, `"dy":120`, optional `"restore":true` | Wheel events in pixels at that point, down and right positive, in steps of 40 |
| scroll | `"match":{"role":"AXScrollArea"}`, `"fraction":0.5`, optional `"axis":"horizontal"` | Set the scroll area's scroll bar through AX, 0 at the top or left, 1 at the end, and read it back; no pointer |
| paste | `"text":"hello"` or `"files":["/absolute/path"]`, optional `"restore":true` | Temporarily put text or file URLs on the pasteboard and press Cmd+V |
| type | `"text":"你好 👋"`, optional `"restore":true` | Unicode text on key events to the PID, not through the pasteboard or the input source; no control characters, and no single character over the 20 UTF-16 units an event carries |
| copy | | Cmd+C, returning copied flag, item count, text and file paths |
| capture | `"path":"/absolute/shot.png"` | PNG of the main window, covered or not, without shadow or pointer; returns CG window ID, pixel size and scale |

Actions require the target in front. Supply `"requireWindow":{"x":0,"y":20,"width":400,"height":300}` with an input operation to require that exact window frame to exist, for example before pressing Return inside a search panel. Read the actual frame from status. The guard checks presence, not the meaning of a panel.

Capture needs Screen Recording and uses ScreenCaptureKit, since the CG window capture call is obsolete from macOS 15. The image is at the window's display scale, so its pixels divided by `scale` are the points `at` takes; `px` does that division with the scale of the display the window is on when the click happens. When a process that used ScreenCaptureKit exits, macOS may stop the ScreenCaptureKit streams of other processes of the same app, the terminal: peek's mirrors have gone dark that way. The background session captures its window too.

AX takes a window change at once and reports the new frame while the window server is still animating, so a second change sent right after starts from a frame in passing. `window` therefore waits, up to 2 s, until the window server shows the requested frame (or the window off screen, back, or gone) and fails with `window_unconfirmed` or `close_unconfirmed` otherwise, for example when an app keeps a minimum size or asks to save first. Moving the pinned window updates the pin.

## Borrowing the front

Some windows take only real pointer events while their app is in front. iPhone Mirroring is one: a pointer event posted to its process arrives and does nothing. With `"restore":true`, `click`, `drag`, `scroll`, `key`, `paste` and `type` bring the app forward for the input alone, then put back the pointer and the app that was in front, even after a failed check. The reply says whether the app was brought forward (`borrowed`) and whether the previous app is in front again (`frontRestored`).

```sh
echo '{"op":"click","at":[174,650],"restore":true}' | macctl com.apple.ScreenContinuity
```

For about half a second the target has the keyboard focus and the pointer: a key or a click from the person in that time goes to it. The pointer goes back to where it was when the input began, so a move during that time is undone. The previous app gets the front back, not necessarily the same window or field.

While the app in front has a password field focused, macOS does not let the target come forward, and the borrow fails with `focus_lost` having sent nothing.

So a borrow first asks the HID state when the person last moved or clicked the pointer, scrolled or pressed a key, and refuses with `user_active` if that was less than `idle` seconds ago (default 3, enough for an ordinary pause in typing; 0 skips the check). The reply reports it as `personIdle`. macctl's own pointer events count in that state too; a counter that has not moved since macctl's own input in the same session keeps the time seen before it, so a sequence does not refuse itself. Input from the person during macctl's own input is taken for macctl's, and a separate macctl process does not know the previous one's input.

## Boundaries

Prefer a unique AX match. Custom controls may expose very little. Keyboard events target the PID. Pointer events and the pasteboard are shared with the desktop. Avoid concurrent input, overlays and clipboard managers during a sequence. Clipboard operations snapshot all readable representations up to 64 MiB and attempt restoration if the change count still matches. A concurrent copy during Cmd+C cannot reliably be distinguished from the requested copy. Window checks and input delivery are separate operations. A successful event cannot guarantee the app accepted it. `key`, `type` and `paste` (and `copy`, which presses Cmd+C) refuse with `secure_field` while the target's focused element is a password field, as `compose` does, also between the chunks of a `type`; move the focus with `focus` or a click first. A key is the physical key: the character it types depends on the current input source (`type` does not), and Cocoa text binds some keys to commands (Home scrolls rather than moving the caret, F5 completes a word). Validate results in the caller. Treat tree titles, values and copied data as private. A secure text field's value is never read.

Run `macctl/Tests/smoke.sh result-macctl/bin/macctl` on a Mac with Xcode. This interactive test opens a temporary AppKit window, checks control selection, paste/copy, clipboard text restoration and error handling, then closes the fixture.

## Background windows

Use `macctl windows` to get a window's numeric ID and bundle ID. The window may be covered. Keep it on the current Space, with a different app in front. This mode needs both Accessibility and Screen Recording permission to match the CG window to exactly one AX window by owner, title and frame.

```sh
macctl com.apple.iWork.Numbers --background "$WINDOW_ID" <<'JSON'
{"op":"status"}
{"op":"select","cell":"B5"}
{"op":"scroll","fraction":0.5}
JSON
```

The background session accepts only `status`, `tree`, `get`, `wait`, `capture`, `press`, `compose`, `clear`, `select` and `scroll`. Use the normal exact `match` for `press`; only AXPress, since other actions may bring the window forward. `scroll` with a `match` sets any scroll area's scroll bar, as in the foreground. Without one, select and vertical scroll require a single table on the active Numbers sheet. Use A through Z and one-based row numbers including headers. Scroll to a visible row before selecting. Selection and scroll results are read back. A press reports AX acceptance only. Check the resulting state before repeating an action.

Action replies include `sent` and `confirmed` in Unix seconds and sampled pointer displacement in points. Selection and press include the center as `xRatio` and `yRatio` measured from the top left of the window. The driver never activates the app or sends pointer or keyboard events in this mode. Apps can still activate themselves. Changes to the foreground focus or target window detected at action boundaries stop the session. Already applied actions remain in effect.

Run `bash macctl/Tests/smoke.sh result-macctl/bin/macctl --background` to exercise the background fixture without clipboard or keyboard input.

### Editors and navigation

Append `--allow-focus-change` after `--background WINDOW_ID` to work in other apps during a run. This mode skips inspection of the foreground app's focused control. Both modes still stop if the target app comes to the front at a check, disappears or changes its window geometry. A newly opened window may activate its app. Prepare the window before recording.

```jsonl
{"op":"compose","match":{"role":"AXTextArea","title":"随心输入"},"text":"请保留评论原文。","ready":{"role":"AXButton","title":"发送"}}
{"op":"clear","match":{"role":"AXTextArea","title":"随心输入"},"text":"请保留评论原文。","ready":{"role":"AXButton","title":"发送"}}
```

Compose requires an empty text area or text field and a missing or disabled readiness button. Clear requires the exact existing draft and an enabled button. Both verify the resulting field value and button state. Neither submits. Check for a partially applied edit after an error. Use a dedicated, empty composer without file chips or formatted content that AX may omit.

When titles repeat, set `within` to the unique ancestor to search. If a press is expected to rename the window, set `expectTitle` to the exact new title. The owner, ID, frame and AX window must still match. A failed check does not undo a press.

```jsonl
{"op":"press","within":{"role":"AXList","title":"Project chats"},"match":{"role":"AXButton","title":"Review"},"expectTitle":"Review"}
```
