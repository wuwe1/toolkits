// sessions resume: pick a Claude Code session from any project with fzf and resume it in its own
// directory; ctrl-y copies the path of its .jsonl file instead. fzf's preview runs
// `sessions resume --preview FILE`, which prints what was asked in that session.
import { spawnSync } from 'node:child_process'
import { closeSync, createReadStream, openSync, readdirSync, readSync, statSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'

import { fail } from './out.ts'
import { projects, prompt, records, summarize } from './transcript.ts'

const CHUNK = 1 << 20 // sessions run to 150 MB; the list reads only each one's two ends

function slice(file: string, size: number, fromEnd: boolean): string {
  const fd = openSync(file, 'r')
  const buf = Buffer.alloc(Math.min(CHUNK, size))
  readSync(fd, buf, 0, buf.length, fromEnd ? Math.max(0, size - CHUNK) : 0)
  closeSync(fd)
  return buf.toString('utf8')
}

function pad(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n)
}

function list(): string[] {
  const files = readdirSync(projects).flatMap((p) => {
    try {
      return readdirSync(path.join(projects, p))
        .filter((f) => f.endsWith('.jsonl'))
        .map((f) => path.join(projects, p, f))
    } catch {
      return []
    }
  })
  return files
    .map((file) => ({ file, stat: statSync(file) }))
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
    .flatMap(({ file, stat }) => {
      const head = records(slice(file, stat.size, false))
      const tail = stat.size > CHUNK ? records(slice(file, stat.size, true)) : []
      const s = summarize(head, tail, file)
      if (!s) return []
      const d = stat.mtime
      const when = `${d.getMonth() + 1}`.padStart(2, '0') + '-' + `${d.getDate()}`.padStart(2, '0')
      const at = `${d.getHours()}`.padStart(2, '0') + ':' + `${d.getMinutes()}`.padStart(2, '0')
      const row = [
        `\x1b[2m${when} ${at}\x1b[0m`,
        `\x1b[36m${pad(path.basename(s.cwd) || '~', 16)}\x1b[0m`,
        `\x1b[1m${pad(s.title || '-', 30)}\x1b[0m`,
        s.first.slice(0, 200),
      ].join('  ')
      return [`${row}\t${file}\t${s.cwd}\t${s.id}`]
    })
}

async function preview(file: string): Promise<number> {
  // fzf stops reading a preview once the selection moves on
  process.stdout.on('error', () => process.exit(0))
  let header = false
  for await (const line of createInterface({ input: createReadStream(file) })) {
    if (!line.includes('"type":"user"')) continue
    const [rec] = records(line)
    const asked = rec && prompt(rec)
    if (!asked) continue
    if (!header) {
      console.log(`${rec.cwd}  ${rec.gitBranch || '-'}\n${rec.sessionId}\n`)
      header = true
    }
    console.log(`› ${asked.slice(0, 400)}\n`)
  }
  return 0
}

export async function main(args: string[]): Promise<number> {
  if (args[0] === '--preview') return preview(args[1]!)
  const self = `${process.execPath} ${path.join(import.meta.dirname, 'sessions.ts')}`
  const fzf = spawnSync(
    'fzf',
    [
      '--ansi',
      '--scheme=history',
      '--delimiter=\t',
      '--with-nth=1',
      '--prompt=claude> ',
      '--header=enter: resume there   ctrl-y: copy the file path',
      '--expect=ctrl-y',
      `--preview=${self} resume --preview {2}`,
      '--preview-window=right,45%,wrap',
    ],
    { input: list().join('\n'), stdio: ['pipe', 'pipe', 'inherit'], encoding: 'utf8' },
  )
  const [key, row] = fzf.stdout.split('\n')
  if (!row) return 1
  const [, file, cwd, id] = row.split('\t')
  if (key === 'ctrl-y') {
    spawnSync('pbcopy', { input: file })
    console.error(`copied ${file}`)
    return 0
  }
  const claude = spawnSync('claude', ['--resume', id!], { cwd, stdio: 'inherit' })
  if (claude.error) return fail(`claude: ${claude.error.message}`)
  return claude.status ?? 1
}
