import assert from 'node:assert/strict'
import test from 'node:test'
import { bytes, clock, day, extension, happened, href, kindOf, slug, stamp } from './names.ts'

test('a name says what happened when', () => {
  assert.deepEqual(happened('20261207-171055-压铸行业.opus'), { year: '2026', month: '12', day: '07', time: '17:10', what: '压铸行业.opus' })
  assert.deepEqual(happened('20250512-random.mp3'), { year: '2025', month: '05', day: '12', time: '', what: 'random.mp3' })
  for (const other of ['20261307-171055-a', '2026-12-07 a.pdf', '20261207', '20261207-', 'a.pdf']) assert.equal(happened(other), undefined)
  assert.equal(happened(stamp(new Date(2026, 0, 2, 3, 4, 5)) + '-a')?.time, '03:04')
})

test('words become a name', () => {
  assert.equal(slug('  周五前 交材料 / v2: "终稿"?\n第二行'), '周五前-交材料-v2-终稿')
  assert.equal(slug('../..'), '')
  assert.equal(slug('长'.repeat(100)).length, 40)
  assert.equal(slug('👨‍👩‍👧'.repeat(1), 1), '👨')
})

test('sizes and times are short', () => {
  assert.deepEqual([0, 999, 1000, 9949, 9950, 999_499, 999_500, 5.9e9].map(bytes),
    ['0 B', '999 B', '1.0 kB', '9.9 kB', '10 kB', '999 kB', '1.0 MB', '5.9 GB'])
  assert.deepEqual([0, 59.9, 60, 3600, 56760].map(clock), ['0:00', '0:59', '1:00', '1:00:00', '15:46:00'])
  const now = new Date(2026, 11, 23)
  assert.equal(day(new Date(2026, 0, 2, 3, 4), now), '01-02 03:04')
  assert.equal(day(new Date(2025, 0, 2), now), '2025-01-02')
})

test('a kind comes from the extension', () => {
  assert.deepEqual(['a.PDF', 'a.tar.zst', '.hidden', 'Makefile', 'a.opus', 'a.HEIC'].map(kindOf), ['pdf', 'other', 'other', 'other', 'audio', 'image'])
  assert.equal(extension('Clean Code, 2nd Ed. (2008)'), '')
})

test('an address keeps its slashes', () => assert.equal(href('books/C# & 50%/'), 'books/C%23%20%26%2050%25/'))
