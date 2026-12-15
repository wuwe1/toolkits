// osascript -l JavaScript paste.js <file>: send the file's text as one message from Skydive's
// composer, and print the outcome as JSON. Skydive offers no API for this; System Events drives
// its composer, so the terminal running skypipe needs Accessibility permission.
//
// Why not let Skydive paste for itself: the model's clicks pass through Skydive's own windows
// (modelPointerPassthrough in its binary), so its "paste into my composer" lands in the window
// underneath. Seen 2026-12-15: it pasted into Ghostty and overwrote the clipboard.
ObjC.import('AppKit')

const se = Application('System Events')

function find(el, pred, depth) {
  if (depth > 12) return null
  if (pred(el)) return el
  let kids = []
  try { kids = el.uiElements() } catch (e) {}
  for (const k of kids) {
    const r = find(k, pred, depth + 1)
    if (r) return r
  }
  return null
}

const hasRole = (role) => (e) => { try { return e.role() === role } catch (x) { return false } }

function composer() {
  if (se.processes.whose({ name: 'Skydive' }).length === 0) return { error: 'Skydive is not running' }
  const p = se.processes.byName('Skydive')
  const win = p.windows().find((w) => w.name() === 'Skydive Launcher')
  const area = win && find(win, hasRole('AXTextArea'), 0)
  if (!area) return { error: "Skydive's composer is not open: open it (click Skydive's bubble), then run again" }
  return { p, win, area }
}

function text(area) {
  try { const v = area.value(); return v == null ? '' : String(v) } catch (e) { return '' }
}

// Setting AXValue does not reach Skydive (SwiftUI keeps its own text), so the text goes in by
// paste, and only after the focus is checked to be in Skydive's composer
function focused(area) {
  const front = se.processes.whose({ frontmost: true })()[0]
  let f = false
  try { f = area.focused() } catch (e) {}
  return !!front && front.name() === 'Skydive' && f
}

function blocked(win) {
  // Shown on send when the text is over Skydive's limit; the text stays in the composer
  return !!find(win, (e) => {
    try { return e.role() === 'AXStaticText' && String(e.value()).startsWith('Shorten your request') } catch (x) { return false }
  }, 0)
}

// Every item and type on the pasteboard, so an image or a file copied before comes back too
function savePasteboard(pb) {
  const items = pb.pasteboardItems
  if (!items || items.isNil()) return []
  return items.js.map((item) => item.types.js.map((t) => [t, item.dataForType(t)]))
}

function restorePasteboard(pb, saved) {
  pb.clearContents
  if (saved.length === 0) return
  const items = saved.map((pairs) => {
    const item = $.NSPasteboardItem.alloc.init
    for (const [t, data] of pairs) if (data && !data.isNil()) item.setDataForType(data, t)
    return item
  })
  pb.writeObjects($(items))
}

// Check every 0.2 s until ok() or the time is up; Skydive can take over a second to show a paste
function waitFor(ok, seconds) {
  for (let t = 0; t < seconds; t += 0.2) {
    if (ok()) return true
    delay(0.2)
  }
  return ok()
}

function send(message) {
  const c = composer()
  if (c.error) return c
  const { p, win, area } = c
  if (text(area) !== '') return { error: 'the composer has an unsent draft: send or clear it, then run again' }

  const front = se.processes.whose({ frontmost: true })()[0]
  const pb = $.NSPasteboard.generalPasteboard
  const saved = savePasteboard(pb)
  try {
    pb.clearContents
    pb.setStringForType($(message), $.NSPasteboardTypeString)
    // Taking the focus sometimes misses on the first try (2026-12-15, right after a peek card opened)
    for (let i = 0; i < 3 && !focused(area); i++) {
      area.focused = true
      p.frontmost = true
      delay(0.4)
    }
    if (!focused(area)) return { error: "could not focus Skydive's composer; nothing was typed" }
    se.keystroke('v', { using: 'command down' })
    const pasted = Date.now()
    // A fixed 0.6 s wait gave up on pastes that arrived later and left them unsent (2026-12-15),
    // so wait for the text; the clipboard is restored only after, or Skydive may paste the old one
    if (!waitFor(() => text(area) !== '', 3)) return { error: 'the paste did not reach the composer within 3 s' }
    const pasteSeconds = (Date.now() - pasted) / 1000
    if (!focused(area)) return { error: 'the focus moved before sending; the text is left in the composer' }
    se.keyCode(36) // Return
    const sent = waitFor(() => text(composer().area || area) === '' || blocked(win), 3)
    if (blocked(win)) {
      return { error: `Skydive refused the message as too long (${Array.from(message).length} characters): it is left in the composer; clear it and run again with a lower --limit`, tooLong: true }
    }
    if (!sent) return { error: 'Return did not send within 3 s: the text is left in the composer' }
    return { sent: true, pasteSeconds }
  } finally {
    restorePasteboard(pb, saved)
    if (front && front.name() !== 'Skydive') {
      try { front.frontmost = true } catch (e) {}
    }
  }
}

function run(argv) {
  const message = $.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null)
  if (message.isNil()) return JSON.stringify({ error: `cannot read ${argv[0]}` })
  return JSON.stringify(send(message.js))
}
