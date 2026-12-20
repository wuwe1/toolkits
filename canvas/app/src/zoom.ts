import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { onScreen, showsFull } from "@/lod";

/**
 * The camera's scale, for what follows it outside the world's style: the zoom readout, and each
 * picture choosing its thumbnail or its full image. Each re-renders only when what it shows
 * changes; a zoom does not re-render the canvas.
 */
class Zoom {
  /** Below any real zoom until a camera sets it, so pictures start from their thumbnails. */
  k = 0;
  private listeners = new Set<() => void>();

  set(k: number) {
    if (k === this.k) return;
    this.k = k;
    for (const listener of this.listeners) listener();
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
}

export const zoom = new Zoom();

/** The zoom in percent. */
export const useZoomPercent = () => useSyncExternalStore(zoom.subscribe, () => Math.round(zoom.k * 100));

/** Whether a picture `width` points wide shows its full image rather than a thumbnail `thumbnail` pixels wide. */
export function useFull(width: number, thumbnail: number | undefined): boolean {
  const decide = (showing: boolean) => thumbnail === undefined || showsFull(onScreen(width, zoom.k, devicePixelRatio), thumbnail, showing);
  const [full, setFull] = useState(() => decide(false));
  const shown = useRef(full);
  // A layout effect, as the camera's: a new page's camera fits before the first paint, and a
  // picture left at the last page's zoom drops its full image before that starts loading.
  useLayoutEffect(() => {
    const check = () => {
      const next = decide(shown.current);
      if (next === shown.current) return;
      shown.current = next;
      setFull(next);
    };
    check();
    return zoom.subscribe(check);
  }, [width, thumbnail]);
  return full;
}
