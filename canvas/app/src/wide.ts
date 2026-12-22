import { useSyncExternalStore } from "react";

/** From this width on the panels stand beside the canvas; below it they cover part of it (Tailwind's `md`). */
export const wide = matchMedia("(min-width: 768px)");

export const useWide = () =>
  useSyncExternalStore(
    (listener) => {
      wide.addEventListener("change", listener);
      return () => wide.removeEventListener("change", listener);
    },
    () => wide.matches,
  );
