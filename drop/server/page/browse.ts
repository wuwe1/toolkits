import { make, message, need } from './dom.ts'
import { bytes, day, extension, happened, href, kindOf, type Happened } from './names.ts'
import type { Player } from './player.ts'
import { Viewer } from './viewer.ts'

type Entry = { name: string; dir: boolean; bytes: number; modified: string } // handler.go's entry
type Order = { by: 'name' | 'bytes' | 'modified'; down: boolean }

const collator = new Intl.Collator('zh-CN', { numeric: true })
// An iPhone shows only the first page of a PDF inside another page
const phone = /iPhone|iPad/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1

const here = (): string => decodeURIComponent(location.pathname).replace(/^\/+/, '')

export class Browser {
  #crumbs = need('#path', HTMLElement)
  #list = need('#files', HTMLElement)
  #heads = need('#heads', HTMLElement)
  #filter = need('#filter', HTMLInputElement)
  #count = need('#count', HTMLElement)
  #lamp = need('#lamp', HTMLElement)
  #viewer: Viewer
  #player: Player
  #known = new Map<string, Entry[]>()
  #entries: Entry[] = []
  #shown: Entry[] = []
  #path = here()
  #order: Order = { by: 'name', down: false }
  #log = false // most names here say when
  #asking: AbortController | undefined

  constructor(player: Player) {
    this.#player = player
    player.onchange = () => this.#mark()
    this.#viewer = new Viewer(
      name => {
        // One step back leaves the file, however many were looked at
        if (name) history.replaceState(history.state, '', '#' + encodeURIComponent(name))
        else if (history.state?.over) return history.back()
        else history.replaceState(null, '', location.pathname)
        this.#look()
      },
      name => {
        const all = this.#shown.filter(e => !e.dir && !['audio', 'other'].includes(kindOf(e.name)) && !(phone && kindOf(e.name) === 'pdf'))
        const at = all.findIndex(e => e.name === name)
        return [all[at - 1]?.name, at < 0 ? undefined : all[at + 1]?.name]
      })

