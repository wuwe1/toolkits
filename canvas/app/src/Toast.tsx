import { useSyncExternalStore } from "react";

let shown: { text: string; at: number } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const set = (next: typeof shown) => {
  shown = next;
  for (const listener of listeners) listener();
};

/** Says briefly that something without a visible result was done. */
export function toast(text: string) {
  clearTimeout(timer);
  set({ text, at: Date.now() });
  timer = setTimeout(() => set(null), 1600);
}

export function Toast() {
  const now = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => shown,
  );
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center">
      {now && (
        <div key={now.at} className="animate-in fade-in slide-in-from-bottom-1 rounded-lg bg-foreground px-3 py-2 text-[12px] leading-none font-medium text-background shadow-lg">
          {now.text}
        </div>
      )}
    </div>
  );
}
