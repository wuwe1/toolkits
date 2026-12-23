import { make, message } from './dom.ts'
import { bytes, href, kindOf } from './names.ts'

export type Item = { file: File; path: string } // path: under the inbox
type Received = { name: string; bytes: number }

class Refused extends Error {}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

// XMLHttpRequest, as fetch does not say how much of a body has gone
const put = ({ file, path }: Item, signal: AbortSignal, sent: (bytes: number) => void): Promise<Received> =>
  new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('PUT', '/inbox/' + href(path))
    request.setRequestHeader('Last-Modified', new Date(file.lastModified).toUTCString())
    request.upload.onprogress = event => sent(event.loaded)
    request.onerror = () => reject(new Error('连不上 hub'))
    request.onabort = () => reject(new DOMException('', 'AbortError'))
    request.onload = () => {
      if (request.status !== 201) return reject(new Refused(`hub 没收：${request.status} ${request.responseText.trim()}`))
      const kept: Received = JSON.parse(request.responseText)
      if (kept.bytes === file.size) resolve(kept)
      else reject(new Refused(`只收到 ${kept.bytes} 字节，应有 ${file.size}`))
    }
    signal.addEventListener('abort', () => request.abort(), { once: true })
    request.send(file)
  })

const putPatiently = async (item: Item, signal: AbortSignal, sent: (bytes: number) => void): Promise<Received> => {
  for (const wait of [1000, 3000, 8000]) {
    try {
      return await put(item, signal, sent)
    } catch (error) {
      if (error instanceof Refused || signal.aborted) throw error
      sent(0)
      await sleep(wait)
      signal.throwIfAborted()
    }
  }
  return put(item, signal, sent)
}

type Batch = { items: Item[]; label: string; row: HTMLLIElement; stop: AbortController; settle: (all: boolean) => void }

// What one gesture gave is one row, whether a note or a folder of a thousand files
export class Outbox {
  #list: HTMLElement
  #changed: (part: number | undefined, received: boolean) => void
  #queue: Promise<unknown> = Promise.resolve()
  #waiting = 0

  constructor(list: HTMLElement, changed: (part: number | undefined, received: boolean) => void) {
    this.#list = list
    this.#changed = changed
  }

  get busy(): boolean { return this.#waiting > 0 }

  // Whether every item got there; a failure stays in its row, to be tried again
  send(items: Item[], label = items.length === 1 ? items[0]!.file.name : `${items.length} 个文件`): Promise<boolean> {
    if (items.length === 0) return Promise.resolve(true)
    return new Promise(settle => {
      const batch = { items, label, row: make('li'), stop: new AbortController(), settle }
      this.#list.prepend(batch.row)
      this.#enqueue(batch)
    })
  }

  #enqueue(batch: Batch): void {
    this.#waiting++
    this.#say(batch, '等着传', '取消', () => { batch.stop.abort(); this.#drop(batch) })
    this.#queue = this.#queue.then(() => this.#run(batch)).finally(() => { this.#waiting-- })
  }

  #say({ row, label }: Batch, state: string, action?: string, act?: () => void): void {
    row.className = ''
    row.replaceChildren(make('span', { className: 'what', textContent: label }), make('span', { className: 'state', textContent: state }))
    if (action && act) row.append(make('button', { type: 'button', textContent: action, onclick: act }))
  }

  #drop(batch: Batch): void {
    batch.row.remove()
    batch.settle(false)
  }

  async #run(batch: Batch): Promise<void> {
    const { items, stop: { signal } } = batch
    if (signal.aborted) return
    const total = items.reduce((sum, { file }) => sum + file.size, 0), gone = new Map<Item, number>()
    const begun = performance.now()
    this.#say(batch, '0%', '取消', () => batch.stop.abort())
    const state = batch.row.querySelector('.state')!
    const progress = (): void => {
      const now = [...gone.values()].reduce((sum, n) => sum + n, 0), part = total ? Math.min(1, now / total) : 1
      const speed = now / (performance.now() - begun) * 1000, left = (total - now) / speed
      state.textContent = `${Math.floor(part * 100)}%` + (left > 3 && now > 0 ? `，${bytes(speed)}/s，还要 ${left < 90 ? `${Math.ceil(left)} 秒` : `${Math.ceil(left / 60)} 分钟`}` : '')
      this.#changed(part, false)
    }
    progress()
    const failed: Item[] = [], received: Received[] = [], left = [...items]
    let why: unknown
    // Several at a time, for the many small files of a folder
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let item = left.shift(); item && !signal.aborted; item = left.shift()) {
        const current = item
        try {
          received.push(await putPatiently(current, signal, sent => { gone.set(current, Math.min(sent, current.file.size)); progress() }))
          gone.set(current, current.file.size)
        } catch (error) {
          gone.delete(current)
          failed.push(current)
          why = error
        }
      }
    }))
    this.#changed(undefined, received.length > 0)
    if (signal.aborted) return this.#drop(batch)
    if (failed.length > 0) {
      this.#say(batch, `${items.length > 1 ? `${failed.length} 个没传成，` : ''}${message(why)}`, '重试', () => {
        this.#enqueue({ ...batch, items: failed, stop: new AbortController() })
      })
      batch.row.className = 'failed'
      return
    }
    const [top, inside] = received[0]!.name.split('/') as [string, string?]
    const link = make('a', { href: '/inbox/', textContent: batch.label })
    if (inside) link.href += href(top) + '/'
    else if (items.length === 1) {
      link.textContent = link.dataset['name'] = top
      link.href += (kindOf(top) === 'audio' ? '' : '#') + href(top)
    }
    this.#say(batch, '已收到')
    batch.row.querySelector('.what')!.replaceChildren(link)
    setTimeout(() => {
      batch.row.classList.add('leaving')
      setTimeout(() => batch.row.remove(), 400)
    }, 9000)
    batch.settle(true)
  }
}
