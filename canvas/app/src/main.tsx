import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/App";
import "@/styles/globals.css";
import "@/styles/content.css";
import type { View } from "../../server/view.ts";

declare global {
  interface Window {
    /** Set by `canvas build`, which puts the view in the page; a served page fetches it. */
    CANVAS_VIEW?: View;
  }
}

const view = window.CANVAS_VIEW ?? (await (await fetch("view.json")).json());
document.title = view.title;
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App initial={view} />
  </StrictMode>,
);
