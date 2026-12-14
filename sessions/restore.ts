// sessions restore [--dry-run] [FILE]: open the sessions `sessions save` wrote down (its latest
// snapshot unless FILE is given) as herdr workspaces, one each, in the background. It starts the
// herdr server first if needed, --dry-run too, since only a running herdr can say what it restored;
// started outside herdr, it then attaches to it here.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { herdr, herdrSessions, herdrUp, running } from './live.ts'
import { fail, print } from './out.ts'
import { dir, latest, resume, toLoad, type Snapshot } from './saved.ts'

type Created = { result: { root_pane: { pane_id: string } } }

// The server runs on its own, as when the herdr TUI starts it, so it outlives this command
function startHerdr(): boolean {
  spawn('herdr', ['server'], { detached: true, stdio: 'ignore' }).unref()
  for (let i = 0; i < 50; i++) {
    if (herdrUp()) return true
    spawnSync('sleep', ['0.1'])
  }
  return false
}

export function main(args: string[]): number {
  const dryRun = args.includes('--dry-run')
  const arg = args.find((a) => a !== '--dry-run')
  const name = arg ? undefined : existsSync(dir) ? latest(readdirSync(dir)) : undefined
  if (!arg && !name) return fail(`no snapshot in ${dir}: run sessions save first`)
  const file = arg ?? path.join(dir, name!)
  const { sessions } = JSON.parse(readFileSync(file, 'utf8')) as Snapshot
  // herdr first: after a restart it restores what an earlier restore loaded, and only a running
  // server can say so. Asked before, it was down, and every session was loaded a second time.
  if (!herdrUp() && !startHerdr())
    return fail('the herdr server did not start; see ~/.config/herdr/herdr-server.log')
  const { load, skip } = toLoad(
    sessions,
    herdrSessions(),
    new Set(running().map((r) => r.sessionId)),
    existsSync,
  )
  const skipped = skip.map(({ session, why }) => ({ name: session.name, why }))

  if (dryRun) {
    const would = load.map((s) => ({ name: s.name, cwd: s.cwd, command: resume(s).join(' ') }))
    print({ from: file, wouldLoad: would, skipped })
    return 0
  }
  const loaded = load.map((s) => {
    const created = herdr(['workspace', 'create', '--cwd', s.cwd, '--label', s.name, '--no-focus'])
    const pane = (JSON.parse(created) as Created).result.root_pane.pane_id
    // run queues the line until the pane's shell reads it
    herdr(['pane', 'run', pane, ...resume(s)])
    return { name: s.name, cwd: s.cwd, pane }
  })
  print({ from: file, loaded, skipped })
  if (loaded.length && !process.env['HERDR_PANE_ID']) spawnSync('herdr', [], { stdio: 'inherit' })
  return 0
}
