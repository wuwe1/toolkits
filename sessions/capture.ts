// sessions capture: every agent's session files, kept for good. The agents delete and rewrite their
// own (Claude Code after cleanupPeriodDays, Codex compresses rollouts after 7 days and migrates
// their format), so the archive keeps the bytes as they were seen and an append-only log of what
// happened to each file; anything else (an index, a viewer) is rebuilt from the two.
//
//   <archive>/blobs/ab/cdef…    content-addressed by sha256, never changed or removed
//   <archive>/heartbeat/<machine>
//                              rewritten at the end of every run that finished, so its age says
//                              how long capture has not worked, whatever stopped it
//   <archive>/log/<machine>.ndjson
//                              one line per change: added, appended (only the new bytes are
//                              stored), rewritten, touched or removed; one file per machine, so
//                              archives from several machines merge without conflict
//
// A file is read only when its size or mtime moved, and an append stores just its tail, so running
// it every few minutes costs little.
import { createHash, type Hash } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { homedir, hostname } from 'node:os'
import path from 'node:path'

import { fail, print } from './out.ts'

export interface Source {
  agent: string
  root: string
  // Files or directories under root. A list of what to keep, not of what to skip: .claude holds
  // credentials and session keys beside the transcripts.
  paths: string[]
}

export function sources(home: string): Source[] {
  return [
    {
      agent: 'claude',
      root: path.join(home, '.claude'),
      paths: ['projects', 'history.jsonl', 'file-history', 'plans', 'paste-cache', 'uploads'],
    },
    {
      agent: 'codex',
      root: path.join(home, '.codex'),
      paths: ['sessions', 'archived_sessions', 'history.jsonl', 'session_index.jsonl', 'generated_images'],
    },
    { agent: 'pi', root: path.join(home, '.pi'), paths: ['agent/sessions'] },
  ]
}

export type Op = 'added' | 'appended' | 'rewritten' | 'touched' | 'removed'

export interface Event {
  at: string
  agent: string
  path: string // relative to the source's root
  op: Op
  size?: number
  mtime?: number
  sha256?: string // of the whole file after this change
  blob?: string // sha256 of the stored bytes: the whole file, or for appended the bytes from `from`
  from?: number
}

interface Known {
  size: number
  mtime: number
  sha256: string
}

const key = (agent: string, file: string) => `${agent}\0${file}`

export function logFile(archive: string, machine: string): string {
  return path.join(archive, 'log', `${machine}.ndjson`)
}

export function heartbeatFile(archive: string, machine: string): string {
  return path.join(archive, 'heartbeat', machine)
}

export function readLog(archive: string, machine: string): Event[] {
  const file = logFile(archive, machine)
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Event)
}

// What the archive last saw of each file still present: the log replayed
export function replay(events: Event[]): Map<string, Known> {
  const known = new Map<string, Known>()
  for (const e of events) {
    if (e.op === 'removed') known.delete(key(e.agent, e.path))
    else known.set(key(e.agent, e.path), { size: e.size!, mtime: e.mtime!, sha256: e.sha256! })
  }
  return known
}

export function blobPath(archive: string, sha256: string): string {
  return path.join(archive, 'blobs', sha256.slice(0, 2), sha256.slice(2))
}

// The stored pieces a file's content is made of, oldest first, as of its last event
export function pieces(events: Event[], agent: string, file: string): string[] {
  let blobs: string[] = []
  for (const e of events) {
    if (e.agent !== agent || e.path !== file) continue
    if (e.op === 'added' || e.op === 'rewritten') blobs = [e.blob!]
    else if (e.op === 'appended') blobs.push(e.blob!)
    else if (e.op === 'removed') blobs = []
  }
  return blobs
}

const chunk = 4 * 2 ** 20

function hashRange(fd: number, end: number, hash: Hash, buf: Buffer): void {
  for (let pos = 0; pos < end; ) {
    const n = readSync(fd, buf, 0, Math.min(buf.length, end - pos), pos)
    if (n === 0) throw new Error('file shrank while it was read')
    hash.update(buf.subarray(0, n))
    pos += n
  }
}

// Stores bytes [start, end) as a blob, adding them to `whole` too; returns the blob's sha256
function storeRange(archive: string, fd: number, start: number, end: number, whole: Hash, buf: Buffer): string {
  const tmpDir = path.join(archive, 'tmp')
  mkdirSync(tmpDir, { recursive: true, mode: 0o700 })
  const tmp = path.join(tmpDir, `${process.pid}-${Date.now()}`)
  const out = openSync(tmp, 'w', 0o600)
  const piece = createHash('sha256')
  try {
    for (let pos = start; pos < end; ) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, end - pos), pos)
      if (n === 0) throw new Error('file shrank while it was read')
      const bytes = buf.subarray(0, n)
      piece.update(bytes)
      whole.update(bytes)
      writeSync(out, bytes)
      pos += n
    }
  } finally {
    closeSync(out)
  }
  const sha256 = piece.digest('hex')
  const dest = blobPath(archive, sha256)
  if (existsSync(dest)) rmSync(tmp)
  else {
    mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 })
    renameSync(tmp, dest)
  }
  return sha256
}

function* walk(dir: string, rel: string): Generator<string> {
  const st = lstatSync(path.join(dir, rel), { throwIfNoEntry: false })
  if (!st) return
  if (st.isFile()) yield rel
  else if (st.isDirectory()) {
    for (const name of readdirSync(path.join(dir, rel)).sort()) yield* walk(dir, path.join(rel, name))
  }
}

export interface Summary {
  machine: string
  added: number
  appended: number
  rewritten: number
  touched: number
  removed: number
  unchanged: number
  bytes: number // stored by this run
}

