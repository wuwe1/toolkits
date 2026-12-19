import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The viewer's page. The server (canvas.ts) serves what this builds into dist/ and the canvas's
// content as JSON beside it.
export default defineConfig({
  root: path.resolve(import.meta.dirname, "app"),
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "app/src") } },
  build: { outDir: "../dist", emptyOutDir: true },
});
