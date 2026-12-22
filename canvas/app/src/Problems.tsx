import { ChevronRight, LoaderCircle, TriangleAlert } from "lucide-react";
import { type ReactNode, useRef, useState, useSyncExternalStore } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import type { Problem, View, ViewBoard } from "../../server/view.ts";

const warning = "text-amber-600 dark:text-amber-400";

/** What a board shows about itself: problems from its own content, and whether its adapter failed since. */
export type BoardProblems = { own: Problem[]; stale?: Problem };

/** A cell with nothing in it: its fragment is missing, or yet to come. */
const empty = (board: ViewBoard) => board.content.kind === "missing" || board.content.kind === "waiting";

export function problemsOf(problems: Problem[], board: ViewBoard): BoardProblems {
  if (empty(board)) return { own: [] };
  return {
    own: problems.filter((p) => p.at && "fragment" in p.at && p.at.fragment === board.id),
    stale: problems.find((p) => p.at && "adapter" in p.at && p.at.adapter === board.adapter),
  };
}

/** Where a problem shows on the canvas: a frame on a page, a declaration in the detail panel, or nowhere. */
export type Place = { page: number; anchor: string } | { detail: string } | null;

export function placeOf(view: View, problem: Problem): Place {
  const at = problem.at;
  if (!at) return null;
  const pageOf = (has: (b: ViewBoard) => boolean) => view.pages.findIndex((p) => p.rows.flat().some(has));
  if ("cell" in at) {
    const page = view.pages.findIndex((p) => p.title === at.page);
    return page < 0 ? null : { page, anchor: at.cell };
  }
  if ("fragment" in at) {
    const page = pageOf((b) => b.id === at.fragment);
    if (page >= 0) return { page, anchor: at.fragment };
    return view.details[at.fragment] ? { detail: at.fragment } : null;
  }
  const page = pageOf((b) => b.adapter === at.adapter && !empty(b));
  if (page < 0) return null;
  return { page, anchor: view.pages[page].rows.flat().find((b) => b.adapter === at.adapter && !empty(b))!.id };
}

/** A fragment by the title its frame or declaration shows. */
function titleOf(view: View, fragment: string): string {
  const board = view.pages.flatMap((p) => p.rows.flat()).find((b) => b.id === fragment);
  return board?.title ?? view.details[fragment]?.title ?? fragment;
}

/** Where exactly, beyond what the row already says: the cell's page and row, the fragment's id. */
function location(problem: Problem): string | null {
  const at = problem.at;
  if (!at || "adapter" in at) return null;
  if ("cell" in at) return `页面「${at.page}」第 ${at.row} 行`;
  return at.fragment;
}

/** Problems by where they are: each page, then the adapters, then what is on no page. */
function groups(view: View, problems: Problem[]): [string, Problem[]][] {
  const by = new Map<string, Problem[]>();
  for (const problem of problems) {
    const at = problem.at;
    const place = placeOf(view, problem);
    const key = !at ? "其他" : "adapter" in at ? "适配器" : place && "page" in place ? view.pages[place.page].title : place ? "声明" : "其他";
    by.set(key, [...(by.get(key) ?? []), problem]);
  }
  const order = (key: string) => {
    const page = view.pages.findIndex((p) => p.title === key);
    return key === "适配器" ? -1 : page >= 0 ? page : view.pages.length + (key === "其他" ? 1 : 0);
  };
  return [...by].sort(([a], [b]) => order(a) - order(b));
}

