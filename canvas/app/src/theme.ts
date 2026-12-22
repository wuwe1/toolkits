import { useEffect, useState, useSyncExternalStore } from "react";

export type Theme = "auto" | "light" | "dark";

const dark = matchMedia("(prefers-color-scheme: dark)");
const stored = () => (localStorage.getItem("theme") as Theme | null) ?? "auto";
const painted = new Set<() => void>();

function paint(theme: Theme) {
  const isDark = theme === "dark" || (theme === "auto" && dark.matches);
  document.documentElement.classList.toggle("dark", isDark);
  // Safari paints the status bar from theme-color, not from the page under it.
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", isDark ? "#1e1e1e" : "#ededed");
  for (const listener of painted) listener();
}

// Before the first render: a picture loads only the variant of the theme it is shown in.
paint(stored());

/** The theme the viewer was last left in, applied as shadcn's `dark` class. */
export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(stored);
  useEffect(() => {
    const repaint = () => paint(theme);
    repaint();
    localStorage.setItem("theme", theme);
    dark.addEventListener("change", repaint);
    return () => dark.removeEventListener("change", repaint);
  }, [theme]);
  return [theme, setTheme];
}

/** Whether the viewer is dark now. */
export const useDark = () =>
  useSyncExternalStore(
    (listener) => {
      painted.add(listener);
      return () => void painted.delete(listener);
    },
    () => document.documentElement.classList.contains("dark"),
  );
