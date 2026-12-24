import { make, message, need } from './dom.ts'
import { bytes, href, kindOf } from './names.ts'

const most = 1_000_000 // of a text

// Shows a file over its directory, and the next one of those that can be shown
export class Viewer {
  #dialog = need('#viewer', HTMLDialogElement)
  #title = need('#viewing', HTMLElement)
  #body = need('#view', HTMLElement)
  #download = need('#download', HTMLAnchorElement)
  #before = need('#before', HTMLButtonElement)
  #after = need('#after', HTMLButtonElement)
  #loading: AbortController | undefined
  name = ''

  // go: to another file, or with none back to the directory
  constructor(go: (name?: string) => void, neighbours: (name: string) => [string | undefined, string | undefined]) {
    const step = (which: 0 | 1) => (): void => {
      const next = neighbours(this.name)[which]
      if (next) go(next)
    }
    this.#before.onclick = step(0)
    this.#after.onclick = step(1)
    need('#close', HTMLButtonElement).onclick = () => go()
    this.#dialog.oncancel = event => { event.preventDefault(); go() }
    this.#dialog.onclick = event => { if (event.target === this.#dialog || event.target === this.#body) go() }
    this.#dialog.onkeydown = event => {
      if (event.target instanceof HTMLVideoElement || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'ArrowLeft') step(0)()
      else if (event.key === 'ArrowRight') step(1)()
      else return
      event.preventDefault()
    }
    let from: Touch | undefined
    this.#body.addEventListener('touchstart', ({ touches }) => { from = touches.length === 1 ? touches[0] : undefined }, { passive: true })
    this.#body.addEventListener('touchend', ({ changedTouches: [to] }) => {
      if (!from || !to || (visualViewport?.scale ?? 1) > 1.05) return
      const x = to.clientX - from.clientX, y = to.clientY - from.clientY
      if (Math.abs(x) > 60 && Math.abs(x) > 2 * Math.abs(y)) step(x > 0 ? 0 : 1)()
    }, { passive: true })
    this.#neighbours = neighbours
  }
  #neighbours: (name: string) => [string | undefined, string | undefined]

  open(directory: string, name: string): void {
    this.#loading?.abort()
    this.#loading = new AbortController()
    this.name = name
    const source = '/' + href(directory + name)
    this.#title.textContent = name
    this.#download.href = source
    this.#download.download = name
    const [before, after] = this.#neighbours(name)
    this.#before.disabled = !before
    this.#after.disabled = !after
    this.#body.className = kindOf(name)
    this.#body.replaceChildren()
    this.#body.scrollTop = 0
    switch (kindOf(name)) {
      case 'image': this.#body.append(make('img', { src: source, alt: name, onerror: () => this.#cannot() })); break
      case 'video': this.#body.append(make('video', { src: source, controls: true, autoplay: true, playsInline: true, onerror: () => this.#cannot() })); break
      case 'pdf': case 'page': this.#body.append(make('iframe', { src: source, title: name })); break
      case 'text': void this.#text(source, name, this.#loading.signal); break
      default: this.#cannot()
    }
    if (!this.#dialog.open) this.#dialog.showModal()
  }

  close(): void {
    this.#loading?.abort()
    this.name = ''
    this.#body.replaceChildren() // stops a video
    this.#dialog.close()
  }

  #cannot(): void {
    this.#body.className = 'other'
    this.#body.replaceChildren(make('p', { textContent: '这个浏览器看不了这种文件，请下载。' }))
  }

  async #text(source: string, name: string, signal: AbortSignal): Promise<void> {
    try {
      const response = await fetch(source, { signal, headers: { Range: `bytes=0-${most - 1}` } })
      const whole = Number(/\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')?.[1] ?? 0)
      // An empty file has no first byte to ask for
      if (!response.ok && !(response.status === 416 && whole === 0)) throw new Error(`${response.status}`)
      let text = response.ok ? await response.text() : ''
      if (name.endsWith('.json') && whole <= most) {
        try { text = JSON.stringify(JSON.parse(text), undefined, 2) } catch { /* as it is */ }
      }
      this.#body.append(make('pre', { textContent: text || '空的', tabIndex: 0 }))
      if (whole > most) this.#body.append(make('p', { textContent: `只显示了前 ${bytes(most)}，全部有 ${bytes(whole)}。` }))
    } catch (error) {
      if (!signal.aborted) this.#body.replaceChildren(make('p', { textContent: `打不开：${message(error)}` }))
    }
  }
}