/** A summary as written: `name` in backticks is an identifier, shown as code. */
export function Summary({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, i) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 1 ? (
          <code key={i} className="rounded bg-foreground/[0.06] px-[0.3em] py-[0.05em] font-mono text-[0.9em]">
            {part.slice(1, -1)}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** A problem's detail behind a disclosure: what it printed, what it may have meant. */
function Detail({ text, className }: { text: string; className?: string }) {
  return (
    <pre className={cn("m-0 max-h-60 overflow-auto rounded-md bg-foreground/[0.05] p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-foreground/80 select-text", className)}>
      {text}
    </pre>
  );
}

/** One line per problem, grouped by where; a row goes there, its chevron shows where exactly and the detail. */
export function ProblemList({ view, problems, onGo }: { view: View; problems: Problem[]; onGo: (problem: Problem) => void }) {
  const [open, setOpen] = useState<Set<Problem>>(new Set());
  const toggle = (p: Problem) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(p)) next.add(p);
      return next;
    });
  return (
    <div className="flex flex-col gap-1 py-1.5">
      {groups(view, problems).map(([title, list]) => (
        <section key={title} className="flex flex-col">
          <h3 className="m-0 px-3 pt-1.5 pb-1 text-[11px] font-medium text-muted-foreground">{title}</h3>
          {list.map((problem, i) => {
            const place = placeOf(view, problem);
            const expanded = open.has(problem);
            return (
              <div key={i} className="px-1.5">
                <div className="flex items-center rounded-md hover:bg-foreground/[0.05]">
                  <button
                    type="button"
                    disabled={!place}
                    className={cn(
                      "flex min-h-7 min-w-0 flex-1 items-center gap-2 pl-1.5 text-left text-[13px] max-md:min-h-10 max-md:text-[15px] disabled:cursor-default",
                      expanded && "items-start [&>svg]:mt-[0.3em]",
                    )}
                    onClick={() => onGo(problem)}
                  >
                    <TriangleAlert className={cn("size-3.5 flex-none", warning)} />
                    {/* Expanded, the line wraps instead of repeating itself below. */}
                    <span className={cn(expanded ? "py-1 leading-snug break-words" : "truncate")}>
                      {problem.at && "fragment" in problem.at && <span className="mr-1.5 font-medium">{titleOf(view, problem.at.fragment)}</span>}
                      <Summary text={problem.summary} />
                    </span>
                  </button>
                  <button
                    type="button"
                    className="grid size-7 flex-none place-items-center rounded text-muted-foreground hover:text-foreground max-md:size-10"
                    aria-label={expanded ? "收起" : "展开"}
                    aria-expanded={expanded}
                    onClick={() => toggle(problem)}
                  >
                    <ChevronRight className={cn("size-3.5 transition-transform", expanded && "rotate-90")} />
                  </button>
                </div>
                {expanded && (
                  <div className="flex flex-col gap-1.5 pt-1 pr-1.5 pb-2 pl-7">
                    {location(problem) && (
                      <div className={cn("text-[11px] break-all text-muted-foreground", problem.at && "fragment" in problem.at && "font-mono")}>{location(problem)}</div>
                    )}
                    {problem.detail && <Detail text={problem.detail} />}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}

const wide = matchMedia("(min-width: 768px)");
const useWide = () => useSyncExternalStore((change) => (wide.addEventListener("change", change), () => wide.removeEventListener("change", change)), () => wide.matches);

/**
 * The layers panel's one line about problems: a count, opening the list beside the panel on a
 * wide screen, from the bottom on a phone. Nothing about them is open until asked.
 */
export function ProblemsButton({ view, onGo }: { view: View; onGo: (problem: Problem) => void }) {
  const [open, setOpen] = useState(false);
  const isWide = useWide();
  const go = (problem: Problem) => {
    setOpen(false);
    onGo(problem);
  };
  const button = (
    <button
      type="button"
      className="flex h-7 w-full items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors hover:bg-foreground/[0.05] max-md:h-10 max-md:text-[15px]"
      onClick={isWide ? undefined : () => setOpen(true)}
    >
      <TriangleAlert className={cn("size-3.5", warning)} />
      问题
      <span className={cn("ml-auto text-[11px] font-medium tabular-nums", warning)}>{view.problems.length}</span>
    </button>
  );
  const list = <ProblemList view={view} problems={view.problems} onGo={go} />;
  return (
    <div className="border-t border-border p-1.5">
      {isWide ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>{button}</PopoverTrigger>
          <PopoverContent side="right" align="end" sideOffset={14} className="w-[400px] gap-0 p-0">
            <div className="max-h-[min(60vh,520px)] overflow-auto">{list}</div>
          </PopoverContent>
        </Popover>
      ) : (
        <>
          {button}
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetContent side="bottom" onOpenAutoFocus={(event) => event.preventDefault()} className="max-h-[75vh] gap-0 rounded-t-2xl p-0 pb-[env(safe-area-inset-bottom)]">
              <SheetTitle className="px-4 pt-4 pb-1 text-[15px]">问题</SheetTitle>
              <SheetDescription className="sr-only">每一行是一个问题，点按到它所在的地方</SheetDescription>
              <div className="min-h-0 overflow-auto pb-2">{list}</div>
            </SheetContent>
          </Sheet>
        </>
      )}
    </div>
  );
}

/**
 * A small warning chip beside a frame's name; it opens the problems it stands for. Sized in em,
 * so it grows with the name it sits by.
 */
export function ProblemChip({ problems, label }: { problems: Problem[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const touched = useRef(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          // On the canvas a mouse pans from anything outside a board; a touch pans from anywhere, so a tap opens it here.
          data-board
          className={cn(
            "inline-flex h-[1.6em] flex-none items-center gap-[0.3em] self-center rounded-full bg-amber-500/12 px-[0.55em] text-[0.8em] leading-none font-medium hover:bg-amber-500/20",
            warning,
          )}
          onPointerDown={(event) => {
            if (event.pointerType === "mouse") return;
            touched.current = true;
            setOpen((o) => !o);
          }}
          onClick={(event) => {
            // A touch already toggled it on pointerdown; the click after it, if it arrives, would toggle it back.
            if (touched.current) event.preventDefault();
            touched.current = false;
          }}
        >
          <TriangleAlert className="size-[1em]" />
          {label ?? (problems.length > 1 ? problems.length : null)}
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="start" collisionPadding={12} onOpenAutoFocus={(event) => event.preventDefault()} className="w-[360px] max-w-[calc(100vw-24px)] gap-2.5 p-3">
        {problems.map((problem, i) => (
          <ProblemBody key={i} problem={problem} />
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** A problem as a card states it: the line, then the detail behind a disclosure. */
export function ProblemBody({ problem, children }: { problem: Problem; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-start gap-2 text-[13px] leading-snug">
        <TriangleAlert className={cn("mt-[0.2em] size-3.5 flex-none", warning)} />
        <span className="break-words select-text">
          <Summary text={problem.summary} />
        </span>
      </div>
      {children}
      {problem.detail && (
        <details className="group/detail pl-5.5">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-3 transition-transform group-open/detail:rotate-90" />
            详情
          </summary>
          <Detail text={problem.detail} className="mt-1.5" />
        </details>
      )}
    </div>
  );
}

const hole = "w-[360px] cursor-auto rounded-2xl border-2 border-dashed border-foreground/15 bg-foreground/[0.02] p-5 text-muted-foreground";

/** Where a cell's fragment would be: a dashed frame saying why it is not there. */
export function Hole({ problem }: { problem: Problem }) {
  return (
    <div data-board className={hole}>
      <ProblemBody problem={problem} />
    </div>
  );
}

/** Where a cell's fragment will be, once its adapter has run. */
export function Waiting() {
  return (
    <div data-board className={cn(hole, "grid h-40 place-items-center")}>
      <Updating className="size-6" />
    </div>
  );
}

/** What it is beside is from before: an adapter is running, or about to. */
export function Updating({ className }: { className?: string }) {
  return <LoaderCircle role="img" aria-label="正在更新" className={cn("size-[1em] flex-none animate-spin text-muted-foreground motion-reduce:animate-none", className)} />;
}
