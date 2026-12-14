// sessions shot: render the last N turns of a Claude Code session as one tall image with highlighted
// code, and copy it to the clipboard (it pastes straight into a chat app). Run with ! inside Claude
// Code, it takes the current session. pandoc turns the markdown into typst and typst typesets it, in
// the terminal's colors and font (ghostty.ts).
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { current, page, tmTheme } from './ghostty.ts'
import { fail, print } from './out.ts'
import { projects } from './transcript.ts'

const help = `sessions shot [N] [options]   the last N turns (default 5; 0 for all) as an image
  -w, --width PT       page width in pt (default 400, right for a phone)
  -s, --session ID     session id (a prefix will do) or .jsonl path; default the current session
  -o, --out FILE       also save the PNG here
  -a, --all            keep what Claude said between tool calls (default: each final answer)
      --open           open the image in Preview
Colors and the code font are Ghostty's, in the current light or dark appearance (its Claude Light
without Ghostty)`

const template = (colors: string, mono: string, width: number, header: string) => `
#let C = (${colors})
#set page(width: ${width}pt, height: auto, margin: (x: 16pt, top: 14pt, bottom: 18pt), fill: C.bg)
#set text(font: ("SF Pro Text", "PingFang SC", "Apple Color Emoji"), size: 10.5pt, fill: C.fg, lang: "zh", region: "cn")
#set par(leading: 0.78em, spacing: 1.05em)
#set list(indent: 0.4em, body-indent: 0.5em)
#set enum(indent: 0.4em, body-indent: 0.5em)
#set raw(theme: "theme.tmTheme")
#show raw: set text(font: ("${mono}", "PingFang SC"), size: 8.6pt)
#show raw.where(block: true): it => block(width: 100%, fill: C.code, stroke: 0.5pt + C.border,
  inset: (x: 8pt, y: 7pt), radius: 5pt, it)
#show raw.where(block: false): it => box(fill: C.code, inset: (x: 2.5pt), outset: (y: 2.5pt), radius: 3pt, it)
#show heading: it => block(above: 1.15em, below: 0.65em,
  text(size: (12.5pt, 11.5pt, 11pt).at(calc.min(it.level, 3) - 1), weight: "semibold", it.body))
#show strong: set text(weight: "semibold")
#show link: set text(fill: C.link)
#show quote.where(block: true): it => block(inset: (left: 8pt, y: 1pt), stroke: (left: 2pt + C.border),
  text(fill: C.muted, it.body))
#set table(stroke: 0.5pt + C.border, inset: 4.5pt)
#show table: set text(size: 9pt)
#show table: set par(justify: false)
#let divider() = line(length: 100%, stroke: 0.5pt + C.border)
#let tag(name, color) = text(size: 8pt, weight: "bold", fill: color, tracking: 0.03em, name)
#let user(body) = block(width: 100%, fill: C.user, inset: (x: 10pt, y: 8pt), radius: 8pt,
  above: 1.5em, below: 1em)[#tag("你", C.link) #v(-0.35em) #body]
#let bot(body) = block(width: 100%, inset: (x: 2pt))[#tag("Claude", C.accent) #v(-0.35em) #body]

#text(size: 8pt, fill: C.muted)[${header}]
`

type Block = { type?: string; text?: string }
type Rec = {
  type?: string
  isMeta?: boolean
  isCompactSummary?: boolean
  isSidechain?: boolean
  isApiErrorMessage?: boolean
  origin?: { kind?: string }
  cwd?: string
  customTitle?: string
  aiTitle?: string
  message?: { content?: string | Block[] }
}
export type Turn = { q: string; all: string[]; final: string[] }

const newest = (files: string[]) =>
  files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]

function jsonl(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => path.join(dir, f))
  } catch {
    return []
  }
}

function findSession(arg: string | undefined): string | undefined {
  const all = () => readdirSync(projects).flatMap((p) => jsonl(path.join(projects, p)))
  if (arg) {
    const file = arg.replace(/^~(?=\/)/, homedir())
    if (existsSync(file) && statSync(file).isFile()) return file
    return newest(all().filter((f) => path.basename(f).startsWith(arg)))
  }
  const id = process.env['CLAUDE_CODE_SESSION_ID'] // set inside Claude Code's !
  const current = id && all().find((f) => path.basename(f) === `${id}.jsonl`)
  if (current) return current
  // otherwise the newest session of this directory's project
  const project = jsonl(path.join(projects, process.cwd().replace(/[^A-Za-z0-9]/g, '-')))
  return newest(project.length ? project : all())
}

const notAsked = ['<local-command', '<bash-', '<task-notification', 'This session is being continued']

// Keep the single line breaks the person typed: two spaces at line ends outside code blocks
export function hardBreaks(md: string): string {
  let fence = false
  return md
    .split('\n')
    .map((line) => {
      if (line.trimStart().startsWith('```')) fence = !fence
      return fence || !line.trim() ? line : line + '  '
    })
    .join('\n')
}

// What the person typed, as markdown; undefined for anything else
export function userText(rec: Rec): string | undefined {
  if (rec.isMeta || rec.isCompactSummary) return
  if (rec.origin && rec.origin.kind !== 'human') return
  let c = rec.message?.content ?? ''
  if (Array.isArray(c)) {
    if (c.some((b) => b.type === 'tool_result')) return
    c = c
      .filter((b) => b.type === 'text' || b.type === 'image')
      .map((b) => (b.type === 'text' ? b.text! : '*[图片]*'))
      .join('\n\n')
  }
  c = c.trim()
  if (!c || notAsked.some((p) => c.startsWith(p))) return
  const command = /<command-name>(.*?)<\/command-name>/s.exec(c)
  if (command) {
    // a slash command: keep only /name args
    const args = /<command-args>(.*?)<\/command-args>/s.exec(c)
    c = `\`${command[1]!.trim()}\` ` + (args ? args[1]!.trim() : '')
  }
  // a long paste keeps its first lines
  c = c.replace(/<pasted_content[^>]*>(.*?)<\/pasted_content>/gs, (_, body: string) => {
    const lines = body.trim().split(/\r?\n/)
    const kept = lines.slice(0, 8).join('\n') + (lines.length > 8 ? '\n…' : '')
    return '\n\n' + kept.split('\n').map((l) => '> ' + l).join('\n') + '\n\n'
  })
  return hardBreaks(c)
}

