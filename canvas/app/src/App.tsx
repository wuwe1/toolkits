import { ChevronLeft, PanelLeft, X } from "lucide-react";
import { memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Board } from "@/Board";
import { Camera } from "@/camera";
import { copyText } from "@/clipboard";
import { type Command, commandOf, shortcut } from "@/commands";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { type Area, onScreen, type View as CameraView, visible } from "@/geometry";
import { Help } from "@/Help";
import { factsOf } from "@/inspect";
import { Inspector } from "@/Inspector";
import { LegendSlot } from "@/legend";
import { cn } from "@/lib/utils";
import { hashOf, placeOfHash } from "@/link";
import { boxIn } from "@/measure";
import { childAnchor, outline } from "@/outline";
import { type Mark, Overlay } from "@/Overlay";
import { placeOf, ProblemBody, problemsOf } from "@/Problems";
import { selection, useSelected } from "@/selection";
import { Sidebar } from "@/Sidebar";
import { Stage } from "@/stage";
import { useTheme } from "@/theme";
import { Toast } from "@/Toast";
import { useWide, wide } from "@/wide";
import { zoom } from "@/zoom";
import { ZoomControl } from "@/ZoomControl";
import type { Problem, View, ViewPage } from "../../server/view.ts";

/** Each page's view by its title, kept while the tab is open, so switching pages and reloading keep the place. */
const views: Record<string, CameraView> = JSON.parse(sessionStorage.getItem("views") ?? "{}");
addEventListener("pagehide", () => sessionStorage.setItem("views", JSON.stringify(views)));

/** The declaration the panel shows, and those it was reached through. */
type Reading = { open: string | null; trail: string[] };
const CLOSED: Reading = { open: null, trail: [] };

