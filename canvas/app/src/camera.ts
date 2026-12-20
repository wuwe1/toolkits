/** Where the canvas is looked at from: a pan and a zoom. */
export type View = { x: number; y: number; k: number };

/**
 * Pans and zooms one world inside a viewport, by touch, trackpad and mouse. It writes the
 * transform straight to the world's style: a gesture moves sixty times a second, and React has no
 * part in that.
 *
 * Touch follows the fingers: one drags, two pinch about their midpoint and carry it along. The
 * first finger has to move past SLOP before the canvas does, so a shaky tap leaves it still.
 *
 * Until someone moves it, the camera keeps the whole world fitted, as the world and the viewport
 * change size: pictures and live updates arrive after the first frame. `auto` says it still does.
 */
export class Camera {
  static readonly SLOP = 6;
  /** How long, in ms, the view stays still before the world is painted sharp again. */
  static readonly SETTLE = 200;
  view: View;
  auto = false;
  private pointers = new Map<number, { x: number; y: number }>();
  private start: { x: number; y: number } | null = null;
  private pinch: { distance: number; x: number; y: number } | null = null;
  private gestureScale = 1;
  private settle: ReturnType<typeof setTimeout> | undefined;
  private readonly viewport: HTMLElement;
  private readonly world: HTMLElement;
  private readonly onChange: (view: View, auto: boolean) => void;

  constructor(viewport: HTMLElement, world: HTMLElement, view: View | undefined, onChange: (view: View, auto: boolean) => void) {
    this.viewport = viewport;
    this.world = world;
    this.onChange = onChange;
    this.view = view ?? { x: 0, y: 0, k: 1 };
    if (view) this.apply();
    else {
      this.auto = true;
      this.fit();
    }
  }

  apply(auto = false) {
    this.auto = auto;
    const { x, y, k } = this.view;
    this.world.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
    // Without a layer of its own, every frame of a pan or a pinch painted every picture again.
    // Chrome keeps such a layer's pixels at the scale they were painted at, so a view
    // zoomed in stays blurry until the layer goes; it goes once the view has been still a moment.
    this.world.style.willChange = "transform";
    clearTimeout(this.settle);
    this.settle = setTimeout(() => (this.world.style.willChange = ""), Camera.SETTLE);
    // What on the canvas keeps a readable size as it zooms out reads this (Flow.tsx).
    this.world.style.setProperty("--zoom", String(k));
    this.onChange(this.view, auto);
  }

  /** The whole world in the viewport, never larger than life. */
  fit() {
    const w = this.world.offsetWidth;
    const h = this.world.offsetHeight;
    if (!w || !h || !this.viewport.clientWidth) return;
    const k = Math.min(this.viewport.clientWidth / w, this.viewport.clientHeight / h, 1);
    this.view = { x: (this.viewport.clientWidth - w * k) / 2, y: Math.max(0, (this.viewport.clientHeight - h * k) / 2), k };
    this.apply(true);
  }

  /** Zooms about the middle of the viewport. */
  zoomBy(factor: number) {
    const { left, top, width, height } = this.viewport.getBoundingClientRect();
    this.zoomAt(left + width / 2, top + height / 2, factor);
  }

  zoomTo(k: number) {
    this.zoomBy(k / this.view.k);
  }

  /** Moves and zooms so `box` (screen coordinates) fills most of `area`, never past life size. */
  frame(box: DOMRect, area: { left: number; right: number; top: number; bottom: number }) {
    const factor = Math.min((area.right - area.left) * 0.9 / box.width, (area.bottom - area.top) * 0.9 / box.height, 1 / this.view.k);
    const { left, top } = this.viewport.getBoundingClientRect();
    const k = this.view.k * factor;
    // Where the box's world origin lands after zooming, then shift it to the middle of `area`.
    const wx = (box.left - left - this.view.x) / this.view.k;
    const wy = (box.top - top - this.view.y) / this.view.k;
    this.view = {
      k,
      x: (area.left + area.right) / 2 - left - (wx + box.width / this.view.k / 2) * k,
      y: (area.top + area.bottom) / 2 - top - (wy + box.height / this.view.k / 2) * k,
    };
    this.apply();
  }

