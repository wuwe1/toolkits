import { ChevronLeft, PanelLeft, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Board } from "@/Board";
import { Camera, type View as CameraView } from "@/camera";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { placeOf, ProblemBody, problemsOf } from "@/Problems";
import { Sidebar } from "@/Sidebar";
import { useTheme } from "@/theme";
import { zoom } from "@/zoom";
import { shortcut, type ZoomAction, ZoomControl } from "@/ZoomControl";
import type { Problem, View, ViewPage } from "../../server/view.ts";

/** Floating chrome over the canvas: a pane of frosted glass. */
const glass = "bg-background/80 shadow-lg ring-1 ring-border backdrop-blur-xl backdrop-saturate-150";

const wide = matchMedia("(min-width: 768px)");

export function App({ initial }: { initial: View }) {
  const [view, setView] = useState(initial);
  const [chosen, setPage] = useState(() => Number(location.hash.slice(1)) || 0);
  // The last page, what nothing placed, comes and goes as adapters run.
  const page = Math.min(chosen, view.pages.length - 1);
  const [theme, setTheme] = useTheme();
  const [detail, setDetail] = useState<{ open: string | null; trail: string[] }>({ open: null, trail: [] });
  const [revealing, setRevealing] = useState<string | null>(null);
  const [panel, setPanel] = useState(() => localStorage.getItem("panel") !== "closed");
  const [sheet, setSheet] = useState(false);
  const camera = useRef<Camera | null>(null);
  const search = useRef<HTMLInputElement | null>(null);

  useEffect(() => history.replaceState(null, "", `#${page}`), [page]);
  useEffect(() => localStorage.setItem("panel", panel ? "open" : "closed"), [panel]);

  // A served canvas hears when its content or the viewer itself changes.
  useEffect(() => {
    if (!initial.live) return;
    let last = JSON.stringify(initial);
    const update = async () => {
      const text = await (await fetch("view.json")).text();
      if (text === last) return;
      last = text;
      setView(JSON.parse(text));
    };
    const viewer = document.querySelector<HTMLScriptElement>("script[type=module][src]")?.src;
    const rebuilt = async () => viewer && !(await (await fetch("./", { cache: "no-store" })).text()).includes(new URL(viewer).pathname.split("/").pop()!);
    let events: EventSource | null = null;
    const listen = () => {
      events = new EventSource("events");
      events.addEventListener("message", ({ data }) => (data === "reload" ? location.reload() : void update()));
    };
    // A stream holds one of the six connections Chrome opens to a host for as long as it is open,
    // and a seventh tab's pictures waited behind them. A hidden tab lets its stream go, and catches
    // up on what it missed when shown again.
    const visibility = async () => {
      if (document.hidden) {
        events?.close();
        events = null;
      } else if (!events) {
        listen();
        if (await rebuilt()) location.reload();
        else await update();
      }
    };
    if (!document.hidden) listen();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      events?.close();
    };
  }, [initial]);

  /** Opens a declaration in the panel, or goes to the frame a reference names. */
  const follow = useCallback(
    (ref: string) => {
      if (view.details[ref]) {
        setDetail(({ open, trail }) => ({ open: ref, trail: open && open !== ref ? [...trail, open] : trail }));
        return;
      }
      const target = view.pages.findIndex((p) => p.rows.flat().some((b) => b.id === ref || (b.content.kind === "html" && b.content.html.includes(`data-anchor="${ref}"`))));
      if (target < 0) return;
      setPage(target);
      setRevealing(ref);
    },
    [view],
  );

  const zoomBy = useCallback((action: ZoomAction) => {
    const c = camera.current;
    if (!c) return;
    if (action === "fit") c.fit();
    else if (action === "actual") c.zoomTo(1);
    else c.zoomBy(action === "in" ? 1.5 : 1 / 1.5);
  }, []);

  const focusSearch = useCallback(() => {
    if (wide.matches) setPanel(true);
    else setSheet(true);
    // The input mounts with the panel or the sheet; wait for it.
    requestAnimationFrame(() => requestAnimationFrame(() => search.current?.focus()));
  }, []);

  const togglePanel = useCallback(() => (wide.matches ? setPanel((p) => !p) : setSheet((s) => !s)), []);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      const typing = (event.target as Element | null)?.closest?.("input, textarea, [contenteditable]");
      const run = (action: () => void) => {
        event.preventDefault();
        action();
      };
      if (mod && event.key.toLowerCase() === "k") return run(focusSearch);
      if (mod && event.key === "\\") return run(togglePanel);
      if (mod && (event.key === "=" || event.key === "+")) return run(() => zoomBy("in"));
      if (mod && event.key === "-") return run(() => zoomBy("out"));
      if (typing || mod || event.altKey) return;
      if (event.key === "/") return run(focusSearch);
      // Shift+1 and Shift+0 by key position: the character they type depends on the layout.
      if (event.shiftKey && event.code === "Digit1") return run(() => zoomBy("fit"));
      if (event.shiftKey && event.code === "Digit0") return run(() => zoomBy("actual"));
      if (event.key === "+" || event.key === "=") return run(() => zoomBy("in"));
      if (event.key === "-") return run(() => zoomBy("out"));
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [focusSearch, togglePanel, zoomBy]);

  const sidebar = (close: () => void) => (
    <Sidebar
      view={view}
      page={page}
      theme={theme}
      setTheme={setTheme}
      search={search}
      onCollapse={close}
      onPage={(p) => {
        setPage(p);
        setSheet(false);
      }}
      onReveal={(p, anchor) => {
        setPage(p);
        setRevealing(anchor);
        setSheet(false);
      }}
      onDetail={(id) => {
        setDetail({ open: id, trail: [] });
        setSheet(false);
      }}
      onProblem={(problem) => {
        const place = placeOf(view, problem);
        if (!place) return;
        setSheet(false);
        if ("detail" in place) return setDetail({ open: place.detail, trail: [] });
        setPage(place.page);
        setRevealing(place.anchor);
      }}
    />
  );
  return (
    <TooltipProvider delayDuration={400}>
      <div className="fixed inset-0 overflow-hidden bg-[oklch(0.965_0_0)] dark:bg-[oklch(0.12_0_0)]">
        <Canvas
          key={page}
          index={page}
          page={view.pages[page]}
          problems={view.problems}
          updating={view.updating}
          camera={camera}
          inset={panel}
          focus={detail.open}
          revealing={revealing}
          onRevealed={() => setRevealing(null)}
          onFollow={follow}
          onEmptyTap={() => setDetail({ open: null, trail: [] })}
        />
        {panel && <aside className={cn("fixed top-3 bottom-3 left-3 hidden w-[248px] flex-col overflow-hidden rounded-2xl md:flex", glass)}>{sidebar(() => setPanel(false))}</aside>}
        <div className={cn("fixed top-[max(12px,env(safe-area-inset-top))] left-[max(12px,env(safe-area-inset-left))]", panel && "md:hidden")}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className={cn("rounded-full", glass)} onClick={togglePanel} aria-label="显示侧栏">
                <PanelLeft />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">
              显示侧栏
              <Kbd>{shortcut("\\")}</Kbd>
            </TooltipContent>
          </Tooltip>
        </div>
        <Sheet open={sheet} onOpenChange={setSheet}>
          <SheetContent
            side="left"
            showCloseButton={false}
            // Focusing the first button on open would pop its tooltip over the sheet; the search
            // shortcut focuses the input itself.
            onOpenAutoFocus={(event) => event.preventDefault()}
            className="w-[300px] max-w-[85vw] gap-0 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:hidden">
            <SheetTitle className="sr-only">{view.title}</SheetTitle>
            <SheetDescription className="sr-only">页面</SheetDescription>
            {sidebar(() => setSheet(false))}
          </SheetContent>
        </Sheet>
        <div
          className={cn(
            "fixed right-[max(12px,env(safe-area-inset-right))] bottom-[max(12px,env(safe-area-inset-bottom))] rounded-full p-0.5",
            glass,
            detail.open && "max-md:hidden md:right-[544px]",
          )}
        >
          <ZoomControl onZoom={zoomBy} />
        </div>
        {detail.open && view.details[detail.open] && (
          <DetailPanel
            detail={view.details[detail.open]}
            problems={view.problems.filter((p) => p.at && "fragment" in p.at && p.at.fragment === detail.open)}
            canGoBack={detail.trail.length > 0}
            onBack={() => setDetail(({ trail }) => ({ open: trail.at(-1) ?? null, trail: trail.slice(0, -1) }))}
            onClose={() => setDetail({ open: null, trail: [] })}
            onFollow={follow}
          />
        )}
      </div>
    </TooltipProvider>
  );
}

