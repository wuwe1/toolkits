import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fallback, mix, page, parse, themeFor, tmTheme } from './ghostty.ts'

test("Ghostty's config gives the colors, the 16 palette slots and the first font", () => {
  const look = parse(
    [
      'font-family = Ioskeley Mono Term',
      'font-family = Symbols Nerd Font',
      'theme = light:Claude Light,dark:0x96f',
      'background = #262427',
      'foreground = fcfcfa',
      'palette = 1=#ff666d',
      'palette = 200=#123456',
      '# palette = 2=#000000',
    ].join('\n'),
  )
  assert.equal(look.font, 'Ioskeley Mono Term')
  assert.equal(look.theme, 'light:Claude Light,dark:0x96f')
  assert.equal(look.background, '#262427')
  assert.equal(look.palette[1], '#ff666d')
  assert.equal(look.palette[2], fallback.palette[2])
  assert.equal(look.palette.length, 16)
})

test('a theme file is laid over what is there, the font kept', () => {
  const base = parse('font-family = Mono\nbackground = #ffffff')
  const dark = parse('background = #000000\npalette = 8=#545452', base)
  assert.deepEqual([dark.font, dark.background, dark.palette[8]], ['Mono', '#000000', '#545452'])
  assert.equal(base.background, '#ffffff')
})

test('theme = light:A,dark:B names one theme per appearance; a plain name is both', () => {
  assert.equal(themeFor('light:Claude Light,dark:0x96f', true), '0x96f')
  assert.equal(themeFor('light:Claude Light,dark:0x96f', false), 'Claude Light')
  assert.equal(themeFor('Claude Light', true), 'Claude Light')
})

test("the page is the terminal's background and text, shaded between them", () => {
  assert.equal(mix('#000000', '#ffffff', 0.5), '#808080')
  const p = page(fallback)
  assert.equal(p['bg'], fallback.background)
  assert.equal(p['muted'], fallback.palette[8])
  assert.equal(p['link'], fallback.palette[4])
})

test('code is highlighted with the terminal colors by role, comments in italics', () => {
  const xml = tmTheme(fallback)
  const role = (name: string) => new RegExp(`<string>${name}</string>.*?<key>foreground</key><string>([^<]+)</string>`).exec(xml)?.[1]
  assert.equal(role('Comment'), fallback.palette[8])
  assert.equal(role('String'), fallback.palette[2])
  assert.equal(role('Function'), fallback.palette[4])
  assert.equal(role('Keyword'), fallback.palette[5])
  assert.equal(role('Type'), fallback.palette[3])
  assert.match(xml, /<string>Comment<\/string>.*<key>fontStyle<\/key><string>italic<\/string>/)
})
