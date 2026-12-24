import * as keep from './keep.ts'
import { slug, stamp } from './names.ts'

// AAC first: it plays everywhere
const types = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
const extensions: Record<string, string> = { 'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/ogg': 'ogg' }

export type Recorded = { file: File; started: number }

export const fileOf = (blob: Blob, started: number, name = ''): Recorded => {
  const type = blob.type.split(';')[0]!
  const file = new File([blob], `${stamp(new Date(started))}-${slug(name) || '录音'}.${extensions[type] ?? 'm4a'}`, { type, lastModified: started })
  return { file, started }
}

type Events = {
  level: (levels: readonly number[], seconds: number) => void
  interrupted: (now: boolean) => void
  unsafe: () => void // the browser keeps no copy
  ended: () => void // the microphone went away
}

export class Recording {
  readonly started = Date.now()
  #recorder: MediaRecorder
  #stream: MediaStream
  #context = new AudioContext()
  #pieces: Blob[] = []
  #kept: Promise<unknown> = Promise.resolve()
  #levels: number[] = []
  #timer: ReturnType<typeof setInterval>
  #wake: WakeLockSentinel | undefined
  #release: () => void = () => {}

  private constructor(stream: MediaStream, events: Events) {
    this.#stream = stream
    const type = types.find(t => MediaRecorder.isTypeSupported(t))
    this.#recorder = new MediaRecorder(stream, { audioBitsPerSecond: 96_000, ...type && { mimeType: type } })
    keep.hold(this.started, new Promise<void>(resolve => { this.#release = resolve }))
    let safe = true
    this.#recorder.ondataavailable = ({ data }) => {
      if (!data.size) return
      this.#pieces.push(data)
      this.#kept = this.#kept.then(() => keep.add(this.started, data)).catch(() => {
        if (safe) events.unsafe()
        safe = false
      })
    }
    this.#recorder.start(2000)

    const analyser = this.#context.createAnalyser()
    analyser.fftSize = 1024
    this.#context.createMediaStreamSource(stream).connect(analyser)
    const samples = new Float32Array(analyser.fftSize)
    const begun = performance.now()
    this.#timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples)
      const power = samples.reduce((sum, s) => sum + s * s, 0) / samples.length
      const decibels = 10 * Math.log10(power + 1e-9)
      this.#levels.push(Math.min(1, Math.max(0, (decibels + 58) / 46)))
      if (this.#levels.length > 400) this.#levels.shift()
      events.level(this.#levels, (performance.now() - begun) / 1000)
    }, 60)

    const track = stream.getAudioTracks()[0]!
    track.onmute = () => events.interrupted(true)
    track.onunmute = () => events.interrupted(false)
    track.onended = () => events.ended()
    void this.#stayAwake()
    document.addEventListener('visibilitychange', this.#stayAwake)
  }

  static async start(events: Events): Promise<Recording> {
    // As it sounds: what cleans up a call also cuts a voice across the room
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 }
    return new Recording(await navigator.mediaDevices.getUserMedia({ audio }), events)
  }

  // A phone that locks itself stops recording. The lock is gone whenever the page was hidden
  #stayAwake = async (): Promise<void> => {
    if (document.visibilityState !== 'visible' || this.#recorder.state === 'inactive') return
    this.#wake = await navigator.wakeLock?.request('screen').catch(() => undefined)
  }

  async #end(): Promise<void> {
    clearInterval(this.#timer)
    document.removeEventListener('visibilitychange', this.#stayAwake)
    if (this.#recorder.state !== 'inactive') {
      await new Promise(resolve => {
        this.#recorder.addEventListener('stop', resolve, { once: true })
        this.#recorder.stop()
      })
    }
    for (const track of this.#stream.getTracks()) track.stop()
    await Promise.allSettled([this.#context.close(), this.#wake?.release(), this.#kept])
  }

  async stop(name: string): Promise<Recorded> {
    await this.#end()
    return fileOf(new Blob(this.#pieces, { type: this.#recorder.mimeType }), this.started, name)
  }

  async discard(): Promise<void> {
    await this.#end()
    await keep.forget(this.started).catch(() => {})
    this.#release()
  }

  // Once the server has it
  release(): void { this.#release() }
}