/** A declaration beside the canvas on a wide screen, a sheet from the bottom on a phone. */
function DetailPanel({
  detail,
  problems,
  canGoBack,
  onBack,
  onClose,
  onFollow,
}: {
  detail: View["details"][string];
  problems: Problem[];
  canGoBack: boolean;
  onBack: () => void;
  onClose: () => void;
  onFollow: (ref: string) => void;
}) {
  useEffect(() => {
    const key = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <aside
      data-panel
      className={cn(
        "fixed inset-x-0 bottom-0 flex h-[72vh] flex-col rounded-t-2xl pb-[env(safe-area-inset-bottom)]",
        "md:inset-x-auto md:top-3 md:right-3 md:bottom-3 md:h-auto md:w-[520px] md:rounded-2xl md:pb-0",
        "bg-background shadow-2xl ring-1 ring-border",
      )}
    >
      <header className="flex items-center gap-2 border-b border-border px-3 py-2.5">
        {canGoBack && (
          <Button variant="ghost" size="icon" className="rounded-full" onClick={onBack} aria-label="返回">
            <ChevronLeft />
          </Button>
        )}
        <div className="min-w-0 flex-1 pl-1">
          <div className="truncate text-[15px] font-medium">{detail.title}</div>
          <div className="truncate font-mono text-[11px] text-muted-foreground">{detail.source}</div>
        </div>
        <Button variant="ghost" size="icon" className="rounded-full" onClick={onClose} aria-label="关闭">
          <X />
        </Button>
      </header>
      {problems.length > 0 && (
        <div className="flex flex-col gap-2.5 border-b border-border bg-amber-500/[0.06] px-6 py-3.5">
          {problems.map((problem, i) => (
            <ProblemBody key={i} problem={problem} />
          ))}
        </div>
      )}
      <div
        className="content min-h-0 flex-1 overflow-auto px-6 pt-5 pb-8"
        onClick={(event) => {
          const link = (event.target as Element).closest<HTMLElement>("a[data-ref]");
          if (!link) return;
          event.preventDefault();
          onFollow(link.dataset.ref!);
        }}
        dangerouslySetInnerHTML={{ __html: detail.html }}
      />
    </aside>
  );
}

/** Each page's view, kept while the tab is open, so switching pages and reloading keep the place. */
const views: Record<number, CameraView> = JSON.parse(sessionStorage.getItem("views") ?? "{}");

function Canvas({
  index,
  page,
  problems,
  updating,
  camera,
  inset,
  focus,
  revealing,
  onRevealed,
  onFollow,
  onEmptyTap,
}: {
  index: number;
  page: ViewPage;
  problems: Problem[];
  updating: string[];
  camera: React.RefObject<Camera | null>;
  /** Whether the layers panel takes the left of a wide screen. */
  inset: boolean;
  focus: string | null;
  revealing: string | null;
  onRevealed: () => void;
  onFollow: (ref: string) => void;
  onEmptyTap: () => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    // A view the camera fitted by itself is not kept: the next visit fits again, to what is there then.
    const c = new Camera(viewport.current!, world.current!, views[index], (v, auto) => {
      if (auto) delete views[index];
      else views[index] = v;
      sessionStorage.setItem("views", JSON.stringify(views));
      zoom.set(v.k);
    });
    camera.current = c;
    return c.attach();
  }, [index, camera]);

  // Panning captures the pointer, so a tap is told apart by how little it moved.
  useEffect(() => {
    const el = viewport.current!;
    let press: { target: Element; x: number; y: number; mouse: boolean } | null = null;
    const down = (event: PointerEvent) => (press = { target: event.target as Element, x: event.clientX, y: event.clientY, mouse: event.pointerType === "mouse" });
    const up = (event: PointerEvent) => {
      const tap = press && Math.hypot(event.clientX - press.x, event.clientY - press.y) < Camera.SLOP;
      if (tap && press) {
        const ref = referenceAt(press.target);
        if (ref) onFollow(ref);
        else if (!press.mouse && press.target.closest("summary")) {
          const details = press.target.closest("summary")!.parentElement as HTMLDetailsElement;
          details.open = !details.open;
        } else if (!press.target.closest("[data-board]")) onEmptyTap();
      }
      press = null;
    };
    // A diagram's lines are SVG links; the canvas follows them itself.
    const click = (event: MouseEvent) => (event.target as Element).closest("svg a") && event.preventDefault();
    el.addEventListener("pointerdown", down, true);
    el.addEventListener("pointerup", up, true);
    el.addEventListener("click", click);
    return () => {
      el.removeEventListener("pointerdown", down, true);
      el.removeEventListener("pointerup", up, true);
      el.removeEventListener("click", click);
    };
  }, [onFollow, onEmptyTap]);

  // Lights a diagram's box and the lines that touch it, and moves it out from under the panel.
  useEffect(() => {
    for (const svg of world.current!.querySelectorAll("svg")) highlight(svg, focus);
    if (!focus) return;
    const node = world.current!.querySelector(`g.node[id="node:${CSS.escape(focus)}"]`);
    const panel = document.querySelector("[data-panel]");
    if (!node || !panel) return;
    const box = node.getBoundingClientRect();
    const frame = viewport.current!.getBoundingClientRect();
    const over = panel.getBoundingClientRect();
    // The panel is a bottom sheet on a phone and a side sheet elsewhere; what is left is above or beside it.
    const open = over.width >= frame.width - 1 ? { ...rect(frame), bottom: over.top } : { ...rect(frame), right: over.left };
    if (box.left >= open.left && box.right <= open.right && box.top >= open.top && box.bottom <= open.bottom) return;
    camera.current?.center(box, open);
  }, [focus, camera]);

  useEffect(() => {
    if (!revealing) return;
    const target = world.current!.querySelector(`[data-anchor="${CSS.escape(revealing)}"]`);
    if (target) {
      camera.current?.frame(target.getBoundingClientRect(), rect(viewport.current!.getBoundingClientRect()));
      target.animate([{ outline: "3px solid var(--link)", outlineOffset: "6px" }, { outline: "3px solid transparent", outlineOffset: "6px" }], { duration: 1200 });
    }
    onRevealed();
  }, [revealing, onRevealed, camera]);

  return (
    <div ref={viewport} className={cn("absolute inset-0 cursor-grab touch-none select-none active:cursor-grabbing", inset && "md:left-[272px]")}>
      <div ref={world} className="absolute top-0 left-0 flex w-max origin-top-left flex-col gap-24 p-16">
        {page.rows.map((row, r) => (
          <div key={r} className="flex items-start gap-20">
            {row.map((board) => (
              <Board key={board.id} board={board} problems={problemsOf(problems, board)} updating={updating.includes(board.adapter)} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

const rect = (r: DOMRect) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });

/** The reference a tap lands on: a link, a diagram's line, or a diagram's box. */
function referenceAt(target: Element): string | null {
  const link = target.closest<HTMLElement>("a[data-ref]");
  if (link) return link.dataset.ref!;
  const href = target.closest("svg a")?.getAttribute("href") ?? target.closest("svg a")?.getAttribute("xlink:href");
  if (href?.startsWith("#")) return href.slice(1);
  const box = target.closest("g.node");
  return box ? box.id.slice("node:".length) : null;
}

function highlight(svg: SVGSVGElement, ref: string | null) {
  const node = ref && svg.querySelector(`g.node[id="node:${CSS.escape(ref)}"]`);
  svg.classList.toggle("focusing", Boolean(node));
  for (const el of svg.querySelectorAll(".focus, .near")) el.classList.remove("focus", "near");
  if (!node) return;
  node.classList.add("focus");
  const name = node.querySelector("title")!.textContent;
  const byName = new Map([...svg.querySelectorAll("g.node")].map((n) => [n.querySelector("title")!.textContent, n]));
  for (const edge of svg.querySelectorAll("g.edge")) {
    const [from, to] = edge.querySelector("title")!.textContent!.split("->");
    if (from !== name && to !== name) continue;
    edge.classList.add("near");
    byName.get(from === name ? to : from)?.classList.add("near");
  }
}