    history.scrollRestoration = 'manual'
    addEventListener('popstate', () => { void this.#arrive(history.state?.scroll ?? 0) })
    document.addEventListener('click', event => this.#click(event))
    this.#list.addEventListener('pointerover', ({ target }) => {
      const row = target instanceof Element ? target.closest<HTMLAnchorElement>('a.directory') : null
      if (row) void this.#ask(this.#path + row.dataset['name'] + '/').catch(() => {})
    })
    this.#filter.oninput = () => this.#render()
    this.#heads.onclick = ({ target }) => {
      const by = target instanceof HTMLButtonElement ? target.dataset['by'] as Order['by'] | undefined : undefined
      if (!by) return
      this.#order = { by, down: this.#order.by === by ? !this.#order.down : by !== 'name' }
      this.#render()
    }
    addEventListener('offline', () => this.#lamp.classList.add('off'))
    addEventListener('online', () => { void this.refresh() })
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void this.refresh() })
    void this.#arrive(0)
  }

  // The directory as it is now, the reader left where they were
  async refresh(): Promise<void> {
    const path = this.#path
    try {
      const entries = await this.#ask(path, true)
      if (path === this.#path && JSON.stringify(entries) !== JSON.stringify(this.#entries)) {
        this.#entries = entries
        this.#render()
      }
    } catch { /* the lamp says so */ }
  }

  // Whether the key was one of ours
  key(event: KeyboardEvent): boolean {
    const rows = [...this.#list.querySelectorAll<HTMLAnchorElement>('a.row')]
    const at = rows.indexOf(document.activeElement as HTMLAnchorElement)
    const filtering = document.activeElement === this.#filter
    switch (event.key) {
      case '/': if (filtering) return false; this.#filter.focus(); this.#filter.select(); return true
      case 'ArrowDown': rows[at + 1]?.focus(); return true
      case 'ArrowUp': if (at === 0) this.#filter.focus(); else rows[at - 1]?.focus(); return !filtering
      case 'ArrowLeft': case 'Backspace':
        if (filtering || !this.#path) return false
        this.go(this.#path.replace(/[^/]+\/$/, ''))
        return true
      case 'ArrowRight': if (filtering || !rows[at]?.classList.contains('directory')) return false; rows[at].click(); return true
      case 'Enter': if (!filtering) return false; rows[0]?.click(); return true
      case 'Escape':
        if (!filtering) return false
        if (this.#filter.value) { this.#filter.value = ''; this.#render() } else this.#filter.blur()
        return true
      default: return false
    }
  }

  go(path: string, hash = ''): void {
    history.replaceState({ ...history.state, scroll: scrollY }, '')
    history.pushState(null, '', '/' + href(path) + hash)
    void this.#arrive(0)
  }

  #click(event: MouseEvent): void {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const link = event.target instanceof Element ? event.target.closest('a') : null
    if (!link || link.origin !== location.origin || link.download || link.target) return
    const path = decodeURIComponent(link.pathname).slice(1), name = link.dataset['name']
    if (path.endsWith('/') || path === '') {
      event.preventDefault()
      if (path === this.#path && !link.hash) void this.refresh()
      else this.go(path, link.hash)
      return
    }
    if (!name) return
    const kind = kindOf(name)
    if (kind === 'other') link.download = name // and let the click go on
    else if (kind === 'pdf' && phone) link.target = '_blank'
    else {
      event.preventDefault()
      if (kind === 'audio') return this.#player.open(path)
      if (kind === 'video') this.#player.pause()
      history.replaceState({ ...history.state, scroll: scrollY }, '')
      history.pushState({ over: true, scroll: scrollY }, '', '#' + encodeURIComponent(name))
      this.#look()
    }
  }

  #ask(path: string, again = false): Promise<Entry[]> {
    const known = this.#known.get(path)
    if (known && !again) return Promise.resolve(known)
    return this.#fetch(path, new AbortController().signal)
  }

  async #fetch(path: string, signal: AbortSignal): Promise<Entry[]> {
    let response
    try {
      response = await fetch('/' + href(path), { signal, headers: { Accept: 'application/json' } })
    } catch (error) {
      if (!signal.aborted) this.#lamp.classList.add('off')
      throw signal.aborted ? error : new Error('连不上 hub')
    }
    this.#lamp.classList.remove('off')
    if (!response.ok) throw new Error(({ 403: '没有权限看', 404: '没有这个目录' })[response.status] ?? `hub 出错了（${response.status}）`)
    const entries: Entry[] = await response.json()
    this.#known.set(path, entries)
    return entries
  }

  async #arrive(scroll: number): Promise<void> {
    const from = this.#path, path = here()
    if (path === from && this.#entries.length > 0) return this.#look()
    this.#asking?.abort()
    const { signal } = this.#asking = new AbortController()
    this.#path = path
    this.#filter.value = ''
    this.#filter.blur()
    this.#where()
    const show = (entries: Entry[]): void => {
      this.#entries = entries
      const stamped = entries.filter(e => happened(e.name)).length
      this.#log = stamped > 0 && stamped >= entries.length * .6
      // What happened last, first
      this.#order = { by: 'name', down: this.#log }
      this.#render()
      scrollTo(0, scroll)
      this.#look()
      // Back up, on the directory left
      if (from.startsWith(path) && from !== path) {
        const row = this.#row(from.slice(path.length).split('/')[0]!)
        row?.focus({ preventScroll: true })
        row?.scrollIntoView({ block: 'nearest' })
      }
    }
    const known = this.#known.get(path)
    if (known) show(known)
    else this.#list.classList.add('waiting')
    try {
      const entries = await this.#fetch(path, signal)
      if (signal.aborted) return
      if (!known) show(entries)
      else if (JSON.stringify(entries) !== JSON.stringify(known)) { this.#entries = entries; this.#render() }
    } catch (error) {
      if (signal.aborted || known) return
      this.#entries = []
      this.#shown = []
      this.#heads.hidden = true
      this.#count.textContent = ''
      this.#list.replaceChildren(make('li', { className: 'nothing' }, message(error) + ' ',
        make('button', { type: 'button', textContent: '再试一次', onclick: () => { void this.#arrive(scroll) } })))
    } finally {
      if (!signal.aborted) this.#list.classList.remove('waiting')
    }
  }

  // The file named after the #, over the list
  #look(): void {
    const name = decodeURIComponent(location.hash.slice(1))
    if (name && this.#entries.some(e => e.name === name && !e.dir)) {
      if (name !== this.#viewer.name) this.#viewer.open(this.#path, name)
      this.#row(name)?.scrollIntoView({ block: 'nearest' })
    } else if (this.#viewer.name) {
      const row = this.#row(this.#viewer.name)
      this.#viewer.close()
      row?.focus({ preventScroll: true })
    }
  }

  #row(name: string): HTMLAnchorElement | undefined {
    return [...this.#list.querySelectorAll<HTMLAnchorElement>('a.row')].find(row => row.dataset['name'] === name)
  }

  title(): void { document.title = this.#path.split('/').filter(Boolean).at(-1) ?? 'drop' }

  #where(): void {
    const parts = this.#path.split('/').filter(Boolean)
    this.title()
    this.#crumbs.replaceChildren(...['', ...parts].map((part, i) => {
      const link = make('a', { href: '/' + href(parts.slice(0, i).map(p => p + '/').join('')), textContent: part || '全部' })
      if (i === parts.length) link.ariaCurrent = 'page'
      return link
    }))
    this.#crumbs.scrollLeft = this.#crumbs.scrollWidth
  }

  #mark(): void {
    for (const row of this.#list.querySelectorAll<HTMLAnchorElement>('a.row')) {
      const on = this.#player.path === this.#path + row.dataset['name']
      row.classList.toggle('on', on)
      row.classList.toggle('sounding', on && this.#player.playing)
    }
  }

  #render(): void {
    const words = this.#filter.value.toLowerCase().split(/\s+/).filter(Boolean)
    const { by, down } = this.#order, sign = down ? -1 : 1
    this.#shown = this.#entries
      .filter(({ name }) => words.every(word => name.toLowerCase().includes(word)))
      .sort((a, b) =>
        (this.#log && by === 'name' ? 0 : Number(b.dir) - Number(a.dir))
        || sign * (by === 'bytes' ? a.bytes - b.bytes : by === 'modified' ? Date.parse(a.modified) - Date.parse(b.modified) : collator.compare(a.name, b.name))
        || collator.compare(a.name, b.name))
    this.#count.textContent = words.length ? `${this.#shown.length} / ${this.#entries.length}` : `${this.#entries.length} 项`
    this.#heads.hidden = this.#shown.length === 0
    this.#heads.parentElement!.classList.toggle('log', this.#log)
    for (const head of this.#heads.querySelectorAll<HTMLButtonElement>('button')) {
      const sorted = head.dataset['by'] === by
      head.className = sorted ? down ? 'down' : 'up' : ''
      head.setAttribute('aria-pressed', String(sorted))
    }

    const rows = document.createDocumentFragment(), now = new Date()
    let month = ''
    for (const entry of this.#shown) {
      const was = this.#log ? happened(entry.name) : undefined
      const heading = was ? `${was.year} 年 ${Number(was.month)} 月` : this.#log ? '没有日期' : ''
      if (by === 'name' && heading !== month) rows.append(make('li', { className: 'month', textContent: month = heading }))
      rows.append(make('li', {}, this.#entry(entry, was, now)))
    }
    if (this.#shown.length === 0) rows.append(make('li', { className: 'nothing', textContent: words.length ? '没有对得上的' : '空的' }))
    this.#list.replaceChildren(rows)
    this.#mark()
  }

  #entry({ name, dir, bytes: size, modified }: Entry, was: Happened | undefined, now: Date): HTMLAnchorElement {
    const row = make('a', { className: `row ${dir ? 'directory' : kindOf(name)}`, href: '/' + href(this.#path + name) + (dir ? '/' : ''), title: name })
    row.dataset['name'] = name
    const ext = dir ? '' : extension(name), whole = was?.what ?? name
    const at = new Date(modified)
    row.append(
      make('i', { className: 'mark' }),
      ...this.#log ? [make('span', { className: 'when', textContent: was ? `${was.month}-${was.day} ${was.time}` : '' })] : [],
      make('span', { className: 'name', textContent: ext ? whole.slice(0, -ext.length - 1) : whole }),
      make('span', { className: 'ext', textContent: ext }),
      make('span', { className: 'size', textContent: dir ? '' : bytes(size) }),
      make('time', { dateTime: modified, textContent: day(at, now), title: at.toLocaleString('zh-CN') }))
    return row
  }
}
