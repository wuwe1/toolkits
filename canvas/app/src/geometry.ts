/** Where the canvas is looked at from: a pan and a zoom. A world point `w` shows at `w * k + x`. */
export type View = { x: number; y: number; k: number };

export type Box = { x: number; y: number; width: number; height: number };

/** The part of the viewport no panel covers. */
export type Area = { left: number; top: number; right: number; bottom: number };

export const MIN = 0.02;
export const MAX = 8;

const clamp = (k: number) => Math.min(MAX, Math.max(MIN, k));

/** `box` in the middle of `area`, as large as fits with `margin` around it, never past `max`. */
export function framing(box: Box, area: Area, margin: number, max: number): View {
  const width = area.right - area.left;
  const height = area.bottom - area.top;
  // On a phone a margin meant for a wide screen would leave little to look at.
  const room = Math.min(margin, width / 12, height / 12);
  const k = clamp(Math.min((width - room * 2) / box.width, (height - room * 2) / box.height, max));
  return centered(box, area, k);
}

/**
 * How a page opens: whole, or, where whole it would be a sliver (a long table), as wide as fits
 * and from its top, since that is where it is read from.
 */
export function opening(box: Box, area: Area, margin: number, max: number): View {
  const whole = framing(box, area, margin, max);
  const width = area.right - area.left;
  if (box.width * whole.k > width / 3) return whole;
  const wide = framing({ ...box, height: 1 }, area, margin, max);
  return { ...wide, y: area.top + Math.min(margin, width / 12) - box.y * wide.k };
}

/** `box` in the middle of `area` at zoom `k`. */
export function centered(box: Box, area: Area, k: number): View {
  return { k, x: (area.left + area.right) / 2 - (box.x + box.width / 2) * k, y: (area.top + area.bottom) / 2 - (box.y + box.height / 2) * k };
}

/** Zoomed by `factor` with the point at (`px`, `py`) on screen held still. */
export function zoomed(view: View, px: number, py: number, factor: number): View {
  const k = clamp(view.k * factor);
  return { k, x: px - ((px - view.x) * k) / view.k, y: py - ((py - view.y) * k) / view.k };
}

/**
 * The view `t` of the way from `a` to `b`. A change of zoom is a zoom about one point, the one
 * both views show in the same place, so the camera goes straight there; moving and zooming each
 * at their own pace swings past the target.
 */
export function between(a: View, b: View, t: number): View {
  if (t >= 1) return b;
  const ratio = b.k / a.k;
  if (Math.abs(ratio - 1) < 1e-4) return { k: a.k, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  const k = a.k * ratio ** t;
  const about = (from: number, to: number) => {
    const still = (to - from * ratio) / (1 - ratio);
    return still - ((still - from) * k) / a.k;
  };
  return { k, x: about(a.x, b.x), y: about(a.y, b.y) };
}

/** `box` as it shows on screen. */
export const onScreen = (box: Box, { x, y, k }: View): Box => ({ x: box.x * k + x, y: box.y * k + y, width: box.width * k, height: box.height * k });

/** Whether any of `box`, on screen, is in `area`. */
export const visible = (box: Box, area: Area) => box.x < area.right && box.x + box.width > area.left && box.y < area.bottom && box.y + box.height > area.top;
