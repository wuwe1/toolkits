export function print(json: unknown): void {
  console.log(JSON.stringify(json, null, 2))
}

export function fail(error: string): number {
  console.error(JSON.stringify({ error }))
  return 1
}