export function turns(text: string): { turns: Turn[]; cwd: string; title: string } {
  const out: Turn[] = []
  let cwd = ''
  let title = ''
  for (const line of text.split('\n')) {
    let rec: Rec
    try {
      rec = JSON.parse(line) as Rec
    } catch {
      continue
    }
    if (rec.type === 'custom-title' || rec.type === 'ai-title')
      title = rec.customTitle || title || rec.aiTitle || ''
    if (rec.isSidechain || (rec.type !== 'user' && rec.type !== 'assistant')) continue
    cwd ||= rec.cwd ?? ''
    if (rec.type === 'user') {
      const q = userText(rec)
      if (q !== undefined) out.push({ q, all: [], final: [] })
    } else if (out.length && !rec.isApiErrorMessage) {
      const turn = out.at(-1)!
      const content = rec.message?.content
      for (const b of Array.isArray(content) ? content : []) {
        // what came before a tool call was working notes
        if (b.type === 'tool_use') turn.final = []
        else if (b.type === 'text' && !['', 'No response requested.'].includes(b.text!.trim())) {
          turn.all.push(b.text!.trim())
          turn.final.push(b.text!.trim())
        }
      }
    }
  }
  return { turns: out, cwd, title }
}

const block = (fn: string, md: string) =>
  `\`\`\`{=typst}\n#${fn}[\n\`\`\`\n\n${md}\n\n\`\`\`{=typst}\n]\n\`\`\`\n\n`

// escape typst markup
const escape = (s: string) => s.replace(/([\\#*_`$<>@\[\]=~/])/g, '\\$1')

const date = (d: Date, sep: string, ...parts: number[]) =>
  parts.map((p) => `${p}`.padStart(2, '0')).join(sep)

export function main(argv: string[]): number {
  const { values: o, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      width: { type: 'string', short: 'w', default: '400' },
      session: { type: 'string', short: 's' },
      out: { type: 'string', short: 'o' },
      all: { type: 'boolean', short: 'a', default: false },
      open: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  if (o.help) {
    console.error(help)
    return 0
  }
  const n = Number(positionals[0] ?? 5)
  const width = Number(o.width)
  if (!Number.isInteger(n) || !Number.isInteger(width)) return fail(`N and --width are whole numbers\n${help}`)

  const session = findSession(o.session)
  if (!session) return fail(o.session ? `no session ${o.session}` : 'no sessions')
  const parsed = turns(readFileSync(session, 'utf8'))
  const shown = n > 0 ? parsed.turns.slice(-n) : parsed.turns
  if (!shown.length) return fail(`nothing was asked in ${session}`)

  // a turn that ends in a tool call has no final answer: use all its text
  const answer = (t: Turn) => (o.all ? t.all : t.final.length ? t.final : t.all)
  const md = shown
    .map((t) => block('user', t.q) + (answer(t).length ? block('bot', answer(t).join('\n\n')) : ''))
    .join('')
  const pandoc = spawnSync(
    'pandoc',
    ['-f', 'gfm+raw_attribute-gfm_auto_identifiers', '-t', 'typst', '--wrap=preserve'],
    { input: md, encoding: 'utf8', maxBuffer: 1 << 30 }, // a whole session runs past the 1 MB default
  )
  if (pandoc.error || pandoc.status) return fail(`pandoc: ${pandoc.error?.message ?? pandoc.stderr}`)

  const now = new Date()
  const header = ['Claude Code', path.basename(parsed.cwd) || '~', parsed.title, date(now, '-', now.getFullYear(), now.getMonth() + 1, now.getDate())]
    .filter(Boolean)
    .map(escape)
    .join(' · ')
  const look = current()
  const colors = Object.entries(page(look))
    .map(([k, v]) => `${k}: rgb("${v}")`)
    .join(', ')

  const work = mkdtempSync(path.join(tmpdir(), 'sessions-shot-'))
  writeFileSync(path.join(work, 'theme.tmTheme'), tmTheme(look))
  const source = path.join(work, 'main.typ')
  writeFileSync(source, template(colors, look.font.replaceAll('"', ''), width, header) + pandoc.stdout)
  const png = o.out
    ? path.resolve(o.out.replace(/^~(?=\/)/, homedir()))
    : path.join(work, `shot-${date(now, '', now.getHours(), now.getMinutes(), now.getSeconds())}.png`)
  const typst = spawnSync(
    'typst',
    ['compile', '--root', work, '--format', 'png', '--ppi', '216', source, png],
    { encoding: 'utf8' },
  )
  if (typst.error || typst.status) return fail(`typst (source ${source}): ${typst.error?.message ?? typst.stderr}`)

  const copy = spawnSync('osascript', ['-e', `set the clipboard to (read (POSIX file "${png}") as «class PNGf»)`], { encoding: 'utf8' })
  if (copy.error || copy.status) return fail(`copying ${png}: ${copy.error?.message ?? copy.stderr}`)
  print({ copied: png, turns: shown.length, font: look.font, session })
  if (o.open) spawnSync('open', [png])
  return 0
}
