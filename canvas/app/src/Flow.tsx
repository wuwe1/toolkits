import { PanelBottom } from "lucide-react";
import { type ReactNode, useState } from "react";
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

/** What the pointer is on; `node` names a frame, a group's or a screen's in none. */
type Hot = { tab: string } | { node: string } | { edge: number } | null;

/**
 * Where each screen leads, laid out by the server: screens as frames, arrows between them with
 * what the person does on them, and the tab bar every screen shares as a legend. Pointing at a
 * screen, an arrow or a tab brings forward what it touches.
 */
export function Flow({ flow, title, note, anchor, badges }: { flow: ViewFlow; title: string; note?: string; anchor: string; badges?: ReactNode }) {
  const [hover, setHover] = useState<Hot>(null);
  // A tap has no hover; it pins a tab until tapped again.
  const [pinned, setPinned] = useState<string | null>(null);
  const hot: Hot = hover ?? (pinned ? { tab: pinned } : null);
  const roots = new Set(flow.tabs.map((t) => t.to));
  const focusNode = hot && ("tab" in hot ? hot.tab : "node" in hot ? hot.node : null);
  const lit = (i: number) => {
    if (!hot) return false;
    if ("edge" in hot) return hot.edge === i;
    if ("node" in hot) return flow.edges[i].from === hot.node || flow.edges[i].to === hot.node;
    return false;
  };
  const dim = (i: number) => hot !== null && !lit(i);
  const leave = () => setHover(null);

  const legend = flow.tabs.length > 0 && (
    // In em, inside the section header, which sets the size as the canvas zooms.
    <div className="flex items-center gap-[0.4em] text-[0.72em] font-normal whitespace-nowrap text-muted-foreground">
      <span className="mx-[0.3em] h-[1.1em] w-px bg-border" />
      <PanelBottom className="size-[1em]" aria-hidden />
      <span className="mr-[0.2em]">Tab 栏</span>
      {flow.tabs.map((tab) => {
        const on = focusNode === tab.to && hot !== null && "tab" in hot;
        return (
          <button
            key={tab.to}
            type="button"
            data-board
            className={cn(
              "h-[1.85em] rounded-full px-[0.75em] text-[0.92em] leading-none font-medium ring-1 transition-colors",
              on ? "bg-foreground text-background ring-foreground" : "bg-background text-foreground ring-border hover:ring-foreground/30",
            )}
            onPointerEnter={(event) => event.pointerType === "mouse" && setHover({ tab: tab.to })}
            onPointerLeave={leave}
            onPointerDown={(event) => event.pointerType !== "mouse" && setPinned((p) => (p === tab.to ? null : tab.to))}
            onClick={(event) => (event.nativeEvent as PointerEvent).pointerType === "mouse" && setPinned((p) => (p === tab.to ? null : tab.to))}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );

  return (
    <Section title={title} note={note} anchor={anchor} legend={legend} badges={badges}>
      <div className="relative" style={{ width: flow.width, height: flow.height }}>
        <svg className="pointer-events-none absolute inset-0 overflow-visible" width={flow.width} height={flow.height} aria-hidden>
          {flow.edges.map((edge, i) => {
            const [tx, ty] = edge.head.split(" ")[0].split(",");
            return (
              <g
                key={i}
                className={cn("transition-opacity", lit(i) ? "text-foreground" : "text-muted-foreground", dim(i) && "opacity-25")}
                onPointerEnter={() => setHover({ edge: i })}
                onPointerLeave={leave}
              >
                <path d={edge.path} fill="none" stroke="transparent" strokeWidth={24} className="pointer-events-auto" />
                <path d={edge.path} fill="none" stroke="currentColor" strokeLinejoin="round" style={{ strokeWidth: lit(i) ? `calc(${STROKE} * 1.4)` : STROKE }} />
                <polygon
                  points={edge.head}
                  fill="currentColor"
                  stroke="currentColor"
                  strokeWidth={1.5}
                  strokeLinejoin="round"
                  style={{ transform: `scale(${HEAD_SCALE})`, transformOrigin: `${tx}px ${ty}px`, transformBox: "view-box" }}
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
                    lit(i) ? "bg-foreground text-background ring-foreground" : "bg-background text-foreground ring-border",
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
