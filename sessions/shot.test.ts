import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hardBreaks, turns, userText } from './shot.ts'

const user = (content: unknown, extra = {}) => ({ type: 'user', cwd: '/r/fleet', message: { content }, ...extra })
const said = (...content: unknown[]) => ({ type: 'assistant', message: { content } })
const jsonl = (...recs: unknown[]) => recs.map((r) => JSON.stringify(r)).join('\n')

test('what the person typed keeps its line breaks, outside code blocks', () => {
  assert.equal(hardBreaks('a\nb\n\n```\nx\n```'), 'a  \nb  \n\n```\nx\n```  ') // the closing fence too, as before
})

test('a slash command shows as its name and arguments; a long paste as its first lines', () => {
  assert.equal(userText(user('<command-name>/review</command-name><command-args>42</command-args>')), '`/review` 42  ')
  const paste = Array.from({ length: 10 }, (_, i) => `l${i}`).join('\n')
  const text = userText(user(`see <pasted_content id="x">${paste}</pasted_content>`))!
  assert.match(text, /> l7 {2}\n> …/)
  assert.doesNotMatch(text, /l8/)
})

test('tool results, command output, meta lines and non-human input are not shown as asked', () => {
  assert.equal(userText(user([{ type: 'tool_result' }])), undefined)
  assert.equal(userText(user('<bash-stdout>x</bash-stdout>')), undefined)
  assert.equal(userText(user('x', { isMeta: true })), undefined)
  assert.equal(userText(user('x', { origin: { kind: 'task-notification' } })), undefined)
  assert.equal(userText(user([{ type: 'text', text: 'look' }, { type: 'image' }])), 'look  \n\n*[图片]*  ')
})

test('a turn keeps what Claude said after its last tool call as the final answer', () => {
  const t = turns(
    jsonl(
      { type: 'ai-title', aiTitle: 'made up' },
      user('fix it'),
      said({ type: 'text', text: 'looking' }, { type: 'tool_use' }),
      said({ type: 'text', text: 'fixed' }),
      { ...said({ type: 'text', text: 'side' }), isSidechain: true },
      { type: 'custom-title', customTitle: 'mine' },
    ),
  )
  assert.equal(t.cwd, '/r/fleet')
  assert.equal(t.title, 'mine')
  assert.deepEqual(t.turns, [{ q: 'fix it  ', all: ['looking', 'fixed'], final: ['fixed'] }])
})
