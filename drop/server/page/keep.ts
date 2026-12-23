// A recording is kept in the browser as it is made, until the server has it: a closed page, a dead
// battery or a lost line costs at most its last seconds
type Piece = { started: number; blob: Blob }

const open = new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('drop', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('pieces', { autoIncrement: true }).createIndex('started', 'started')
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})
open.catch(() => {}) // a private window may have none: each use says so

const use = async <T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> => {
  const transaction = (await open).transaction('pieces', mode)
  const request = act(transaction.objectStore('pieces'))
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(request?.result)
    transaction.onabort = transaction.onerror = () => reject(transaction.error)
  })
}

export const add = (started: number, blob: Blob): Promise<unknown> => use('readwrite', store => store.add({ started, blob }))

export const forget = (started: number): Promise<unknown> => use('readwrite', store => {
  store.index('started').openCursor(started).onsuccess = event => {
    const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result
    if (!cursor) return
    cursor.delete()
    cursor.continue()
  }
})

const lock = (started: number): string => `recording-${started}`

// Held while a page records and sends, so another tab does not take the recording for a lost one
export const hold = (started: number, until: Promise<unknown>): void => {
  void navigator.locks.request(lock(started), () => until)
}

export const lost = async (): Promise<Map<number, Blob>> => {
  const pieces = await use<Piece[]>('readonly', store => store.getAll() as IDBRequest<Piece[]>) ?? []
  const { held = [] } = await navigator.locks.query()
  const all = new Map<number, Blob[]>()
  for (const { started, blob } of pieces) {
    if (held.some(l => l.name === lock(started))) continue
    all.set(started, [...all.get(started) ?? [], blob])
  }
  return new Map([...all].map(([started, blobs]) => [started, new Blob(blobs, { type: blobs[0]!.type })]))
}
