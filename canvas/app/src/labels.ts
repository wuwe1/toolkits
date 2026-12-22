import type { Box } from "./geometry.ts";

/** How tall a frame's name is on screen, and how far above the frame it sits. */
export const LABEL = { height: 16, gap: 5 };

/** A name to put above its frame. `text` is how wide it would like to be, `rank` how much it matters: 0 most. */
export type Label = { box: Box; text: number; rank: number };

/** Narrower than this a name is a letter and an ellipsis. */
const READABLE = 44;
/** What a board's name may run on to past a narrow board: nothing else says what it is. */
const BOARD = 160;

type Place = { x: number; y: number; width: number };

/**
 * Where each name goes at zoom `k`, relative to the world's corner on screen: above its frame,
 * no wider than it. One too narrow to read is left out, and so is one that would cover the name
 * of a frame that matters more or comes first.
 */
export function placeLabels(labels: Label[], k: number): (Place | null)[] {
  const result: (Place | null)[] = labels.map(() => null);
  const free = (at: Place, but: number) =>
    result.every((p, i) => !p || i === but || at.x >= p.x + p.width + 6 || p.x >= at.x + at.width + 6 || Math.abs(p.y - at.y) >= LABEL.height);
  const order = labels.map((_, i) => i).sort((a, b) => labels[a].rank - labels[b].rank || a - b);
  for (const i of order) {
    const { box, text, rank } = labels[i];
    const room = rank === 0 ? Math.max(box.width * k, READABLE) : box.width * k;
    // The variants in a group show their names together, when a name of any length has room.
    if (room < (rank > 1 ? READABLE : Math.min(text, READABLE))) continue;
    const at = { x: box.x * k, y: box.y * k - LABEL.gap - LABEL.height, width: Math.min(text, room) };
    if (free(at, i)) result[i] = at;
  }
  for (const i of order) {
    const at = result[i];
    if (labels[i].rank > 0 || !at) continue;
    const next = order.map((j) => result[j]).filter((p) => p && p !== at && p.x > at.x && Math.abs(p.y - at.y) < LABEL.height);
    const room = Math.min(BOARD, ...next.map((p) => p!.x - 6 - at.x));
    at.width = Math.max(at.width, Math.min(labels[i].text, room));
  }
  return result;
}
