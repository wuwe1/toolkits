import { make, need } from './dom.ts'
import { clock, happened, href } from './names.ts'

const speeds = [1, 1.25, 1.5, 2]

// One recording at a time, on the dial at the foot of the page, whatever directory is shown above it
export class Player {
  #dock = need('#player', HTMLElement)
  #audio = make('audio', { preload: 'metadata' })
  #play = need('#play', HTMLButtonElement)
  #dial = need('#dial', HTMLInputElement)
  #at = need('#at', HTMLElement)
  #of = need('#of', HTMLElement)
  #title = need('#playing', HTMLElement)
  #speed = need('#speed', HTMLButtonElement)
  #turning = false
  path = ''
  onchange: () => void = () => {}

  constructor() {
    const audio = this.#audio
    this.#play.onclick = () => this.toggle()
    need('#back', HTMLButtonElement).onclick = () => this.skip(-15)
    need('#ahead', HTMLButtonElement).onclick = () => this.skip(30)
    need('#eject', HTMLButtonElement).onclick = () => this.close()
    this.#speed.onclick = () => {
      audio.defaultPlaybackRate = audio.playbackRate = speeds[(speeds.indexOf(audio.playbackRate) + 1) % speeds.length]!
      this.#speed.textContent = `${audio.playbackRate}×`
    }
    this.#dial.oninput = () => {
      this.#turning = true
      this.#at.textContent = clock(Number(this.#dial.value))
      this.#needle()
    }
    this.#dial.onchange = () => {
      this.#turning = false
      audio.currentTime = Number(this.#dial.value)
    }
    audio.onplay = audio.onpause = () => {
      this.#dock.classList.toggle('playing', !audio.paused)
      this.#play.setAttribute('aria-label', audio.paused ? '播放' : '暂停')
      this.onchange()
    }
    audio.ontimeupdate = () => this.#show()
    audio.ondurationchange = () => this.#show()
    audio.onended = () => localStorage.removeItem(this.#key())
    audio.onerror = () => {
      if (!audio.src) return
      this.#dock.classList.add('failed')
      this.#of.replaceChildren(make('a', { href: audio.src, download: '', textContent: '这个浏览器放不了，下载' }))
    }
    audio.onloadedmetadata = () => {
      const was = Number(localStorage.getItem(this.#key()))
      if (was > 10 && was < audio.duration - 10) audio.currentTime = was
    }
    addEventListener('pagehide', () => this.#remember())
    if ('mediaSession' in navigator) {
      navigator.mediaSession.setActionHandler('seekbackward', () => this.skip(-15))
      navigator.mediaSession.setActionHandler('seekforward', () => this.skip(30))
      navigator.mediaSession.setActionHandler('seekto', ({ seekTime }) => { if (seekTime !== undefined) audio.currentTime = seekTime })
    }
  }

  get playing(): boolean { return !this.#audio.paused }

  open(path: string): void {
    if (path === this.path) return this.toggle()
    this.#remember()
    this.path = path
    const name = path.slice(path.lastIndexOf('/') + 1), was = happened(name)
    this.#title.textContent = was ? `${was.month}-${was.day} ${was.time}　${was.what}` : name
    this.#title.title = name
    this.#dock.classList.remove('failed')
    this.#dock.hidden = false
    document.body.classList.add('docked')
    this.#dial.value = '0'
    this.#at.textContent = '0:00'
    this.#of.textContent = ''
    this.#audio.src = '/' + href(path)
    void this.#audio.play().catch(() => {}) // onerror says why
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: was?.what ?? name })
    this.onchange()
  }

  toggle(): void {
    if (this.#audio.paused) void this.#audio.play().catch(() => {})
    else this.#audio.pause()
  }

  skip(seconds: number): void { this.#audio.currentTime = Math.max(0, this.#audio.currentTime + seconds) }
  pause(): void { this.#audio.pause() }

  close(): void {
    this.#remember()
    this.#audio.pause()
    this.#audio.removeAttribute('src')
    this.#audio.load()
    this.path = ''
    this.#dock.hidden = true
    document.body.classList.remove('docked')
    this.onchange()
  }

  #key(): string { return 'heard ' + this.path }

  // Where listening stopped: a talk takes more than one sitting
  #remember(): void {
    const { currentTime, duration } = this.#audio
    if (!this.path || !(duration > 120)) return
    if (currentTime > 10 && currentTime < duration - 10) localStorage.setItem(this.#key(), String(Math.floor(currentTime)))
    else localStorage.removeItem(this.#key())
  }

  #show(): void {
    const { currentTime, duration } = this.#audio
    if (Number.isFinite(duration)) {
      this.#dial.max = String(duration)
      this.#of.textContent = clock(duration)
    }
    if (this.#turning) return
    this.#dial.value = String(currentTime)
    this.#at.textContent = clock(currentTime)
    this.#dial.setAttribute('aria-valuetext', clock(currentTime))
    this.#needle()
  }

  #needle(): void {
    this.#dial.style.setProperty('--at', String(Number(this.#dial.value) / (Number(this.#dial.max) || 1)))
  }
}
