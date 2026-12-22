import { useSyncExternalStore } from "react";

/**
 * The frame the pointer is on and the one that is selected, by anchor. Kept outside React's
 * state: pointing at a frame re-renders its name and its row, not the canvas.
 */
class Selection {
  hovered: string | null = null;
  selected: string | null = null;
  private listeners = new Set<() => void>();

  hover(anchor: string | null) {
    if (anchor === this.hovered) return;
    this.hovered = anchor;
    this.tell();
  }

  select(anchor: string | null) {
    if (anchor === this.selected) return;
    this.selected = anchor;
    this.tell();
  }

  private tell() {
    for (const listener of this.listeners) listener();
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
}

export const selection = new Selection();

export const useSelected = () => useSyncExternalStore(selection.subscribe, () => selection.selected);

/** How one frame stands; re-renders only when that changes. */
export const useStanding = (anchor: string): "selected" | "hovered" | null =>
  useSyncExternalStore(selection.subscribe, () => (selection.selected === anchor ? "selected" : selection.hovered === anchor ? "hovered" : null));

/** The frame under the pointer, or else the selected one, if `mine` has it. */
export const useFocus = (mine: (anchor: string) => boolean): string | null =>
  useSyncExternalStore(selection.subscribe, () => [selection.hovered, selection.selected].find((a) => a !== null && mine(a)) ?? null);
