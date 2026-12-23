type Received = { name: string; bytes: number }

const need = <T extends Element>(selector: string, type: new () => T): T => {
  const found = document.querySelector(selector)
  if (!(found instanceof type)) throw new Error(`no ${selector}`)
  return found
}

const form = need('#drop', HTMLFormElement)
const text = need('#drop textarea', HTMLTextAreaElement)
const picker = need('#drop input', HTMLInputElement)
const button = need('#drop button', HTMLButtonElement)
const sent = need('#sent', HTMLUListElement)

// XMLHttpRequest, as fetch does not say how much of a body has gone
const put = (file: File, progress: (part: number) => void): Promise<Received> =>
  new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('PUT', '/inbox/' + encodeURIComponent(file.name))
    request.setRequestHeader('Last-Modified', new Date(file.lastModified).toUTCString())
    request.upload.onprogress = event => progress(event.loaded / event.total)
    request.onerror = () => reject(new Error('连不上'))
    request.onload = () => {
      if (request.status !== 201) return reject(new Error(`${request.status} ${request.responseText}`))
      const kept: Received = JSON.parse(request.responseText)
      if (kept.bytes === file.size) resolve(kept)
      else reject(new Error(`只收到 ${kept.bytes} 字节，应有 ${file.size}`))
    }
    request.send(file)
  })

const send = async (file: File): Promise<boolean> => {
  const row = document.createElement('li')
  const bar = document.createElement('progress')
  row.append(file.name, bar)
  sent.prepend(row)
  try {
    const kept = await put(file, part => { bar.value = part })
    const link = document.createElement('a')
    link.href = '/inbox/' + encodeURIComponent(kept.name)
    link.textContent = kept.name
    row.replaceChildren('已收到 ', link)
    return true
  } catch (error) {
    const again = document.createElement('button')
    again.type = 'button'
    again.textContent = '重试'
    again.onclick = () => { row.remove(); void sendAll([file]) }
    row.className = 'failed'
    row.replaceChildren(`${file.name}：${error instanceof Error ? error.message : error} `, again)
    return false
  }
}

let last: Promise<unknown> = Promise.resolve()
let waiting = 0
// One after another: together they only share the line
const sendAll = (files: Iterable<File>): Promise<unknown> => {
  for (const file of files) {
    waiting++
    last = last.then(() => send(file)).finally(() => { waiting-- })
  }
  return last
}
window.addEventListener('beforeunload', event => { if (waiting > 0) event.preventDefault() })

text.oninput = () => { button.disabled = text.value.trim() === '' }
form.onsubmit = event => {
  event.preventDefault()
  const written = text.value
  const file = new File([written], 'text.txt', { lastModified: Date.now() })
  text.value = ''
  button.disabled = true
  void sendAll([file])
}
picker.onchange = () => {
  void sendAll([...picker.files ?? []])
  picker.value = ''
}
document.onpaste = event => {
  const files = [...event.clipboardData?.files ?? []]
  if (files.length === 0) return
  event.preventDefault()
  void sendAll(files)
}
document.ondragover = event => {
  event.preventDefault()
  document.body.classList.add('over')
}
document.ondragleave = event => { if (!event.relatedTarget) document.body.classList.remove('over') }
document.ondrop = event => {
  event.preventDefault()
  document.body.classList.remove('over')
  const items = [...event.dataTransfer?.items ?? []].filter(item => item.kind === 'file')
  const folders = items.filter(item => item.webkitGetAsEntry()?.isDirectory)
  if (folders.length > 0) {
    const row = document.createElement('li')
    row.className = 'failed'
    row.textContent = '文件夹请压缩后再拖，或直接拷进共享里的 inbox'
    sent.prepend(row)
  }
  void sendAll(items.filter(item => !folders.includes(item)).flatMap(item => item.getAsFile() ?? []))
}
