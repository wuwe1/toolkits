import { type Area, between, type Box, centered, framing, opening, type View, zoomed } from "@/geometry";

export type { View } from "@/geometry";

/** Below this zoom a name inside the world is a few pixels tall: what is only text there is hidden (content.css). */
const FAR = 0.2;

const still = matchMedia("(prefers-reduced-motion: reduce)");

/**
 * Pans and zooms one world inside a viewport, by touch, trackpad, mouse and keyboard. It writes
 * the transform straight to the world's style: a gesture moves sixty times a second, and React
 * has no part in that.
 *
 * A press anywhere may become a drag once it moves past the slop, and only then takes the
 * pointer: until then it is still a click on whatever is under it. `dragged` tells the click that
 * ends a drag from one that is meant.
 *
 * Until someone moves it, the camera keeps the world fitted, as the world and the viewport change
 * size: pictures and live updates arrive after the first frame. `auto` says it still does.
 */
export class Camera {
  static readonly SLOP = { mouse: 3, touch: 8 };
  /** How long, in ms, the view stays still before the world is painted sharp again. */
  static readonly SETTLE = 200;
  view: View;
  auto = false;
  /** How it is kept fitted: as a page opens, until someone asks for the whole of it. */
  private fitting = opening;
  dragged = false;
  /** What the panels over the viewport cover, on each side. */
  insets: Area = { left: 0, top: 0, right: 0, bottom: 0 };
  private pointers = new Map<number, { x: number; y: number }>();
  private start: { x: number; y: number; slop: number } | null = null;
  private pinch: { distance: number; x: number; y: number } | null = null;
  /** The last moments of a drag, to go on at its speed when a finger lets go. */
  private trail: { x: number; y: number; at: number }[] = [];
  private motion = 0;
  private gestureScale = 1;
  private settle: ReturnType<typeof setTimeout> | undefined;
  private readonly viewport: HTMLElement;
  private readonly world: HTMLElement;
  private readonly onChange: (view: View, auto: boolean) => void;

  constructor(viewport: HTMLElement, world: HTMLElement, insets: Area, view: View | undefined, onChange: (view: View, auto: boolean) => void) {
    this.viewport = viewport;
    this.world = world;
    this.insets = insets;
    this.onChange = onChange;
    this.view = view ?? { x: 0, y: 0, k: 1 };
    if (view) this.apply();
    else {
      this.auto = true;
      this.refit(false);
    }
  }

  get area(): Area {
    const { left, top, right, bottom } = this.insets;
    return { left, top, right: this.viewport.clientWidth - right, bottom: this.viewport.clientHeight - bottom };
  }

  private apply(auto = false) {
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
    this.world.toggleAttribute("data-far", k < FAR);
    this.onChange(this.view, auto);
  }

  private stop() {
    cancelAnimationFrame(this.motion);
    this.motion = 0;
  }

