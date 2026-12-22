import { PanelBottom } from "lucide-react";
import { memo, type PointerEvent, type ReactNode, useContext, useState } from "react";
import { createPortal } from "react-dom";
import { Picture, Section } from "@/Board";
import { grow } from "@/grow";
import { cn } from "@/lib/utils";
import { LegendSlot } from "@/legend";
import { childAnchor } from "@/outline";
import { useFocus } from "@/selection";
import type { ViewFlow } from "../../server/view.ts";

// Up to the sizes the layout left room for (server/flow.ts).
const LABEL_FONT = grow(15, 11.5, 30);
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
 * Where each screen leads, laid out by the server: screens as frames, and arrows between them with
 * what the person does on them. An arrow takes the color of the area it leads into; one going back
 * is faint. Pointing at a screen, an arrow or an entry of the legend brings forward what it
 * touches; selecting a screen keeps it so.
 */
export function Flow({ flow, anchor }: { flow: ViewFlow; anchor: string }) {
  const [hover, setHover] = useState<Hot>(null);
  // A tap has no hover; it pins a legend entry until tapped again.
  const [pinned, setPinned] = useState<Hot>(null);
  const legendSlot = useContext(LegendSlot);
  // A catalog has no arrows to bring forward, and hundreds of screens not to draw again.
  const focus = useFocus((a) => flow.edges.length > 0 && a.startsWith(`${anchor}#`));
  const focused = focus && flow.nodes.find((n) => childAnchor(anchor, n.id) === focus)?.frame;
  const hot: Hot = hover ?? pinned ?? (focus ? { node: focused || focus.slice(anchor.length + 1) } : null);
  const slots = new Map(flow.areas.map((a, i) => [a.id, i]));
  const color = (i: number) => {
    const edge = flow.edges[i];
    return edge.kind === "back" || !edge.area ? undefined : AREA[slots.get(edge.area) ?? -1];
  };
  const hasBack = flow.edges.some((e) => e.kind === "back");
  const tab = hot && "tab" in hot ? hot.tab : null;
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

  /** A legend entry: a mouse lights what it names while on it; a press pins it. */
  const entry = (target: Hot, key: string, children: ReactNode) => (
    <button
      key={key}
      type="button"
      aria-pressed={same(pinned, target)}
      className={cn(
        "flex h-7 flex-none items-center gap-1.5 rounded-md px-2 text-[12px] leading-none font-medium whitespace-nowrap transition-colors max-md:h-9",
        same(pinned, target) ? "bg-select text-white" : "hover:bg-foreground/[0.07]",
      )}
      onPointerEnter={(event: PointerEvent) => event.pointerType === "mouse" && setHover(target)}
      onPointerLeave={leave}
      onClick={() => setPinned((p) => (same(p, target) ? null : target))}
    >
      {children}
    </button>
  );
  const divider = <span className="mx-1 h-4 w-px flex-none bg-border" />;
  const areas = flow.areas.length > 0 || hasBack;
  const legend = (flow.tabs.length > 0 || areas) && (
    <>
      {flow.tabs.length > 0 && <PanelBottom className="mx-1 size-3.5 flex-none text-muted-foreground" aria-label="Tab 栏" />}
      {flow.tabs.map((tab) => entry({ tab: tab.to }, tab.to, tab.label))}
      {flow.tabs.length > 0 && areas && divider}
      {flow.areas.map((area, i) =>
        entry({ area: area.id }, area.id, (
          <>
            <span className={cn("h-[3px] w-3 rounded-full", AREA[i].bg)} aria-hidden />
            {area.title}
          </>
        )),
      )}
      {hasBack &&
        entry({ back: true }, "back", (
          <>
            <span className="h-0.5 w-3 rounded-full bg-muted-foreground" aria-hidden />
            返回
          </>
        ))}
    </>
  );

  return (
    <Section anchor={anchor}>
      {legend && legendSlot && createPortal(legend, legendSlot)}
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
                  "near-only absolute flex flex-col items-center",
                  { top: "justify-start", bottom: "justify-end", middle: "justify-center" }[edge.label.line],
                )}
                style={{ left: edge.label.x, top: edge.label.y, width: edge.label.width, height: edge.label.height }}
              >
                <span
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
        {flow.groups.map((group) => (
          <div
            key={group.id}
            data-anchor={childAnchor(anchor, group.id)}
            data-frame={childAnchor(anchor, group.id)}
            className={cn("absolute rounded-[40px] bg-foreground/[0.04] transition-opacity", tab !== null && tab !== group.id && "opacity-35")}
            style={{ left: group.x, top: group.y, width: group.width, height: group.height }}
          />
        ))}
        {flow.nodes.map((node) => (
          <Screen key={node.id} node={node} anchor={childAnchor(anchor, node.id)} faded={tab !== null && tab !== node.frame} />
        ))}
      </div>
    </Section>
  );
}

const Screen = memo(function Screen({ node, anchor, faded }: { node: ViewFlow["nodes"][number]; anchor: string; faded: boolean }) {
  return (
    <div data-anchor={anchor} data-frame={anchor} className={cn("absolute transition-opacity", faded && "opacity-35")} style={{ left: node.x, top: node.y }}>
      <Picture picture={node.picture} />
    </div>
  );
});