export function App({ initial }: { initial: View }) {
  const [view, setView] = useState(initial);
  const [start] = useState(() => {
    const place = placeOfHash(initial.pages, location.hash);
    selection.select(place.anchor);
    return place;
  });
  const [chosen, setPage] = useState(start.page);
  // The last page, what nothing placed, comes and goes as adapters run.
  const page = Math.min(chosen, view.pages.length - 1);
  // A reload comes back to the view it left; only a link opened anew goes to its frame.
  const [revealing, setRevealing] = useState<string | null>(() => (views[initial.pages[start.page]?.title] ? null : start.anchor));
  const [theme, setTheme] = useTheme();
  const [detail, setDetail] = useState(CLOSED);
  const [panel, setPanel] = useState(() => localStorage.getItem("panel") !== "closed");
  const [sheet, setSheet] = useState(false);
  const [help, setHelp] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [stage] = useState(() => new Stage());
  const search = useRef<HTMLInputElement | null>(null);
  const isWide = useWide();
  const selected = useSelected();
  const pages = useMemo(() => outline(view), [view]);
  const shown = view.pages[page];
  const facts = useMemo(() => (selected ? factsOf(shown, selected) : null), [shown, selected]);
  const box = useSyncExternalStore(stage.subscribe, () => stage.scene.box(selected));

  useEffect(() => localStorage.setItem("panel", panel ? "open" : "closed"), [panel]);
  useEffect(() => history.replaceState(null, "", hashOf(view.pages, { page, anchor: facts ? selected : null })), [view, page, facts, selected]);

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

  /** Shows a page, and on it a frame if one is named, selected and framed. */
  const go = useCallback((to: number, anchor: string | null = null) => {
    selection.hover(null);
    selection.select(anchor);
    setPage(to);
    setRevealing(anchor);
    setDetail(CLOSED);
    setSheet(false);
  }, []);

  // A link pasted into the open tab.
  useEffect(() => {
    const moved = () => {
      const place = placeOfHash(view.pages, location.hash);
      go(place.page, place.anchor);
    };
    addEventListener("hashchange", moved);
    return () => removeEventListener("hashchange", moved);
  }, [view, go]);

  /** Opens a declaration in the panel, or goes to the frame a reference names. */
  const follow = useCallback(
    (ref: string) => {
      if (view.details[ref]) {
        setDetail(({ open, trail }) => ({ open: ref, trail: open && open !== ref ? [...trail, open] : trail }));
        return;
      }
      const target = view.pages.findIndex((p) => p.rows.flat().some((b) => b.id === ref || (b.content.kind === "html" && b.content.html.includes(`data-anchor="${ref}"`))));
      if (target >= 0) go(target, ref);
    },
    [view, go],
  );

  const pick = useCallback((anchor: string | null) => {
    selection.select(anchor);
    setDetail(CLOSED);
  }, []);

  const run = useCallback(
    (command: Command) => {
      const { camera, scene } = stage;
      const toggle = () => (wide.matches ? setPanel((p) => !p) : setSheet((s) => !s));
      const focus = (anchor: string | null) => {
        const box = scene.box(anchor);
        if (!box) return;
        pick(anchor);
        camera?.frame(box);
      };
      switch (command) {
        case "search":
          if (wide.matches) setPanel(true);
          else setSheet(true);
          // The input mounts with the panel or the sheet; wait for it.
          return requestAnimationFrame(() => requestAnimationFrame(() => search.current?.focus()));
        case "panel":
          return toggle();
        case "in":
          return camera?.zoomBy(1.5);
        case "out":
          return camera?.zoomBy(1 / 1.5);
        case "actual":
          return camera?.zoomTo(1);
        case "fit":
          return camera?.fit();
        case "focus":
          return focus(selection.selected);
        case "next":
          return focus(scene.next(selection.selected, 1));
        case "previous":
          return focus(scene.next(selection.selected, -1));
        case "parent":
          return selection.selected && focus(scene.holder(selection.selected));
        case "nextPage":
          return page < view.pages.length - 1 && go(page + 1);
        case "previousPage":
          return page > 0 && go(page - 1);
        case "link":
          return copyText(location.href, "已复制链接");
        case "clear":
          return detail.open ? setDetail(CLOSED) : selection.select(null);
        case "help":
          return setHelp(true);
      }
    },
    [stage, pick, go, page, view, detail.open],
  );

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      // An open menu, popover or dialog has the keys to itself, Escape included.
      const target = event.target as Element;
      if (event.defaultPrevented || target.closest?.("[role=dialog], [role=menu]")) return;
      const command = commandOf(event, Boolean(target.closest?.("input, textarea, [contenteditable]")));
      if (!command) return;
      event.preventDefault();
      run(command);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [run]);

  const reading = detail.open ? view.details[detail.open] : undefined;
  const insets = useMemo((): Area => {
    if (isWide) return { left: panel ? 248 : 0, top: 0, right: reading ? 520 : facts ? 240 : 0, bottom: 56 };
    return { left: 0, top: 0, right: 0, bottom: reading ? innerHeight * 0.72 : facts ? innerHeight * 0.46 : 64 };
  }, [isWide, panel, reading, facts]);

  const sidebar = (close: () => void) => (
    <Sidebar
      view={view}
      pages={pages}
      page={page}
      theme={theme}
      setTheme={setTheme}
      search={search}
      onCollapse={close}
      onPage={go}
      onReveal={go}
      onDetail={(id) => {
        setDetail({ open: id, trail: [] });
        setSheet(false);
      }}
      onProblem={(problem) => {
        const place = placeOf(view, problem);
        if (!place) return;
        if ("page" in place) return go(place.page, place.anchor);
        setSheet(false);
        setDetail({ open: place.detail, trail: [] });
      }}
    />
  );
  return (
    <TooltipProvider delayDuration={400}>
      <LegendSlot.Provider value={slot}>
        <div className="fixed inset-0 overflow-hidden bg-canvas">
          <Canvas
            key={shown.title}
            page={shown}
            frames={pages[page].frames}
            problems={view.problems}
            updating={view.updating}
            stage={stage}
            insets={insets}
            docked={isWide}
            reading={detail.open}
            revealing={revealing}
            onRevealed={() => setRevealing(null)}
            onFollow={follow}
            onPick={pick}
          />
          {panel && <aside className="fixed inset-y-0 left-0 hidden w-[248px] flex-col overflow-hidden bg-background ring-1 ring-border md:flex">{sidebar(() => setPanel(false))}</aside>}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                className={cn(
                  "fixed top-[max(12px,env(safe-area-inset-top))] left-[max(12px,env(safe-area-inset-left))] h-9 max-w-[70vw] gap-2 rounded-xl bg-background px-3 text-[12px] shadow-panel hover:bg-background max-md:h-10",
                  panel && "md:hidden",
                )}
                onClick={() => run("panel")}
                aria-label="显示侧栏"
              >
                <PanelLeft className="text-muted-foreground" />
                <span className="truncate font-medium">{shown.title}</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">
              显示侧栏
              <Kbd>{shortcut("panel")}</Kbd>
            </TooltipContent>
          </Tooltip>
          <Sheet open={sheet} onOpenChange={setSheet}>
            <SheetContent
              side="left"
              showCloseButton={false}
              // Focusing the first button on open would pop its tooltip over the sheet; the search
              // shortcut focuses the input itself.
              onOpenAutoFocus={(event) => event.preventDefault()}
              className="w-[300px] max-w-[85vw] gap-0 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:hidden"
            >
              <SheetTitle className="sr-only">{view.title}</SheetTitle>
              <SheetDescription className="sr-only">页面</SheetDescription>
              {sidebar(() => setSheet(false))}
            </SheetContent>
          </Sheet>
          <Bar insets={insets} hidden={!isWide && Boolean(facts || reading)}>
            <div ref={setSlot} className="peer flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] empty:hidden" />
            <span className="mx-1 h-4 w-px flex-none bg-border peer-empty:hidden" />
            <ZoomControl run={run} selected={facts !== null} />
          </Bar>
          {facts && !reading && <Inspector facts={facts} box={box} onClose={() => pick(null)} onFocus={() => run("focus")} onLink={() => run("link")} onReveal={(anchor) => go(page, anchor)} />}
          {reading && (
            <DetailPanel
              detail={reading}
              problems={view.problems.filter((p) => p.at && "fragment" in p.at && p.at.fragment === detail.open)}
              canGoBack={detail.trail.length > 0}
              onBack={() => setDetail(({ trail }) => ({ open: trail.at(-1) ?? null, trail: trail.slice(0, -1) }))}
              onClose={() => setDetail(CLOSED)}
              onFollow={follow}
            />
          )}
          <Help open={help} onOpenChange={setHelp} />
          <Toast />
        </div>
      </LegendSlot.Provider>
    </TooltipProvider>
  );
}

