// sky-in: send text into a running Skydive session, as the next thing the user says.
// `<command> | sky-in` sends the command's output; `sky-in <file>...` sends files.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { defaultLimit, messages } from './message.ts'

const usage = `usage: <command> | sky-in [--label NAME] [--limit N]
       sky-in [--limit N] <file>...

Sends the text to Skydive's composer and presses Return, one message per piece of at most N
characters (default ${defaultLimit}, or SKY_IN_LIMIT). Each piece starts with [sky-in: NAME].
Skydive's composer must be open and empty.`

function fail(error: string, code = 1): never {
  process.stderr.write(JSON.stringify({ error }) + '\n')
  process.exit(code)
}

const { values, positionals } = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: { label: { type: 'string' }, limit: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    })
  } catch (e) {
    fail(`${(e as Error).message}\n${usage}`, 2)
  }
})()
if (values.help) {
  process.stdout.write(usage + '\n')
  process.exit(0)
}
if (positionals.length === 0 && process.stdin.isTTY) fail(`no input\n${usage}`, 2)

const limit = Number(values.limit ?? process.env['SKY_IN_LIMIT'] ?? defaultLimit)
if (!Number.isInteger(limit) || limit < 1) fail(`--limit must be a whole number, got ${values.limit}`, 2)

const inputs =
  positionals.length === 0
    ? [{ label: values.label ?? 'stdin', text: readFileSync(0, 'utf8') }]
    : positionals.map((f) => ({ label: values.label ?? f, text: readFileSync(f, 'utf8') }))

let all: string[]
try {
  all = inputs.flatMap((i) => messages(i.text, i.label, limit))
} catch (e) {
  fail((e as Error).message)
}

const paste = path.join(import.meta.dirname, 'paste.js')
const dir = mkdtempSync(path.join(tmpdir(), 'sky-in-'))
// How long Skydive took to show the slowest paste, to tell whether paste.js waits long enough
let slowestPaste = 0
try {
  for (const [i, m] of all.entries()) {
    const file = path.join(dir, 'message.txt')
    writeFileSync(file, m)
    const out = JSON.parse(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', paste, file], { encoding: 'utf8' }))
    if (out.error) fail(i === 0 ? out.error : `${out.error} (after ${i} of ${all.length} messages were sent)`)
    slowestPaste = Math.max(slowestPaste, out.pasteSeconds ?? 0)
    // Let Skydive take one message before the next arrives
    if (i < all.length - 1) execFileSync('/bin/sleep', ['1.5'])
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
process.stdout.write(JSON.stringify({ sent: all.length, slowestPasteSeconds: slowestPaste }) + '\n')
