import { PanelBottom } from "lucide-react";
import { type MouseEvent, type PointerEvent, type ReactNode, useState } from "react";
import { Caption, Picture, Section } from "@/Board";
import { grow } from "@/grow";
import { cn } from "@/lib/utils";
import { childAnchor } from "@/outline";
import type { ViewFlow } from "../../server/view.ts";

// Up to the sizes the layout left room for (server/flow.ts).
const LABEL_FONT = grow(15, 11.5, 30);
const CAPTION_FONT = grow(13, 11, 26);
const STROKE = grow(2, 1.4, 5);
const HEAD_SCALE = "clamp(1, calc(0.7 / var(--zoom, 1)), 2.6)";
/** How much thinner a back arrow is drawn than one that goes forward. */
const BACK = 0.6;

/** An area's color, by its place in `flow.areas` (app/src/styles/globals.css). */
const AREA = [
  { text: "text-area-1", ring: "ring-area-1", bg: "bg-area-1" },
  { text: "text-area-2", ring: "ring-area-2", bg: "bg-area-2" },
  { text: "text-area-3", ring: "ring-area-3", bg: "bg-area-3" },
];

/**
 * What the pointer is on; `node` names a frame, a group's or a screen's in none. `area` and `back`
 * are legend entries: the arrows into an area, and the arrows that go back.
 */
type Hot = { tab: string } | { node: string } | { edge: number } | { area: string } | { back: true } | null;

const same = (a: Hot, b: Hot) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Where each screen leads, laid out by the server: screens as frames, arrows between them with
 * what the person does on them, and the tab bar every screen shares as a legend. An arrow takes
 * the color of the area it leads into; one going back is faint. Pointing at a screen, an arrow,
 * a tab or an area brings forward what it touches.
 */
