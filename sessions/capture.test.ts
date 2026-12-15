import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { blobPath, capture, check, heartbeatFile, pieces, readLog, type Source } from './capture.ts'

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'capture-'))
  const root = path.join(dir, 'claude')
  mkdirSync(path.join(root, 'projects', 'p'), { recursive: true })
  const archive = path.join(dir, 'archive')
  const from: Source[] = [{ agent: 'claude', root, paths: ['projects', 'history.jsonl'] }]
  const run = () => capture(archive, 'm', from)
  const file = path.join(root, 'projects', 'p', 's.jsonl')
  // mtime is what tells a change apart, so each write moves it on
  let clock = 1_000_000
  const write = (f: string, s: string, append = false) => {
    ;(append ? appendFileSync : writeFileSync)(f, s)
    clock += 10
    utimesSync(f, clock, clock)
  }
  const content = (agent: string, rel: string) =>
    Buffer.concat(pieces(readLog(archive, 'm'), agent, rel).map((b) => readFileSync(blobPath(archive, b)))).toString()
  return { dir, root, archive, run, file, write, content, done: () => rmSync(dir, { recursive: true }) }
}

test('a new file is kept whole, an append keeps only the new bytes', () => {
  const t = setup()
  t.write(t.file, '{"a":1}\n')
  assert.equal(t.run().added, 1)
  t.write(t.file, '{"b":2}\n', true)
  const s = t.run()
  assert.equal(s.appended, 1)
  assert.equal(s.bytes, 8)
  const last = readLog(t.archive, 'm').at(-1)!
  assert.equal(last.op, 'appended')
  assert.equal(readFileSync(blobPath(t.archive, last.blob!), 'utf8'), '{"b":2}\n')
  assert.equal(t.content('claude', 'projects/p/s.jsonl'), '{"a":1}\n{"b":2}\n')
  assert.deepEqual(check(t.archive, 'm').broken, [])
  t.done()
})

test('a file whose earlier bytes changed is kept whole again, and the old version stays', () => {
  const t = setup()
  t.write(t.file, 'one\ntwo\n')
  t.run()
  const first = readLog(t.archive, 'm')[0]!.blob!
  t.write(t.file, 'ONE\ntwo\nthree\n')
  assert.equal(t.run().rewritten, 1)
  assert.equal(t.content('claude', 'projects/p/s.jsonl'), 'ONE\ntwo\nthree\n')
  assert.equal(readFileSync(blobPath(t.archive, first), 'utf8'), 'one\ntwo\n')
  t.done()
})

test('a file that is gone is logged as removed and its bytes stay', () => {
  const t = setup()
  t.write(t.file, 'kept\n')
  t.run()
  const blob = readLog(t.archive, 'm')[0]!.blob!
  rmSync(t.file)
  assert.equal(t.run().removed, 1)
  assert.equal(readFileSync(blobPath(t.archive, blob), 'utf8'), 'kept\n')
  assert.equal(t.run().removed, 0, 'removed once, not on every run')
  t.done()
})

test('nothing is read or logged when size and mtime have not moved', () => {
  const t = setup()
  t.write(t.file, 'x\n')
  t.run()
  const s = t.run()
  assert.equal(s.unchanged, 1)
  assert.equal(readLog(t.archive, 'm').length, 1)
  t.done()
})

test('a newer mtime over the same bytes stores nothing', () => {
  const t = setup()
  t.write(t.file, 'x\n')
  t.run()
  t.write(t.file, 'x\n')
  const s = t.run()
  assert.equal(s.touched, 1)
  assert.equal(s.bytes, 0)
  t.done()
})

test('the same bytes in two files are stored once', () => {
  const t = setup()
  t.write(t.file, 'same\n')
  t.write(path.join(t.root, 'history.jsonl'), 'same\n')
  t.run()
  const [a, b] = readLog(t.archive, 'm')
  assert.equal(a!.blob, b!.blob)
  t.done()
})

test('a source whose root is missing records nothing as removed', () => {
  const t = setup()
  t.write(t.file, 'x\n')
  t.run()
  rmSync(t.root, { recursive: true })
  assert.equal(t.run().removed, 0)
  t.done()
})

test('check finds a blob that no longer matches the log', () => {
  const t = setup()
  t.write(t.file, 'x\n')
  t.run()
  writeFileSync(blobPath(t.archive, readLog(t.archive, 'm')[0]!.blob!), 'y\n')
  assert.deepEqual(check(t.archive, 'm').broken, ['claude:projects/p/s.jsonl'])
  t.done()
})

test('a run that finishes leaves a heartbeat, one that fails does not', () => {
  const t = setup()
  t.write(t.file, 'x\n')
  t.run()
  const beat = heartbeatFile(t.archive, 'm')
  assert.ok(existsSync(beat))
  rmSync(beat)
  t.write(t.file, 'y\n', true)
  chmodSync(t.file, 0o000)
  assert.throws(() => t.run())
  assert.equal(existsSync(beat), false, 'a failed run must not look alive')
  chmodSync(t.file, 0o600)
  t.done()
})
