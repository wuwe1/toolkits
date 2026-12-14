// Claude Code keeps each session as a .jsonl file under ~/.claude/projects/<project>/. These read
// one well enough to list it and to show what was asked in it.
import { homedir } from 'node:os'
import path from 'node:path'

export const projects = path.join(
  process.env['CLAUDE_CONFIG_DIR'] ?? path.join(homedir(), '.claude'),
  'projects',
)

export type Rec = {
  type?: string
  isMeta?: boolean
  isSidechain?: boolean
  isCompactSummary?: boolean
  cwd?: string
  gitBranch?: string
  sessionId?: string
  customTitle?: string
  aiTitle?: string
  message?: { content?: unknown }
}

export type Session = { cwd: string; branch: string; id: string; title: string; first: string }

const notAsked = /^(<local-command|<bash-|<task-notification|This session is being continued)/

export function records(text: string): Rec[] {
  return text.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line) as Rec]
    } catch {
      return [] // the cut ends of a chunk, or a blank line
    }
  })
}

// What the person typed, on one line; undefined for tool results, command output and summaries
export function prompt(rec: Rec): string | undefined {
  if (rec.type !== 'user' || rec.isMeta || rec.isSidechain || rec.isCompactSummary) return
  const c = rec.message?.content
  if (typeof c !== 'string' || notAsked.test(c.trimStart())) return
  const text = c
    .replace(/<command-message>.*?<\/command-message>/gs, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text || undefined
}

// head: the start of the file, for where it ran and the first question; tail: its end, where the
// latest title is. A title the person gave beats the one Claude made up.
export function summarize(head: Rec[], tail: Rec[], file: string): Session | undefined {
  const asked = head.find((r) => prompt(r) !== undefined)
  if (!asked) return
  const all = [...head, ...tail]
  const last = (key: 'customTitle' | 'aiTitle') => all.findLast((r) => r[key])?.[key]
  return {
    cwd: asked.cwd ?? '',
    branch: asked.gitBranch ?? '',
    id: asked.sessionId ?? file.replace(/^.*\//, '').replace(/\.jsonl$/, ''),
    title: last('customTitle') ?? last('aiTitle') ?? '',
    first: prompt(asked)!,
  }
}
