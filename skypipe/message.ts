// What skypipe sends: the text in pieces Skydive's composer will take, each headed by where it came
// from, so the model can tell a file's words from the user's own.

export const defaultLimit = 8000

export function header(label: string, index: number, count: number): string {
  return count > 1 ? `[skypipe: ${label} ${index}/${count}]` : `[skypipe: ${label}]`
}

// Pieces of at most limit code points, cut after a newline where one is near enough, so a line
// stays whole unless it alone is longer than a piece
export function split(text: string, limit: number): string[] {
  if (limit < 1) throw new Error('limit must be at least 1')
  const chars = Array.from(text)
  const pieces: string[] = []
  let start = 0
  while (start < chars.length) {
    let end = Math.min(start + limit, chars.length)
    if (end < chars.length) {
      const newline = chars.lastIndexOf('\n', end - 1)
      if (newline >= start + limit / 2) end = newline + 1
    }
    pieces.push(chars.slice(start, end).join(''))
    start = end
  }
  return pieces
}

// The messages to send, header included, each within limit code points
export function messages(text: string, label: string, limit = defaultLimit): string[] {
  const body = text.replace(/\s+$/, '')
  if (body.trim() === '') throw new Error('nothing to send: the input is empty')
  // Room for the longest header there could be, with the newline after it
  const room = limit - Array.from(header(label, 9999, 9999)).length - 1
  if (room < 1) throw new Error(`limit ${limit} leaves no room after the header`)
  const pieces = split(body, room)
  return pieces.map((p, i) => `${header(label, i + 1, pieces.length)}\n${p}`)
}
