import { PanelBottom } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef } from "react";
import type { Box } from "@/geometry";
import { LABEL, placeLabels } from "@/labels";
import { cn } from "@/lib/utils";
import type { OutlineFrame } from "@/outline";
import { type BoardProblems, ProblemChip, Updating } from "@/Problems";
import { selection, useStanding } from "@/selection";
import type { Stage } from "@/stage";

/** What a frame's name carries besides the name. */
export type Mark = { tab?: boolean; problems?: BoardProblems; updating?: boolean };

/**
 * The names of the frames and the outlines of the ones pointed at and selected, over the world
 * instead of in it: they keep one size on screen at every zoom, as in a design tool. Only the
 * layer moves when the canvas is panned; a zoom places each name again.
 */
export const Overlay = memo(function Overlay({ stage, frames, marks }: { stage: Stage; frames: OutlineFrame[]; marks: Map<string, Mark> }) {
  const layer = useRef<HTMLDivElement>(null);
  const hovered = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLDivElement>(null);
  const size = useRef<HTMLDivElement>(null);
  const names = useMemo(() => {
    const list: { frame: OutlineFrame; rank: number }[] = [];
    const add = (some: OutlineFrame[], rank: number) => {
      for (const frame of some) {
        list.push({ frame, rank });
        add(frame.children, rank + 1);
      }
    };
    add(frames, 0);
    return list;
  }, [frames]);

  useLayoutEffect(() => {
    const root = layer.current!;
    const elements = [...root.querySelectorAll<HTMLElement>("[data-name]")];
    let widths: number[] = [];
    let zoom = 0;
    const read = () => {
      for (const element of elements) element.style.width = "max-content";
      widths = elements.map((element) => Math.ceil(element.getBoundingClientRect().width));
      zoom = 0;
    };
    const names = () => {
      const { scene, view } = stage;
      zoom = view.k;
      const nowhere: Box = { x: 0, y: 0, width: 0, height: 0 };
      const places = placeLabels(
        elements.map((element, i) => ({ box: scene.box(element.dataset.name!) ?? nowhere, text: widths[i], rank: Number(element.dataset.rank) })),
        view.k,
      );
      elements.forEach((element, i) => {
        const at = places[i];
        element.style.visibility = at ? "visible" : "hidden";
        if (!at) return;
        element.style.width = `${at.width}px`;
        element.style.transform = `translate(${at.x}px, ${at.y}px)`;
      });
    };
    const outline = (element: HTMLElement, anchor: string | null) => {
      const box = stage.scene.box(anchor);
      element.hidden = !box;
      if (!box) return null;
      const { k } = stage.view;
      element.style.transform = `translate(${box.x * k}px, ${box.y * k}px)`;
      element.style.width = `${box.width * k}px`;
      element.style.height = `${box.height * k}px`;
      return box;
    };
    const outlines = () => {
      outline(hovered.current!, selection.hovered === selection.selected ? null : selection.hovered);
      const box = outline(selected.current!, selection.selected);
      if (box) size.current!.textContent = `${Math.round(box.width)} × ${Math.round(box.height)}`;
    };
    const draw = (what: "view" | "scene") => {
      const { x, y, k } = stage.view;
      root.style.transform = `translate(${x}px, ${y}px)`;
      if (what === "view" && k === zoom) return;
      names();
      outlines();
    };
    const all = () => {
      read();
      draw("scene");
    };
    all();
    // The names are measured again in the font they are shown in, which loads once they are there.
    document.fonts.addEventListener("loadingdone", all);
    const offs = [stage.subscribe(draw), selection.subscribe(outlines), () => document.fonts.removeEventListener("loadingdone", all)];
    return () => offs.forEach((off) => off());
  }, [stage, names, marks]);

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <div ref={layer} className="absolute top-0 left-0 will-change-transform">
        <div ref={hovered} hidden className="absolute top-0 left-0 outline-[1.5px] outline-select" />
        <div ref={selected} hidden className="absolute top-0 left-0 outline-2 outline-select">
          <div ref={size} className="absolute top-full left-1/2 mt-2 -translate-x-1/2 rounded-[4px] bg-select px-1.5 py-1 text-[11px] leading-none font-medium whitespace-nowrap text-white tabular-nums" />
        </div>
        {names.map(({ frame, rank }) => (
          <Name key={frame.anchor} frame={frame} rank={rank} mark={marks.get(frame.anchor)} />
        ))}
      </div>
    </div>
  );
});

function Name({ frame, rank, mark }: { frame: OutlineFrame; rank: number; mark?: Mark }) {
  const standing = useStanding(frame.anchor);
  return (
    <div
      data-name={frame.anchor}
      data-rank={rank}
      style={{ height: LABEL.height }}
      className={cn(
        "pointer-events-auto absolute top-0 left-0 flex cursor-default items-center gap-1 text-[11px] leading-4 whitespace-nowrap",
        rank === 0 ? "font-semibold" : "font-medium",
        standing ? "text-select" : rank === 0 ? "text-foreground" : "text-muted-foreground",
      )}
    >
      {mark?.tab && <PanelBottom className="size-3 flex-none" aria-label="Tab 栏" />}
      <span className="min-w-0 truncate">{frame.title}</span>
      {mark?.updating && <Updating className="size-3" />}
      {mark?.problems?.stale && <ProblemChip problems={[mark.problems.stale]} label="未更新" />}
      {mark?.problems && mark.problems.own.length > 0 && <ProblemChip problems={mark.problems.own} />}
    </div>
  );
}
