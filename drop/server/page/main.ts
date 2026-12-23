import { Browser } from './browse.ts'
import { make, message, need } from './dom.ts'
import { Grille } from './grille.ts'
import * as keep from './keep.ts'
import { clock, slug, stamp } from './names.ts'
import { Outbox, type Item } from './outbox.ts'
import { Player } from './player.ts'
import { fileOf, Recording, type Recorded } from './recorder.ts'

const grille = new Grille(need('#grille', HTMLCanvasElement))
const set = need('#set', HTMLElement)
const note = need('#note', HTMLTextAreaElement)
const send = need('#send', HTMLButtonElement)
const picker = need('#picker', HTMLInputElement)
const record = need('#record', HTMLButtonElement)
const time = need('#time', HTMLElement)
const status = need('#status', HTMLElement)
const player = new Player()
const browser = new Browser(player)

let recording: Recording | undefined
let starting = false

const outbox = new Outbox(need('#outbox', HTMLElement), (part, received) => {
  if (!recording) part === undefined ? grille.rest() : grille.progress(part)
  if (received) {
    if (!recording) grille.ripple()
    void browser.refresh()
  }
})

// Words

if (matchMedia('(pointer: coarse)').matches) note.placeholder = '写点什么'
const placeholder = note.placeholder
const fit = (): void => {
  note.style.height = 'auto'
  note.style.height = `${Math.min(note.scrollHeight, 240)}px`
  send.disabled = Boolean(recording) || note.value.trim() === ''
}
const sendNote = (): void => {
  if (send.disabled) return
  const written = note.value
  note.value = ''
  fit()
  const file = new File([written], `${slug(written) || '文字'}.txt`, { lastModified: Date.now() })
  void outbox.send([{ file, path: file.name }])
}
note.oninput = fit
send.onclick = sendNote
note.onkeydown = event => {
  if (event.key !== 'Enter' || event.isComposing) return
  if (recording) { event.preventDefault(); void stop() }
  else if (event.metaKey || event.ctrlKey) { event.preventDefault(); sendNote() }
}

// Files

const sendFiles = (files: Iterable<File>): void => {
  void outbox.send([...files].map(file => ({ file, path: file.name })))
}
need('#pick', HTMLButtonElement).onclick = () => picker.click()
picker.onchange = () => {
  sendFiles(picker.files ?? [])
  picker.value = ''
}

document.onpaste = event => {
  const files = [...event.clipboardData?.files ?? []]
  if (files.length > 0) {
    event.preventDefault()
    return sendFiles(files)
  }
  const target = event.target
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement || recording) return
  note.value += event.clipboardData?.getData('text/plain') ?? ''
  note.focus()
  fit()
}

const within = async (entry: FileSystemEntry, path: string): Promise<Item[]> => {
  if (entry.name.startsWith('.')) return []
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
    return [{ file, path }]
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader(), all: Item[] = []
  for (;;) { // a hundred at a time, until none come
    const some = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (some.length === 0) return all
    for (const one of some) all.push(...await within(one, `${path}/${one.name}`))
  }
}

const carried = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false
let leaving: ReturnType<typeof setTimeout> | undefined
const away = (): void => {
  set.classList.remove('over')
  if (!recording && !outbox.busy) grille.rest()
}
document.ondragover = event => {
  if (!carried(event)) return
  event.preventDefault()
  event.dataTransfer!.dropEffect = 'copy'
  clearTimeout(leaving)
  leaving = setTimeout(away, 150) // dragover comes all the time, dragleave at every element
  set.classList.add('over')
  if (!recording) grille.near(event.clientX, event.clientY)
}
document.ondrop = async event => {
  if (!carried(event)) return
  event.preventDefault()
  clearTimeout(leaving)
  away()
  // Taken now: the list is empty once this function has waited
  const entries = [...event.dataTransfer!.items].map(item => item.webkitGetAsEntry())
  const plain = [...event.dataTransfer!.files].filter((_, i) => !entries[i]?.isDirectory)
  sendFiles(plain)
  for (const folder of entries) {
    if (!folder?.isDirectory) continue
    try {
      const items = await within(folder, `${stamp(new Date())}-${folder.name}`)
      if (items.length === 0) say(`${folder.name} 是空的`)
      else void outbox.send(items, `${folder.name}，${items.length} 个文件`)
    } catch (error) {
      say(`读不了 ${folder.name}：${message(error)}`)
    }
  }
}