  /** Goes to `view`; anything the person does on the way takes over from there. */
  private go(view: View, animated: boolean, auto = false) {
    this.stop();
    const from = this.view;
    if (!animated || still.matches) {
      this.view = view;
      return this.apply(auto);
    }
    const began = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, now - began) / 260);
      this.view = between(from, view, 1 - (1 - t) ** 3);
      this.motion = t < 1 ? requestAnimationFrame(step) : 0;
      this.apply(auto);
    };
    this.motion = requestAnimationFrame(step);
  }

  /** The whole world in view, never larger than life. */
  fit() {
    this.fitting = framing;
    this.refit();
  }

  /** Fits the world again, to the room and the size there is now. */
  refit(animated = true) {
    const width = this.world.offsetWidth;
    const height = this.world.offsetHeight;
    if (!width || !height || !this.viewport.clientWidth) return;
    // Room for the names above the first row (labels.ts).
    this.go(this.fitting({ x: 0, y: 0, width, height }, this.area, 40, 1), animated, true);
  }

  /** Moves and zooms so `box`, in the world, fills most of what no panel covers, never past life size. */
  frame(box: Box, animated = true) {
    this.go(framing(box, this.area, 64, 1), animated);
  }

  /** Moves `box`, in the world, to the middle at the zoom there is. */
  center(box: Box) {
    this.go(centered(box, this.area, this.view.k), true);
  }

  /** Zooms about the middle of what no panel covers. */
  zoomBy(factor: number) {
    const { left, top, right, bottom } = this.area;
    this.go(zoomed(this.view, (left + right) / 2, (top + bottom) / 2, factor), true);
  }

  zoomTo(k: number) {
    this.zoomBy(k / this.view.k);
  }

  private zoomAt(clientX: number, clientY: number, factor: number) {
    const { left, top } = this.viewport.getBoundingClientRect();
    this.view = zoomed(this.view, clientX - left, clientY - top, factor);
    this.apply();
  }

  readonly wheel = (event: WheelEvent) => {
    event.preventDefault();
    this.stop();
    // Some mice report lines, not pixels.
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    // A trackpad pinch sends small deltas, a mouse wheel large ones; cap each step so both feel alike.
    if (event.ctrlKey || event.metaKey) return this.zoomAt(event.clientX, event.clientY, Math.exp(-Math.max(-25, Math.min(25, event.deltaY * unit)) * 0.01));
    this.view = { ...this.view, x: this.view.x - event.deltaX * unit, y: this.view.y - event.deltaY * unit };
    this.apply();
  };

  private spread() {
    const [a, b] = [...this.pointers.values()];
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  private take() {
    this.dragged = true;
    this.start = null;
    this.viewport.toggleAttribute("data-dragging", true);
    for (const id of this.pointers.keys()) this.viewport.setPointerCapture(id);
  }

  readonly pointerDown = (event: PointerEvent) => {
    if (event.button === 2) return;
    // The middle button would otherwise start the browser's own scrolling.
    if (event.button === 1) event.preventDefault();
    this.stop();
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.trail = [];
    if (this.pointers.size === 1) {
      this.dragged = false;
      this.start = { x: event.clientX, y: event.clientY, slop: event.pointerType === "mouse" ? Camera.SLOP.mouse : Camera.SLOP.touch };
    } else this.take();
    this.pinch = this.pointers.size === 2 ? this.spread() : null;
  };

  readonly pointerMove = (event: PointerEvent) => {
    const before = this.pointers.get(event.pointerId);
    if (!before) return;
    const now = { x: event.clientX, y: event.clientY };
    if (this.start) {
      if (Math.hypot(now.x - this.start.x, now.y - this.start.y) < this.start.slop) return;
      // From where the press began, so what was pressed stays under the pointer.
      this.take();
    }
    this.pointers.set(event.pointerId, now);
    if (this.pointers.size === 1) {
      this.view = { ...this.view, x: this.view.x + now.x - before.x, y: this.view.y + now.y - before.y };
      this.trail = [...this.trail.filter((p) => event.timeStamp - p.at < 80), { ...now, at: event.timeStamp }];
      return this.apply();
    }
    if (!this.pinch || this.pointers.size !== 2) return;
    const next = this.spread();
    this.view = { ...this.view, x: this.view.x + next.x - this.pinch.x, y: this.view.y + next.y - this.pinch.y };
    this.zoomAt(next.x, next.y, next.distance / this.pinch.distance);
    this.pinch = next;
  };

  readonly pointerUp = (event: PointerEvent) => {
    if (!this.pointers.delete(event.pointerId)) return;
    this.start = null;
    this.pinch = this.pointers.size === 2 ? this.spread() : null;
    if (this.pointers.size) return;
    this.viewport.toggleAttribute("data-dragging", false);
    if (this.dragged && event.type === "pointerup" && event.pointerType !== "mouse") this.glide(event.timeStamp);
  };

  /** Goes on at the speed the finger left it, slowing as iOS scrolling does. */
  private glide(now: number) {
    const trail = this.trail.filter((p) => now - p.at < 80);
    const [first, last] = [trail[0], trail.at(-1)];
    if (still.matches || !first || !last || last.at - first.at < 10) return;
    let vx = (last.x - first.x) / (last.at - first.at);
    let vy = (last.y - first.y) / (last.at - first.at);
    if (Math.hypot(vx, vy) < 0.15) return;
    let then = performance.now();
    const step = (at: number) => {
      const passed = Math.max(0, at - then);
      then = at;
      this.view = { ...this.view, x: this.view.x + vx * passed, y: this.view.y + vy * passed };
      const kept = Math.exp(-passed / 325);
      vx *= kept;
      vy *= kept;
      this.motion = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(step) : 0;
      this.apply();
    };
    this.motion = requestAnimationFrame(step);
  }

  // Safari reports a trackpad pinch as gesture events. On a touch screen it sends them for a pinch
  // too, alongside the pointer events above, which already zoom; those are left alone.
  readonly gestureStart = (event: Event) => {
    event.preventDefault();
    this.gestureScale = 1;
  };

  readonly gestureChange = (event: Event) => {
    event.preventDefault();
    if (this.pointers.size) return;
    this.stop();
    const gesture = event as Event & { scale: number; clientX: number; clientY: number };
    this.zoomAt(gesture.clientX, gesture.clientY, gesture.scale / this.gestureScale);
    this.gestureScale = gesture.scale;
  };

  /** A drag that began on a button or a link does not press it. */
  readonly click = (event: Event) => {
    if (!this.dragged) return;
    event.stopPropagation();
    event.preventDefault();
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
      ["click", this.click, { capture: true }],
    ];
    for (const [name, listener, options] of listeners) this.viewport.addEventListener(name, listener, options);
    const resized = new ResizeObserver(() => this.auto && this.refit(false));
    resized.observe(this.world);
    resized.observe(this.viewport);
    return () => {
      for (const [name, listener, options] of listeners) this.viewport.removeEventListener(name, listener, options);
      resized.disconnect();
      this.stop();
      clearTimeout(this.settle);
    };
  }
}
