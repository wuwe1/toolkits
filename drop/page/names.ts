// What a file's name says, and how times and sizes are written

export type Kind = 'image' | 'audio' | 'video' | 'pdf' | 'text' | 'page' | 'other'

const kinds: Record<Exclude<Kind, 'other'>, string> = {
  image: 'jpg jpeg png gif webp svg avif heic',
  audio: 'mp3 m4a wav opus ogg oga flac aac',
  video: 'mp4 mov m4v webm',
  pdf: 'pdf',
  text: 'txt md json jsonl csv tsv log toml yaml yml xml srt vtt py nix ts js mjs css sh go rs swift opml sums sha256',
  page: 'html htm',
}
const byExtension = new Map(
  Object.entries(kinds).flatMap(([kind, all]) => all.split(' ').map(ext => [ext, kind as Kind] as const)))

export const extension = (name: string): string => /[^.]\.([A-Za-z0-9]{1,12})$/.exec(name)?.[1]?.toLowerCase() ?? ''
export const kindOf = (name: string): Kind => byExtension.get(extension(name)) ?? 'other'

const two = (n: number): string => String(n).padStart(2, '0')

export const stamp = (at: Date): string =>
  `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`

export type Happened = { year: string; month: string; day: string; time: string; what: string }

// 20260102-150405-what.ext, the time left out when nobody knows it
export const happened = (name: string): Happened | undefined => {
  const [, year, month, day, hour, minute, what] =
    /^(\d{4})(0[1-9]|1[0-2])([0-3]\d)-(?:([0-2]\d)([0-5]\d)[0-5]\d-)?(.+)$/.exec(name) ?? []
  if (!year || !month || !day || !what) return undefined
  return { year, month, day, time: hour && minute ? `${hour}:${minute}` : '', what }
}

// A name out of words: no spaces, nothing a file system or a shell minds
export const slug = (words: string, longest = 40): string =>
  [...words.trim().split('\n')[0]!.replace(/[\s/\\:*?"<>|#%\p{Cc}]+/gu, '-')].slice(0, longest).join('').replace(/^[-.]+|[-.]+$/g, '')

export const bytes = (n: number): string => {
  if (n < 1000) return `${n} B`
  let value = n, unit = -1
  while (value >= 999.5 && unit < 4) { value /= 1000; unit++ }
  return `${value < 9.95 ? value.toFixed(1) : Math.round(value)} ${'kMGTP'[unit]}B`
}

export const clock = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
}

export const day = (at: Date, now: Date): string =>
  at.getFullYear() === now.getFullYear()
    ? `${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
    : `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`

export const href = (path: string): string => path.split('/').map(encodeURIComponent).join('/')
