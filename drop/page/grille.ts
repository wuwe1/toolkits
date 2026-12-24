import { still } from './dom.ts'

// The loudspeaker's holes are the display: every state is a size for each hole, 0 to 1
type Field = (column: number, row: number, x: number, y: number) => number

const pitch = 11, small = 1.7, large = 4.3

export class Grille {
  #canvas: HTMLCanvasElement
  #context: CanvasRenderingContext2D
  #columns = 0
  #rows = 0
  #now = new Float32Array()
  #running = false
  #field: Field = () => 0
  #signal = false
  #ripple = Infinity

  constructor(canvas: HTMLCanvasElement) {
    const context = canvas.getContext('2d')
    if (!context) throw new Error('no canvas')
    this.#canvas = canvas
    this.#context = context
    new ResizeObserver(() => this.#fit()).observe(canvas)
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.#wake())
  }

  get columns(): number { return this.#columns }

  rest(): void { this.#show(() => 0) }

  progress(part: number): void {
    this.#show(column => Math.min(1, Math.max(0, part * this.#columns - column)))
  }

  // The newest level on the right
  levels(all: readonly number[]): void {
    const middle = (this.#rows - 1) / 2
    this.#show((column, row) => {
      const level = all[all.length - this.#columns + column]
      if (level === undefined) return 0
      return Math.min(1, Math.max(0, level * (middle + 1) - Math.abs(row - middle) + .35))
    }, true)
  }

  near(clientX: number, clientY: number): void {
    const box = this.#canvas.getBoundingClientRect()
    // From anywhere on the page the nearest holes answer
    const px = Math.min(box.width, Math.max(0, clientX - box.left)), py = Math.min(box.height, Math.max(0, clientY - box.top))
    this.#show((_, __, x, y) => Math.max(0, 1 - Math.hypot(x - px, y - py) / 110))
  }

  // Received
  ripple(): void {
    if (still.matches) return
    this.#ripple = performance.now()
    this.#wake()
  }

  #show(field: Field, signal = false): void {
    this.#field = field
    this.#signal = signal
    this.#wake()
  }

  #fit(): void {
    const { clientWidth: width, clientHeight: height } = this.#canvas
    this.#canvas.width = width * devicePixelRatio
    this.#canvas.height = height * devicePixelRatio
    this.#columns = Math.floor(width / pitch)
    this.#rows = Math.floor(height / pitch)
    this.#now = new Float32Array(this.#columns * this.#rows)
    this.#wake()
  }

  #wake(): void {
    if (this.#running) return
    this.#running = true
    requestAnimationFrame(this.#draw)
  }

  #draw = (time: number): void => {
    const context = this.#context, { clientWidth: width, clientHeight: height } = this.#canvas
    const style = getComputedStyle(this.#canvas)
    const left = (width - (this.#columns - 1) * pitch) / 2, top = (height - (this.#rows - 1) * pitch) / 2
    const ink = style.color, signal = style.caretColor // where the style sheet puts --signal, worked out
    const wave = (time - this.#ripple) * .9
    const passing = wave < width + 200
    let moving = passing
    context.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0)
    context.clearRect(0, 0, width, height)
    for (let row = 0, i = 0; row < this.#rows; row++) {
      for (let column = 0; column < this.#columns; column++, i++) {
        const x = left + column * pitch, y = top + row * pitch
        let goal = this.#field(column, row, x, y)
        if (passing) goal = Math.max(goal, Math.exp(-(((x - wave + 60) / 34) ** 2)) * .8)
        const was = this.#now[i]!
        let is = still.matches ? goal : was + (goal - was) * (goal > was ? .45 : .16)
        if (Math.abs(goal - is) < .01) is = goal
        else moving = true
        this.#now[i] = is
        context.fillStyle = this.#signal && is > .3 ? signal : ink
        context.beginPath()
        context.arc(x, y, small + (large - small) * is, 0, 2 * Math.PI)
        context.fill()
      }
    }
    if (moving) requestAnimationFrame(this.#draw)
    else this.#running = false
  }
}
