import type { Box } from "./geometry.ts";

/** A frame that can be pointed at and selected: where it is in the world. */
export type SceneFrame = { anchor: string; box: Box };

/**
 * Where every frame on the page is, in the world's own coordinates, in the order they read.
 * Measured from the page once it is laid out: a pan or a zoom changes none of it.
 */
export class Scene {
  frames: SceneFrame[] = [];
  private by = new Map<string, Box>();

  set(frames: SceneFrame[]) {
    this.frames = frames;
    this.by = new Map(frames.map((f) => [f.anchor, f.box]));
  }

  box(anchor: string | null): Box | undefined {
    return anchor === null ? undefined : this.by.get(anchor);
  }

  /** The innermost frame at a point in the world: of those over it, the smallest. */
  at(x: number, y: number): string | null {
    let found: SceneFrame | undefined;
    for (const frame of this.frames) {
      const { box } = frame;
      if (x < box.x || y < box.y || x > box.x + box.width || y > box.y + box.height) continue;
      if (!found || box.width * box.height <= found.box.width * found.box.height) found = frame;
    }
    return found?.anchor ?? null;
  }

  /** The frame `step` places on from `anchor` among those that hold no other, round to the other end. */
  next(anchor: string | null, step: 1 | -1): string | null {
    const leaves = this.frames.filter((f) => !this.frames.some((g) => g !== f && inside(g.box, f.box)));
    if (!leaves.length) return null;
    const at = leaves.findIndex((f) => f.anchor === anchor);
    if (at >= 0) return leaves[(at + step + leaves.length) % leaves.length].anchor;
    // From a frame that holds others, on to the first or the last of them.
    const holder = this.box(anchor);
    const held = holder ? leaves.filter((f) => inside(f.box, holder)) : leaves;
    return (step > 0 ? held[0] : held.at(-1))?.anchor ?? null;
  }

  /** The smallest frame that holds `anchor`'s. */
  holder(anchor: string): string | null {
    const box = this.box(anchor);
    if (!box) return null;
    const holders = this.frames.filter((f) => f.anchor !== anchor && inside(box, f.box));
    return holders.sort((a, b) => a.box.width * a.box.height - b.box.width * b.box.height)[0]?.anchor ?? null;
  }
}

const inside = (a: Box, b: Box) => a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height && a.width * a.height < b.width * b.height;
