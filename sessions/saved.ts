// save writes down the Claude Code sessions running outside herdr, so their terminals can close;
// restore opens them again as herdr workspaces, and herdr restores them from then on, reboots too.
import { homedir } from 'node:os'
import path from 'node:path'

// A row of `claude agents --json`; background sessions have no pid and outlive any terminal
export type Running = { pid?: number; kind: string; sessionId: string; cwd: string; name?: string }

export type Saved = { sessionId: string; cwd: string; name: string; bypass: boolean }
export type Snapshot = { savedAt: string; sessions: Saved[] }

export const dir = path.join(
  process.env['XDG_STATE_HOME'] || path.join(homedir(), '.local', 'state'),
  'sessions',
)

// Snapshot names sort by time
export function stamp(d: Date): string {
  return d.toISOString().slice(0, 19).replaceAll(':', '-') + '.json'
}

export function latest(files: string[]): string | undefined {
  return files
    .filter((f) => f.endsWith('.json'))
    .sort()
    .at(-1)
}

// `claude --resume` starts a session that ended in bypassPermissions in the default mode instead,
// so restore puts the flag back on the sessions launched with it (yolo)
export function bypass(argv: string[]): boolean {
  return argv.some(
    (a, i) =>
      a === '--dangerously-skip-permissions' ||
      a === '--permission-mode=bypassPermissions' ||
      (a === '--permission-mode' && argv[i + 1] === 'bypassPermissions'),
  )
}

// What to save: the interactive sessions outside herdr. herdr restores its own panes.
export function toSave(
  running: Running[],
  inHerdr: Set<string>,
  argv: (pid: number) => string[],
): { save: Saved[]; herdr: Running[] } {
  const interactive = running.filter((r) => r.kind === 'interactive' && r.pid !== undefined)
  return {
    save: interactive
      .filter((r) => !inHerdr.has(r.sessionId))
      .map((r) => ({
        sessionId: r.sessionId,
        cwd: r.cwd,
        name: r.name || path.basename(r.cwd),
        bypass: bypass(argv(r.pid!)),
      })),
    herdr: interactive.filter((r) => inHerdr.has(r.sessionId)),
  }
}

// What to load: a session herdr already holds, or one still running somewhere, stays there, since
// two processes on one conversation would both write to its transcript. herdr holds a session from
// its restored layout on, before the session runs again (that waits for a client to attach), so
// only herdr knows about it then.
export function toLoad(
  saved: Saved[],
  inHerdr: Set<string>,
  live: Set<string>,
  exists: (dir: string) => boolean,
): { load: Saved[]; skip: { session: Saved; why: string }[] } {
  const load: Saved[] = []
  const skip: { session: Saved; why: string }[] = []
  for (const s of saved) {
    if (inHerdr.has(s.sessionId)) skip.push({ session: s, why: 'already in herdr' })
    else if (live.has(s.sessionId)) skip.push({ session: s, why: 'still running; close it first' })
    else if (!exists(s.cwd)) skip.push({ session: s, why: `${s.cwd} is gone` })
    else load.push(s)
  }
  return { load, skip }
}

export function resume(s: Saved): string[] {
  return [
    'claude',
    ...(s.bypass ? ['--dangerously-skip-permissions'] : []),
    '--resume',
    s.sessionId,
  ]
}
