import assert from 'node:assert/strict'
import { test } from 'node:test'

import { prompt, records, summarize } from './transcript.ts'

const user = (content: unknown, extra = {}) => ({
  type: 'user',
  cwd: '/Users/x/repos/fleet',
  gitBranch: 'main',
  sessionId: 's1',
  message: { role: 'user', content },
  ...extra,
})

test('a prompt is what the person typed, on one line', () => {
  assert.equal(prompt(user('fix\n  the   build')), 'fix the build')
  assert.equal(
    prompt(user('<command-message>review</command-message><command-name>/review</command-name>')),
    '/review',
  )
})

test('tool results, meta lines, summaries and command output are not prompts', () => {
  assert.equal(prompt(user([{ type: 'tool_result', content: 'ok' }])), undefined)
  assert.equal(prompt(user('x', { isMeta: true })), undefined)
  assert.equal(prompt(user('x', { isSidechain: true })), undefined)
  assert.equal(prompt(user('This session is being continued from a previous one')), undefined)
  assert.equal(prompt(user('<local-command-stdout>done</local-command-stdout>')), undefined)
  assert.equal(prompt({ type: 'assistant', message: { content: 'hi' } }), undefined)
})

test('a session is listed by its first prompt and its latest title, the given one first', () => {
  const head = records(
    [
      JSON.stringify(user([{ type: 'tool_result' }])),
      JSON.stringify(user('first question')),
      JSON.stringify({ type: 'ai-title', aiTitle: 'early' }),
      '{"cut in ha',
    ].join('\n'),
  )
  const tail = records(
    [
      'lf"}',
      JSON.stringify({ type: 'ai-title', aiTitle: 'late' }),
      JSON.stringify(user('second question')),
    ].join('\n'),
  )
  assert.deepEqual(summarize(head, tail, '/p/s1.jsonl'), {
    cwd: '/Users/x/repos/fleet',
    branch: 'main',
    id: 's1',
    title: 'late',
    first: 'first question',
  })
  const named = records(JSON.stringify({ type: 'custom-title', customTitle: 'mine' }))
  assert.equal(summarize(head, [...tail, ...named], '/p/s1.jsonl')?.title, 'mine')
})

test('a session nobody asked anything in is not listed', () => {
  assert.equal(
    summarize(records(JSON.stringify(user('x', { isMeta: true }))), [], '/p/s.jsonl'),
    undefined,
  )
})