/** The canvas's tools, in the middle of the bottom of what no panel covers. */
function Bar({ insets, hidden, children }: { insets: Area; hidden: boolean; children: ReactNode }) {
  return (
    <div className={cn("pointer-events-none fixed bottom-[max(12px,env(safe-area-inset-bottom))] flex justify-center px-3", hidden && "hidden")} style={{ left: insets.left, right: insets.right }}>
      <div className="pointer-events-auto flex max-w-full items-center rounded-xl bg-background p-1 shadow-panel">{children}</div>
    </div>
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
  return (
    <aside
      data-panel
      className={cn(
        "fixed inset-x-0 bottom-0 z-20 flex h-[72vh] flex-col rounded-t-2xl pb-[env(safe-area-inset-bottom)]",
        "md:inset-x-auto md:top-0 md:right-0 md:h-auto md:w-[520px] md:rounded-none md:pb-0",
        "bg-background shadow-panel ring-1 ring-border md:shadow-none",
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

function Canvas({
  page,
  frames,
  problems,
  updating,
  stage,
  insets,
  docked,
  reading,
  revealing,
  onRevealed,
  onFollow,
  onPick,
}: {
  page: ViewPage;
  frames: ReturnType<typeof outline>[number]["frames"];
  problems: Problem[];
  updating: string[];
  stage: Stage;
  /** What the panels cover of the viewport. */
  insets: Area;
  /** Whether the panels stand beside the canvas rather than over it. */
  docked: boolean;
  /** The declaration the panel shows. */
  reading: string | null;
  revealing: string | null;
  onRevealed: () => void;
  onFollow: (ref: string) => void;
  onPick: (anchor: string | null) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const covered = useRef(insets);
  const arrived = useRef(false);
  const { title } = page;

  useLayoutEffect(() => {
    // A view the camera fitted by itself is not kept: the next visit fits again, to what is there then.
    const camera = new Camera(viewport.current!, world.current!, covered.current, views[title], (v, auto) => {
      if (auto) delete views[title];
      else views[title] = v;
      stage.look(v);
      zoom.set(v.k);
    });
    stage.camera = camera;
    const detach = camera.attach();
    return () => {
      detach();
      stage.camera = null;
    };
  }, [title, stage]);

  // Where the frames are changes only when one of them changes size, or the content does.
  useLayoutEffect(() => {
    const measure = () => stage.measure(world.current!);
    measure();
    const resized = new ResizeObserver(measure);
    for (const element of [world.current!, ...world.current!.querySelectorAll("[data-frame]")]) resized.observe(element);
    return () => resized.disconnect();
  }, [page, stage]);

  useLayoutEffect(() => {
    const { camera } = stage;
    const before = covered.current;
    covered.current = insets;
    if (!camera) return;
    camera.insets = insets;
    // Hiding the layers makes room; selecting something does not move the canvas under the pointer.
    if (camera.auto && before.left !== insets.left) camera.refit();
    // On a phone the panel comes up over what was just selected.
    const box = stage.scene.box(selection.selected);
    if (!docked && box && !visible(onScreen(box, camera.view), camera.area)) camera.center(box);
  }, [insets, docked, stage]);

  useEffect(() => {
    const el = viewport.current!;
    const frameAt = (event: MouseEvent) => {
      const name = (event.target as Element).closest<HTMLElement>("[data-name]");
      if (name) return name.dataset.name!;
      const { left, top } = el.getBoundingClientRect();
      const { x, y, k } = stage.view;
      return stage.scene.at((event.clientX - left - x) / k, (event.clientY - top - y) / k);
    };
    const move = (event: PointerEvent) => event.pointerType === "mouse" && !event.buttons && selection.hover(frameAt(event));
    const leave = () => selection.hover(null);
    let last: { x: number; y: number; at: number } | null = null;
    const click = (event: MouseEvent) => {
      const target = event.target as Element;
      // A diagram's lines are SVG links; the canvas follows them itself.
      if (target.closest("a[data-ref], svg a")) event.preventDefault();
      const ref = referenceAt(target);
      if (ref) return onFollow(ref);
      if (target.closest("summary, button, a")) return;
      const anchor = frameAt(event);
      onPick(anchor);
      // Counted here: iOS sends no dblclick where the page handles touches itself.
      const twice = last !== null && event.timeStamp - last.at < 350 && Math.hypot(event.clientX - last.x, event.clientY - last.y) < 24;
      last = twice ? null : { x: event.clientX, y: event.clientY, at: event.timeStamp };
      const box = stage.scene.box(anchor);
      if (twice && box) stage.camera?.frame(box);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    el.addEventListener("click", click);
    return () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      el.removeEventListener("click", click);
    };
  }, [stage, onFollow, onPick]);

  // Lights a diagram's box and the lines that touch it, and moves it out from under the panel.
  useEffect(() => {
    for (const svg of world.current!.querySelectorAll("svg")) highlight(svg, reading);
    const node = reading && world.current!.querySelector(`g.node[id="node:${CSS.escape(reading)}"]`);
    const { camera } = stage;
    if (!node || !camera) return;
    const box = boxIn(world.current!, node, camera.view.k);
    const on = onScreen(box, camera.view);
    const { left, top, right, bottom } = camera.area;
    if (on.x < left || on.x + on.width > right || on.y < top || on.y + on.height > bottom) camera.center(box);
  }, [reading, stage]);

  useEffect(() => {
    // A page just opened starts at its frame; on a page already shown the camera travels there.
    const travels = arrived.current;
    arrived.current = true;
    if (!revealing) return;
    const target = world.current!.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(revealing)}"]`);
    if (target && stage.camera) {
      stage.camera.frame(boxIn(world.current!, target, stage.view.k), travels);
      // A row of a table is no frame of its own: its table is selected, and the row lights up.
      if (target.dataset.frame === undefined) {
        selection.select(target.closest<HTMLElement>("[data-frame]")?.dataset.frame ?? null);
        target.animate([{ outline: "3px solid var(--select)", outlineOffset: "6px" }, { outline: "3px solid transparent", outlineOffset: "6px" }], { duration: 1200 });
      }
    }
    onRevealed();
  }, [revealing, onRevealed, stage]);

  const marks = useMemo(() => {
    const all = new Map<string, Mark>();
    for (const board of page.rows.flat()) {
      all.set(board.id, { problems: problemsOf(problems, board), updating: updating.includes(board.adapter) && board.content.kind !== "waiting" });
      if (board.content.kind === "flow") for (const tab of board.content.tabs) all.set(childAnchor(board.id, tab.to), { tab: true });
    }
    return all;
  }, [page, problems, updating]);

  return (
    <div ref={viewport} className="absolute inset-0 cursor-default touch-none overflow-hidden select-none data-dragging:cursor-grabbing data-dragging:**:cursor-grabbing">
      <div ref={world} className="absolute top-0 left-0 w-max origin-top-left">
        <Rows page={page} />
      </div>
      <Overlay stage={stage} frames={frames} marks={marks} />
    </div>
  );
}

/** What the camera moves; drawn again only when the content changes, not when a frame is selected. */
const Rows = memo(function Rows({ page }: { page: ViewPage }) {
  return (
    <div className="flex w-max flex-col gap-40">
      {page.rows.map((row, r) => (
        <div key={r} className="flex items-start gap-20">
          {row.map((board) => (
            <Board key={board.id} board={board} />
          ))}
        </div>
      ))}
    </div>
  );
});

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
