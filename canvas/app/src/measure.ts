import type { Box } from "@/geometry";
import type { SceneFrame } from "@/scene";

/** Where `element` is in `world`, which shows at zoom `k`. */
export function boxIn(world: HTMLElement, element: Element, k: number): Box {
  const origin = world.getBoundingClientRect();
  const r = element.getBoundingClientRect();
  return { x: (r.left - origin.left) / k, y: (r.top - origin.top) / k, width: r.width / k, height: r.height / k };
}

/** Reads each `[data-frame]` under `world`, which shows at zoom `k`. */
export function measure(world: HTMLElement, k: number): SceneFrame[] {
  return [...world.querySelectorAll<HTMLElement>("[data-frame]")].map((element) => ({ anchor: element.dataset.frame!, box: boxIn(world, element, k) }));
}
