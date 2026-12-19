/**
 * A size in px that grows as the canvas zooms out, so a whole page stays readable: `base` at
 * life size, about `screen` on screen below that, never past `max`. `--zoom` is the camera's scale.
 */
export const grow = (base: number, screen: number, max: number) => `clamp(${base}px, calc(${screen}px / var(--zoom, 1)), ${max}px)`;
