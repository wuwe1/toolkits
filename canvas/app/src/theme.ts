import { useEffect, useState } from "react";

export type Theme = "auto" | "light" | "dark";

const dark = matchMedia("(prefers-color-scheme: dark)");

/** The theme the viewer was last left in, applied as shadcn's `dark` class. */
export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem("theme") as Theme | null) ?? "auto");
  useEffect(() => {
    const paint = () => {
      const isDark = theme === "dark" || (theme === "auto" && dark.matches);
      document.documentElement.classList.toggle("dark", isDark);
      // Safari paints the status bar from theme-color, not from the page under it.
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", isDark ? "#0a0a0a" : "#f5f5f5");
    };
    paint();
    localStorage.setItem("theme", theme);
    dark.addEventListener("change", paint);
    return () => dark.removeEventListener("change", paint);
  }, [theme]);
  return [theme, setTheme];
}