export function capture(archive: string, machine: string, from: Source[], now = () => new Date()): Summary {
  mkdirSync(path.join(archive, 'log'), { recursive: true, mode: 0o700 })
  // Pieces a run that died left behind; their files are read again, as nothing logged them
  rmSync(path.join(archive, 'tmp'), { recursive: true, force: true })
  const log = logFile(archive, machine)
  const known = replay(readLog(archive, machine))
  const summary: Summary = { machine, added: 0, appended: 0, rewritten: 0, touched: 0, removed: 0, unchanged: 0, bytes: 0 }
  const record = (e: Omit<Event, 'at'>) => {
    appendFileSync(log, JSON.stringify({ at: now().toISOString(), ...e }) + '\n', { mode: 0o600 })
    summary[e.op]++
  }
  const buf = Buffer.allocUnsafe(chunk)

  for (const source of from) {
    // A root that is not there (the agent not installed, a volume not mounted) says nothing about
    // its files, so none is recorded as removed
    if (!existsSync(source.root)) continue
    const seen = new Set<string>()
    for (const top of source.paths) {
      for (const file of walk(source.root, top)) {
        seen.add(file)
        const prev = known.get(key(source.agent, file))
        const st = lstatSync(path.join(source.root, file), { throwIfNoEntry: false })
        if (!st?.isFile()) continue
        if (prev && prev.size === st.size && prev.mtime === st.mtimeMs) {
          summary.unchanged++
          continue
        }
        const fd = openSync(path.join(source.root, file), 'r')
        try {
          // Read up to the size seen now; what is written after waits for the next run
          const size = fstatSync(fd).size
          const mtime = st.mtimeMs
          const whole = createHash('sha256')
          if (prev && size >= prev.size) {
            hashRange(fd, prev.size, whole, buf)
            if (whole.copy().digest('hex') === prev.sha256) {
              if (size === prev.size) {
                record({ agent: source.agent, path: file, op: 'touched', size, mtime, sha256: prev.sha256 })
                continue
              }
              const blob = storeRange(archive, fd, prev.size, size, whole, buf)
              summary.bytes += size - prev.size
              record({ agent: source.agent, path: file, op: 'appended', size, mtime, sha256: whole.digest('hex'), blob, from: prev.size })
              continue
            }
          }
          const fresh = createHash('sha256')
          const blob = storeRange(archive, fd, 0, size, fresh, buf)
          summary.bytes += size
          record({ agent: source.agent, path: file, op: prev ? 'rewritten' : 'added', size, mtime, sha256: fresh.digest('hex'), blob })
        } finally {
          closeSync(fd)
        }
      }
    }
    for (const k of known.keys()) {
      const [agent, file] = k.split('\0') as [string, string]
      if (agent === source.agent && !seen.has(file)) record({ agent, path: file, op: 'removed' })
    }
  }
  mkdirSync(path.join(archive, 'heartbeat'), { recursive: true, mode: 0o700 })
  writeFileSync(heartbeatFile(archive, machine), now().toISOString() + '\n', { mode: 0o600 })
  return summary
}

// Rebuilds each file's latest content from its blobs and compares it with the sha256 the log holds
export function check(archive: string, machine: string): { files: number; broken: string[] } {
  const events = readLog(archive, machine)
  const broken: string[] = []
  const latest = replay(events)
  const buf = Buffer.allocUnsafe(chunk)
  for (const [k, { sha256 }] of latest) {
    const [agent, file] = k.split('\0') as [string, string]
    const whole = createHash('sha256')
    try {
      for (const blob of pieces(events, agent, file)) {
        const fd = openSync(blobPath(archive, blob), 'r')
        try {
          hashRange(fd, fstatSync(fd).size, whole, buf)
        } finally {
          closeSync(fd)
        }
      }
      if (whole.digest('hex') !== sha256) broken.push(`${agent}:${file}`)
    } catch {
      broken.push(`${agent}:${file}`)
    }
  }
  return { files: latest.size, broken }
}

// One run at a time per machine: a lock directory holding the pid, taken over when that pid is gone
function lock(archive: string, machine: string): (() => void) | undefined {
  const dir = path.join(archive, 'lock', machine)
  const pidFile = path.join(dir, 'pid')
  mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 })
  try {
    mkdirSync(dir)
  } catch {
    if (alive(Number(readFileSync(pidFile, { encoding: 'utf8', flag: 'a+' })))) return undefined
  }
  writeFileSync(pidFile, String(process.pid))
  return () => rmSync(dir, { recursive: true, force: true })
}

function alive(pid: number): boolean {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const usage = `sessions capture [--archive DIR] [--machine NAME] [--check]
  keeps every agent session file in DIR (default $SESSIONS_ARCHIVE, else ~/Archive/agent-sessions);
  --check rebuilds each file from the archive and compares it with the log instead`

export function main(args: string[]): number {
  let archive = process.env.SESSIONS_ARCHIVE || path.join(homedir(), 'Archive', 'agent-sessions')
  let machine = hostname().split('.')[0]!
  let checking = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--archive' && args[i + 1]) archive = args[++i]!
    else if (a === '--machine' && args[i + 1]) machine = args[++i]!
    else if (a === '--check') checking = true
    else if (a === '--help' || a === '-h') {
      console.error(usage)
      return 0
    } else return fail(`unknown argument ${a}; ${usage}`)
  }
  if (checking) {
    const result = check(archive, machine)
    print(result)
    return result.broken.length ? 1 : 0
  }
  const release = lock(archive, machine)
  if (!release) return fail(`another sessions capture is writing to ${archive} for ${machine}`)
  try {
    print(capture(archive, machine, sources(homedir())))
    return 0
  } finally {
    release()
  }
}
