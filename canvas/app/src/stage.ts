import type { Camera } from "@/camera";
import type { View } from "@/geometry";
import { measure } from "@/measure";
import { Scene } from "@/scene";

/**
 * What the canvas and the layer over it share: where the frames are and how they are looked at.
 * Listeners hear of either in the same task as the camera moves the world, so the names and
 * outlines never trail the pictures.
 */
export class Stage {
  readonly scene = new Scene();
  camera: Camera | null = null;
  view: View = { x: 0, y: 0, k: 1 };
  private listeners = new Set<(what: "view" | "scene") => void>();

  look(view: View) {
    this.view = view;
    this.tell("view");
  }

  measure(world: HTMLElement) {
    this.scene.set(measure(world, this.view.k));
    this.tell("scene");
  }

  private tell(what: "view" | "scene") {
    for (const listener of this.listeners) listener(what);
  }

  readonly subscribe = (listener: (what: "view" | "scene") => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
}
