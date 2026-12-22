import { createContext } from "react";

/** Where a flow puts its legend: a bar over the canvas, where it can be read at any zoom. */
export const LegendSlot = createContext<HTMLElement | null>(null);
