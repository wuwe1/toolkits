// sessions save: write down the Claude Code sessions running outside herdr, so their terminals can
// close; sessions restore opens them again in herdr.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { argv, herdrSessions, running } from './live.ts'
import { print } from './out.ts'
import { dir, stamp, toSave, type Snapshot } from './saved.ts'

export function main(): number {
  const { save, herdr } = toSave(running(), herdrSessions(), argv)
  if (!save.length) {
    print({ saved: [], inHerdr: herdr.length, note: 'no Claude Code session runs outside herdr' })
    return 0
  }
  const snapshot: Snapshot = { savedAt: new Date().toISOString(), sessions: save }
  const file = path.join(dir, stamp(new Date()))
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, JSON.stringify(snapshot, null, 2) + '\n')
  print({
    file,
    saved: save,
    inHerdr: herdr.length,
    next: 'close their terminals, then run sessions restore',
  })
  return 0
}
