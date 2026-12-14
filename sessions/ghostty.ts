// The terminal's look, for pictures of what happened in it: Ghostty's colors and font. Code is
// highlighted with the 16 terminal colors by role, as an editor themed by the terminal would:
// comments 8, strings 2, constants and numbers 6, functions 4, keywords 5, types 3.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export type Look = { background: string; foreground: string; palette: string[]; font: string }

// Without Ghostty: its Claude Light theme
export const fallback: Look = {
  background: '#faf9f5',
  foreground: '#141413',
  palette: [
    '#0a0a0a', '#a84b3a', '#2e7c4c', '#8a6220', '#184e95', '#882b4d', '#066049', '#b6b5aa',
    '#51504d', '#e34a4a', '#639900', '#b87700', '#3886e5', '#d55382', '#199f70', '#e2e1da',
  ],
  font: 'Menlo',
}

// Lines of `key = value`, as in Ghostty's config, its theme files and `ghostty +show-config`
export function parse(text: string, into: Look = { ...fallback, palette: [...fallback.palette] }): Look & { theme?: string } {
  const look: Look & { theme?: string } = { ...into, palette: [...into.palette] }
  let font: string | undefined
  for (const line of text.split('\n')) {
    const m = /^\s*([a-z-]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (!m) continue
    const [, key, value] = m as unknown as [string, string, string]
    if (key === 'background' || key === 'foreground') look[key] = value
    else if (key === 'palette') {
      const p = /^(\d+)=(#?[0-9a-fA-F]{6})$/.exec(value)
      if (p && Number(p[1]) < 16) look.palette[Number(p[1])] = p[2]!.startsWith('#') ? p[2]! : `#${p[2]}`
    } else if (key === 'font-family' && value && !font) font = look.font = value.replace(/^"|"$/g, '')
    else if (key === 'theme') look.theme = value
  }
  return look
}

// `theme = light:A,dark:B` names one theme per appearance; a plain name is both
export function themeFor(theme: string, dark: boolean): string {
  const parts = Object.fromEntries(
    theme.split(',').flatMap((p) => {
      const m = /^\s*(light|dark):(.*)$/.exec(p)
      return m ? [[m[1]!, m[2]!.trim()]] : []
    }),
  )
  return (dark ? parts['dark'] : parts['light']) ?? theme.trim()
}

function ghostty(): string | undefined {
  for (const bin of ['ghostty', '/Applications/Ghostty.app/Contents/MacOS/ghostty']) {
    try {
      return execFileSync(bin, ['+show-config'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {}
  }
}

function dark(): boolean {
  try {
    return /Dark/.test(execFileSync('defaults', ['read', '-g', 'AppleInterfaceStyle'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
  } catch {
    return false // the key exists only in dark mode
  }
}

// `ghostty +show-config` gives the colors already resolved, for one appearance; in dark mode the
// dark theme's file is laid over them, which is right whichever one it resolved
export function current(): Look {
  const config = ghostty()
  if (config === undefined) return fallback
  const look = parse(config)
  if (look.theme && dark()) {
    const name = themeFor(look.theme, true)
    const dirs = [
      path.join(homedir(), '.config', 'ghostty', 'themes'),
      '/Applications/Ghostty.app/Contents/Resources/ghostty/themes',
    ]
    const file = dirs.map((d) => path.join(d, name)).find((f) => existsSync(f))
    if (file) return parse(readFileSync(file, 'utf8'), look)
  }
  return look
}

// a, moved toward b by t (0..1)
export function mix(a: string, b: string, t: number): string {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const [x, y] = [rgb(a), rgb(b)]
  return '#' + x.map((v, i) => Math.round(v + (y[i]! - v) * t).toString(16).padStart(2, '0')).join('')
}

// The page: the terminal's background and text; the person's turns, code and rules are the
// background shaded toward the text
export function page(l: Look): Record<string, string> {
  return {
    bg: l.background,
    fg: l.foreground,
    muted: l.palette[8]!,
    user: mix(l.background, l.foreground, 0.06),
    code: mix(l.background, l.foreground, 0.03),
    border: mix(l.background, l.foreground, 0.15),
    accent: l.palette[1]!,
    link: l.palette[4]!,
  }
}

const roles: [string, string, number, string?][] = [
  ['Comment', 'comment', 8, 'italic'],
  ['String', 'string', 2],
  ['Constant', 'constant, constant.numeric, constant.language, constant.character, variable.language, support.constant', 6],
  ['Special', 'string.regexp, constant.character.escape, punctuation.definition.template-expression', 6],
  ['Function', 'entity.name.function, support.function, meta.function-call variable.function, variable.function', 4],
  ['Keyword', 'keyword, storage, storage.modifier, keyword.operator.word, meta.preprocessor', 5],
  ['Type', 'entity.name.type, entity.name.class, support.type, support.class, storage.type', 3],
]

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const dict = (entries: Record<string, string>) =>
  `<dict>${Object.entries(entries).map(([k, v]) => `<key>${k}</key><string>${esc(v)}</string>`).join('')}</dict>`

// A TextMate theme, which typst's code highlighting reads
export function tmTheme(l: Look): string {
  const p = page(l)
  const settings = [
    `<dict><key>settings</key>${dict({ background: p.code, foreground: l.foreground })}</dict>`,
    ...roles.map(
      ([name, scope, color, style]) =>
        `<dict><key>name</key><string>${name}</string><key>scope</key><string>${esc(scope)}</string><key>settings</key>${dict({ foreground: l.palette[color]!, ...(style ? { fontStyle: style } : {}) })}</dict>`,
    ),
  ]
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>name</key><string>terminal</string><key>settings</key><array>
${settings.join('\n')}
</array></dict></plist>
`
}