// Recording

let saying: ReturnType<typeof setTimeout> | undefined
const say = (...what: (Node | string)[]): void => {
  clearTimeout(saying)
  status.replaceChildren(...what)
  if (!recording) saying = setTimeout(() => status.replaceChildren(), 8000)
}

const sendRecorded = async ({ file, started }: Recorded, after: () => void): Promise<void> => {
  if (await outbox.send([{ file, path: file.name }])) await keep.forget(started).catch(() => {})
  after()
}

let draft = ''
const live = (on: boolean): void => {
  set.classList.toggle('recording', on)
  record.setAttribute('aria-label', on ? '停止并上传' : '录音')
  if (on) {
    draft = note.value
    note.value = ''
    note.placeholder = '给这段录音起个名字，可以不填'
  } else {
    note.value = draft
    note.placeholder = placeholder
    time.textContent = '录音'
    grille.rest()
  }
  fit()
}

const discardButton = (): HTMLButtonElement => {
  const button = make('button', { type: 'button', textContent: '不要了' })
  button.onclick = () => {
    if (button.dataset['sure']) return void discard()
    button.dataset['sure'] = 'yes'
    button.textContent = '再按一次就丢掉'
    setTimeout(() => {
      delete button.dataset['sure']
      button.textContent = '不要了'
    }, 3000)
  }
  return button
}

const start = async (): Promise<void> => {
  if (recording || starting) return
  if (!navigator.mediaDevices || !('MediaRecorder' in window)) return say('这个浏览器不能录音。要用 https 打开这一页。')
  starting = true
  set.classList.add('starting')
  player.pause()
  try {
    recording = await Recording.start({
      level: (levels, seconds) => {
        grille.levels(levels)
        const now = clock(seconds)
        if (time.textContent !== now) document.title = `● ${time.textContent = now}`
      },
      interrupted: now => say(now ? '麦克风被别的 app 占用了，这一段会没有声音' : '正在录音，停下就上传', discardButton()),
      unsafe: () => say('浏览器不让存副本：停止之前别关这一页', discardButton()),
      ended: () => void stop(),
    })
    live(true)
    say(matchMedia('(pointer: coarse)').matches ? '正在录音。别切走、别锁屏，停下就上传' : '正在录音，停下就上传', discardButton())
  } catch (error) {
    const name = error instanceof DOMException ? error.name : ''
    say(name === 'NotAllowedError' ? '没有麦克风权限。在浏览器的网站设置里允许，再按一次。'
      : name === 'NotFoundError' ? '没有找到麦克风。' : `录不了：${message(error)}`)
  } finally {
    starting = false
    set.classList.remove('starting')
  }
}

const finished = (): Recording | undefined => {
  const was = recording
  recording = undefined
  return was
}

const stop = async (): Promise<void> => {
  const name = note.value, was = finished()
  if (!was) return
  live(false)
  say()
  void browser.refresh()
  const recorded = await was.stop(name)
  browser.title()
  if (recorded.file.size === 0) return was.discard()
  void sendRecorded(recorded, () => was.release())
}

const discard = async (): Promise<void> => {
  const was = finished()
  live(false)
  say('丢掉了')
  browser.title()
  await was?.discard()
}

record.onclick = () => void (recording ? stop() : start())

// What a closed page left behind
void keep.lost().then(all => {
  for (const [started, blob] of all) {
    say('上次有一段录音没传完，正在补传')
    void sendRecorded(fileOf(blob, started), () => {})
  }
}).catch(() => {})

// Keys

document.addEventListener('keydown', event => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.defaultPrevented) return
  const target = event.target
  if (document.querySelector('dialog[open]') || target instanceof HTMLTextAreaElement) return
  const typing = target instanceof HTMLInputElement
  const ours = browser.key(event) || !typing && (
    event.key === 'r' ? (record.click(), true)
      : event.key === ' ' && player.path && !(target instanceof HTMLButtonElement) ? (player.toggle(), true)
        : false)
  if (ours) event.preventDefault()
})

addEventListener('beforeunload', event => { if (recording || outbox.busy) event.preventDefault() })
fit()