export function Flow({ flow, title, note, anchor, badges }: { flow: ViewFlow; title: string; note?: string; anchor: string; badges?: ReactNode }) {
  const [hover, setHover] = useState<Hot>(null);
  // A tap has no hover; it pins a legend entry until tapped again.
  const [pinned, setPinned] = useState<Hot>(null);
  const hot: Hot = hover ?? pinned;
  const roots = new Set(flow.tabs.map((t) => t.to));
  const slots = new Map(flow.areas.map((a, i) => [a.id, i]));
  const color = (i: number) => {
    const edge = flow.edges[i];
    return edge.kind === "back" || !edge.area ? undefined : AREA[slots.get(edge.area) ?? -1];
  };
  const hasBack = flow.edges.some((e) => e.kind === "back");
  const focusNode = hot && ("tab" in hot ? hot.tab : "node" in hot ? hot.node : null);
  const lit = (i: number) => {
    const edge = flow.edges[i];
    if (!hot) return false;
    if ("edge" in hot) return hot.edge === i;
    if ("node" in hot) return edge.from === hot.node || edge.to === hot.node;
    if ("area" in hot) return edge.kind !== "back" && edge.area === hot.area;
    if ("back" in hot) return edge.kind === "back";
    return false;
  };
  const dim = (i: number) => hot !== null && !lit(i);
  const leave = () => setHover(null);
  // Back arrows first, so the colored ones are drawn over them where they cross.
  const order = flow.edges.map((_, i) => i).sort((a, b) => Number(flow.edges[b].kind === "back") - Number(flow.edges[a].kind === "back"));

  /** A legend entry: a mouse lights what it names while on it; a tap or a click pins it. */
  const entry = (target: Hot, key: string, children: ReactNode) => {
    const pin = () => setPinned((p) => (same(p, target) ? null : target));
    return (
      <button
        key={key}
        type="button"
        data-board
        className={cn(
          "flex h-[1.85em] items-center gap-[0.45em] rounded-full px-[0.75em] text-[0.92em] leading-none font-medium ring-1 transition-colors",
          same(hot, target) ? "bg-foreground text-background ring-foreground" : "bg-background text-foreground ring-border hover:ring-foreground/30",
        )}
        onPointerEnter={(event: PointerEvent) => event.pointerType === "mouse" && setHover(target)}
        onPointerLeave={leave}
        onPointerDown={(event: PointerEvent) => event.pointerType !== "mouse" && pin()}
        onClick={(event: MouseEvent) => (event.nativeEvent as globalThis.PointerEvent).pointerType === "mouse" && pin()}
      >
        {children}
      </button>
    );
  };

  // In em, inside the section header, which sets the size as the canvas zooms.
  const legendRow = "flex items-center gap-[0.4em] text-[0.72em] font-normal whitespace-nowrap text-muted-foreground";
  const divider = <span className="mx-[0.3em] h-[1.1em] w-px bg-border" />;
  const tabLegend = flow.tabs.length > 0 && (
    <div className={legendRow}>
      {divider}
      <PanelBottom className="size-[1em]" aria-hidden />
      <span className="mr-[0.2em]">Tab 栏</span>
      {flow.tabs.map((tab) => entry({ tab: tab.to }, tab.to, tab.label))}
    </div>
  );
  const areaLegend = (flow.areas.length > 0 || hasBack) && (
    <div className={legendRow}>
      {divider}
      {flow.areas.map((area, i) =>
        entry({ area: area.id }, area.id, (
          <>
            <span className={cn("h-[0.2em] w-[1.1em] rounded-full", AREA[i].bg)} aria-hidden />
            {area.title}
          </>
        )),
      )}
      {hasBack &&
        entry({ back: true }, "back", (
          <>
            <span className="h-[0.12em] w-[1.1em] rounded-full bg-muted-foreground" aria-hidden />
            返回
          </>
        ))}
    </div>
  );
  const legend = (tabLegend || areaLegend) && (
    <>
      {tabLegend}
      {areaLegend}
    </>
  );

  return (
    <Section title={title} note={note} anchor={anchor} legend={legend} badges={badges}>
      <div className="relative" style={{ width: flow.width, height: flow.height }}>
        <svg className="pointer-events-none absolute inset-0 overflow-visible" width={flow.width} height={flow.height} aria-hidden>
          {order.map((i) => {
            const edge = flow.edges[i];
            const [tx, ty] = edge.head.split(" ")[0].split(",");
            const back = edge.kind === "back";
            return (
              <g
                key={i}
                className={cn("transition-opacity", color(i)?.text ?? (lit(i) ? "text-foreground" : "text-muted-foreground"), dim(i) && "opacity-25")}
                onPointerEnter={() => setHover({ edge: i })}
                onPointerLeave={leave}
              >
                <path d={edge.path} fill="none" stroke="transparent" strokeWidth={24} className="pointer-events-auto" />
                <path
                  d={edge.path}
                  fill="none"
                  stroke="currentColor"
                  strokeLinejoin="round"
                  style={{ strokeWidth: `calc(${STROKE} * ${(back ? BACK : 1) * (lit(i) ? 1.4 : 1)})` }}
                />
                <polygon
                  points={edge.head}
                  fill="currentColor"
                  stroke="currentColor"
                  strokeWidth={1.5}
                  strokeLinejoin="round"
                  style={{ transform: `scale(calc(${HEAD_SCALE} * ${back ? 0.8 : 1}))`, transformOrigin: `${tx}px ${ty}px`, transformBox: "view-box" }}
                />
              </g>
            );
          })}
        </svg>
        {flow.edges.map(
          (edge, i) =>
            edge.label && (
              <div
                key={i}
                className={cn(
                  "absolute flex flex-col items-center",
                  { top: "justify-start", bottom: "justify-end", middle: "justify-center" }[edge.label.line],
                )}
                style={{ left: edge.label.x, top: edge.label.y, width: edge.label.width, height: edge.label.height }}
              >
                <span
                  data-board
                  className={cn(
                    "flex h-[1.7em] items-center rounded-full px-[0.8em] leading-none font-medium whitespace-nowrap shadow-xs ring-1 transition-[opacity,color,background-color]",
                    lit(i) ? "bg-foreground text-background" : "bg-background text-foreground",
                    color(i) ? cn("ring-2", color(i)!.ring) : lit(i) ? "ring-foreground" : "ring-border",
                    dim(i) && "opacity-40",
                  )}
                  style={{ fontSize: LABEL_FONT }}
                  onPointerEnter={() => setHover({ edge: i })}
                  onPointerLeave={leave}
                >
                  {edge.label.text}
                </span>
              </div>
            ),
        )}
        {flow.groups.map((group) => {
          const focused = focusNode === group.id;
          const faded = hot !== null && "tab" in hot && !focused;
          return (
            <div
              key={group.id}
              data-anchor={childAnchor(anchor, group.id)}
              className={cn("absolute rounded-[40px] bg-muted/40 ring-1 ring-border transition-opacity", focused && "ring-2 ring-foreground/50", faded && "opacity-35")}
              style={{ left: group.x, top: group.y, width: group.width, height: group.height }}
              onPointerEnter={() => setHover({ node: group.id })}
              onPointerLeave={leave}
            >
              <Caption
                title={group.title}
                icon={roots.has(group.id) && <PanelBottom className="size-[1em] opacity-70" aria-label="Tab 栏" />}
                className={cn("absolute bottom-full left-0", focused && "text-foreground")}
                style={{ fontSize: CAPTION_FONT }}
              />
            </div>
          );
        })}
        {flow.nodes.map((node) => {
          const inGroup = node.frame !== node.id;
          const focused = !inGroup && focusNode === node.id;
          const faded = hot !== null && "tab" in hot && focusNode !== node.frame;
          return (
            <figure
              key={node.id}
              data-anchor={childAnchor(anchor, node.id)}
              className={cn("group/frame absolute m-0 transition-opacity", faded && "opacity-35")}
              style={{ left: node.x, top: node.y }}
              onPointerEnter={() => setHover({ node: node.frame })}
              onPointerLeave={leave}
            >
              <Caption
                title={node.title}
                icon={!inGroup && roots.has(node.id) && <PanelBottom className="size-[1em] opacity-70" aria-label="Tab 栏" />}
                className={cn("absolute bottom-full left-0", focused && "text-foreground")}
                style={{ fontSize: CAPTION_FONT }}
              />
              <div data-board>
                <Picture picture={node.picture} className={cn("transition-shadow", focused && "ring-2 ring-foreground/50")} />
              </div>
            </figure>
          );
        })}
      </div>
    </Section>
  );
}
