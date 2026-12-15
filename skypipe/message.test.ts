import assert from 'node:assert/strict'
import { test } from 'node:test'

import { header, messages, split } from './message.ts'

test('a short input is one message, headed by its label', () => {
  assert.deepEqual(messages('hello\n', 'notes.md'), ['[skypipe: notes.md]\nhello'])
})

test('a long input is numbered pieces, each within the limit', () => {
  const text = Array.from({ length: 50 }, (_, i) => `第${i}行，一些内容`).join('\n')
  const out = messages(text, 'stdin', 120)
  assert.ok(out.length > 1)
  out.forEach((m, i) => {
    assert.ok(m.startsWith(`[skypipe: stdin ${i + 1}/${out.length}]\n`))
    assert.ok(Array.from(m).length <= 120)
  })
  // Nothing lost or reordered: the bodies join back into the input
  assert.equal(out.map((m) => m.slice(m.indexOf('\n') + 1)).join(''), text)
})

test('pieces end at a newline when one is near, and lines stay whole', () => {
  assert.deepEqual(split('aaaa\nbbbb\ncccc', 7), ['aaaa\n', 'bbbb\n', 'cccc'])
})

test('a line longer than a piece is cut where the limit falls', () => {
  assert.deepEqual(split('abcdefgh', 3), ['abc', 'def', 'gh'])
})

test('the limit counts characters, not bytes or UTF-16 units', () => {
  assert.deepEqual(split('测试😀测试', 2), ['测试', '😀测', '试'])
})

test('empty input is refused rather than sent', () => {
  assert.throws(() => messages(' \n\n', 'stdin'), /empty/)
})

test('a limit with no room for the header is refused', () => {
  assert.throws(() => messages('x', 'stdin', Array.from(header('stdin', 9999, 9999)).length), /no room/)
})