  zoomAt(cx: number, cy: number, factor: number) {
    const v = this.view;
    const k = Math.min(4, Math.max(0.02, v.k * factor));
    const { left, top } = this.viewport.getBoundingClientRect();
    v.x = cx - left - ((cx - left - v.x) * k) / v.k;
    v.y = cy - top - ((cy - top - v.y) * k) / v.k;
    v.k = k;
    this.apply();
  }

  /** Moves the view so `box` (screen coordinates) is centered in `area`. */
  center(box: DOMRect, area: { left: number; right: number; top: number; bottom: number }) {
    this.view.x += (area.left + area.right) / 2 - (box.left + box.width / 2);
    this.view.y += (area.top + area.bottom) / 2 - (box.top + box.height / 2);
    this.apply();
  }

  readonly wheel = (event: WheelEvent) => {
    event.preventDefault();
    // A trackpad pinch sends small deltas, a mouse wheel large ones; cap each step so both feel alike.
    if (event.ctrlKey || event.metaKey) return this.zoomAt(event.clientX, event.clientY, Math.exp(-Math.max(-25, Math.min(25, event.deltaY)) * 0.01));
    this.view.x -= event.deltaX;
    this.view.y -= event.deltaY;
    this.apply();
  };

  private spread() {
    const [a, b] = [...this.pointers.values()];
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  readonly pointerDown = (event: PointerEvent) => {
    // A mouse selects text and opens things on a board; it pans from the empty canvas.
    if (event.pointerType === "mouse" && (event.target as Element).closest("[data-board]")) return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.viewport.setPointerCapture(event.pointerId);
    this.start = this.pointers.size === 1 ? { x: event.clientX, y: event.clientY } : null;
    this.pinch = this.pointers.size === 2 ? this.spread() : null;
  };

  readonly pointerMove = (event: PointerEvent) => {
    const before = this.pointers.get(event.pointerId);
    if (!before) return;
    const now = { x: event.clientX, y: event.clientY };
    if (this.start) {
      if (Math.hypot(now.x - this.start.x, now.y - this.start.y) < Camera.SLOP) return;
      this.start = null;
      this.pointers.set(event.pointerId, now);
      return;
    }
    this.pointers.set(event.pointerId, now);
    if (this.pointers.size === 1) {
      this.view.x += now.x - before.x;
      this.view.y += now.y - before.y;
      return this.apply();
    }
    if (!this.pinch || this.pointers.size !== 2) return;
    const next = this.spread();
    this.view.x += next.x - this.pinch.x;
    this.view.y += next.y - this.pinch.y;
    this.zoomAt(next.x, next.y, next.distance / this.pinch.distance);
    this.pinch = next;
  };

  readonly pointerUp = (event: PointerEvent) => {
    this.pointers.delete(event.pointerId);
    this.start = null;
    this.pinch = this.pointers.size === 2 ? this.spread() : null;
  };

  // Safari reports a trackpad pinch as gesture events. On a touch screen it sends them for a pinch
  // too, alongside the pointer events above, which already zoom; those are left alone.
  readonly gestureStart = (event: Event) => {
    event.preventDefault();
    this.gestureScale = 1;
  };

  readonly gestureChange = (event: Event) => {
    event.preventDefault();
    if (this.pointers.size) return;
    const gesture = event as Event & { scale: number; clientX: number; clientY: number };
    this.zoomAt(gesture.clientX, gesture.clientY, gesture.scale / this.gestureScale);
    this.gestureScale = gesture.scale;
  };

  attach(): () => void {
    const listeners: [string, EventListener, AddEventListenerOptions?][] = [
      ["wheel", this.wheel as EventListener, { passive: false }],
      ["pointerdown", this.pointerDown as EventListener],
      ["pointermove", this.pointerMove as EventListener],
      ["pointerup", this.pointerUp as EventListener],
      ["pointercancel", this.pointerUp as EventListener],
      ["gesturestart", this.gestureStart],
      ["gesturechange", this.gestureChange],
    ];
    for (const [name, listener, options] of listeners) this.viewport.addEventListener(name, listener, options);
    const resized = new ResizeObserver(() => this.auto && this.fit());
    resized.observe(this.world);
    resized.observe(this.viewport);
    return () => {
      for (const [name, listener] of listeners) this.viewport.removeEventListener(name, listener);
      resized.disconnect();
      clearTimeout(this.settle);
    };
  }
}
