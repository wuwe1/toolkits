import assert from 'node:assert/strict'
import { test } from 'node:test'

import { bypass, latest, resume, stamp, toLoad, toSave, type Running, type Saved } from './saved.ts'

const run = (sessionId: string, extra: Partial<Running> = {}): Running => ({
  pid: 100,
  kind: 'interactive',
  sessionId,
  cwd: '/Users/x/repos/fleet',
  name: sessionId,
  ...extra,
})
const saved = (sessionId: string, extra: Partial<Saved> = {}): Saved => ({
  sessionId,
  cwd: '/Users/x/repos/fleet',
  name: sessionId,
  bypass: false,
  ...extra,
})

test('bypass is read from the flags the session was launched with', () => {
  assert.equal(bypass(['claude', '--dangerously-skip-permissions', '--resume', 'a']), true)
  assert.equal(bypass(['claude', '--permission-mode', 'bypassPermissions']), true)
  assert.equal(bypass(['claude', '--permission-mode=bypassPermissions']), true)
  // only makes the mode available; the session does not start in it
  assert.equal(bypass(['claude', '--allow-dangerously-skip-permissions']), false)
  assert.equal(bypass(['claude', '--permission-mode', 'plan']), false)
  assert.equal(bypass([]), false)
})

test('save keeps the interactive sessions outside herdr, and leaves the rest to herdr', () => {
  const { save, herdr } = toSave(
    [
      run('ghostty', { pid: 1 }),
      run('in-herdr', { pid: 2 }),
      run('bg', { pid: undefined, kind: 'background' }),
      run('unnamed', { pid: 3, name: undefined, cwd: '/Users/x/repos/news' }),
    ],
    new Set(['in-herdr']),
    (pid) => (pid === 1 ? ['claude', '--dangerously-skip-permissions'] : ['claude']),
  )
  assert.deepEqual(save, [
    saved('ghostty', { bypass: true }),
    saved('unnamed', { name: 'news', cwd: '/Users/x/repos/news' }),
  ])
  assert.deepEqual(
    herdr.map((r) => r.sessionId),
    ['in-herdr'],
  )
})

test('restore skips a session still running, so two processes never write one transcript', () => {
  const { load, skip } = toLoad(
    [saved('closed'), saved('open'), saved('moved', { cwd: '/gone' })],
    new Set(),
    new Set(['open']),
    (d) => d !== '/gone',
  )
  assert.deepEqual(load, [saved('closed')])
  assert.deepEqual(
    skip.map((s) => s.session.sessionId),
    ['open', 'moved'],
  )
})

test('restore after a restart skips what herdr restored but has not resumed yet', () => {
  // herdr resumes its restored panes only once a client attaches, so nothing is running yet
  const { load, skip } = toLoad(
    [saved('loaded-before'), saved('new')],
    new Set(['loaded-before']),
    new Set(),
    () => true,
  )
  assert.deepEqual(load, [saved('new')])
  assert.deepEqual(skip, [{ session: saved('loaded-before'), why: 'already in herdr' }])
})

test('a session saved with bypass resumes with it', () => {
  assert.deepEqual(resume(saved('a', { bypass: true })), [
    'claude',
    '--dangerously-skip-permissions',
    '--resume',
    'a',
  ])
  assert.deepEqual(resume(saved('a')), ['claude', '--resume', 'a'])
})

test('the latest snapshot is the last by name', () => {
  const a = stamp(new Date('2026-12-13T07:05:00Z'))
  const b = stamp(new Date('2026-12-13T10:00:00Z'))
  assert.equal(a, '2026-12-13T07-05-00.json')
  assert.equal(latest([b, a, 'notes.txt']), b)
  assert.equal(latest([]), undefined)
})
