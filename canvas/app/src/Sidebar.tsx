import { Command as CommandPrimitive } from "cmdk";
import { Braces, ChevronRight, File, type LucideIcon, Monitor, Moon, PanelLeftClose, Search, Sun, X } from "lucide-react";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { shortcut } from "@/commands";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { InputGroup, InputGroupAddon, InputGroupButton } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ICONS } from "@/kinds";
import { match, type OutlineFrame, type OutlinePage, pathTo } from "@/outline";
import { ProblemsButton, Updating } from "@/Problems";
import { selection, useSelected, useStanding } from "@/selection";
import type { Theme } from "@/theme";
import type { Problem, View } from "../../server/view.ts";

export type SidebarProps = {
  view: View;
  pages: OutlinePage[];
  page: number;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  onPage: (page: number) => void;
  /** Goes to a frame: its page, then the camera onto it. */
  onReveal: (page: number, anchor: string) => void;
  onDetail: (id: string) => void;
  /** Goes to where a problem shows. */
  onProblem: (problem: Problem) => void;
  onCollapse: () => void;
  search: RefObject<HTMLInputElement | null>;
};

/**
 * The layers panel, as a design tool has one: the project, a search over everything on the
 * canvas, the pages with the frames on each, a count of what drifted from the code, and the appearance.
 */
export function Sidebar(props: SidebarProps) {
  const { view, theme, setTheme, onCollapse, search } = props;
  const [query, setQuery] = useState("");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-start gap-1 py-2.5 pr-2 pl-4">
        <div className="min-w-0 flex-1 pt-1">
          <div className="truncate text-[13px] leading-tight font-semibold">{view.title}</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
            <span className="truncate">{view.stamp}</span>
            {view.updating.length > 0 && <Updating />}
          </div>
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="text-muted-foreground" onClick={onCollapse} aria-label="隐藏侧栏">
              <PanelLeftClose />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">
            隐藏侧栏
            <Kbd>{shortcut("panel")}</Kbd>
          </TooltipContent>
        </Tooltip>
      </header>
      <Command
        filter={(_, search, keywords) => match((keywords ?? []).join(" "), search)}
        className="h-auto min-h-0 flex-1 rounded-none! bg-transparent p-0"
      >
        <div className="px-2.5 pb-2">
          <InputGroup className="h-8 rounded-lg border-transparent max-md:h-10 bg-foreground/[0.05] transition-[background-color,box-shadow] focus-within:bg-background focus-within:ring-1 focus-within:ring-ring dark:bg-foreground/[0.07] dark:focus-within:bg-foreground/[0.07]">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <CommandPrimitive.Input
              ref={search}
              value={query}
              onValueChange={setQuery}
              placeholder="搜索"
              className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-[13px]"
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                if (query) setQuery("");
                else event.currentTarget.blur();
              }}
            />
            <InputGroupAddon align="inline-end">
              {query ? (
                <InputGroupButton size="icon-xs" className="rounded-full" onClick={() => setQuery("")} aria-label="清除">
                  <X />
                </InputGroupButton>
              ) : (
                <Kbd className="hidden md:inline-flex">{shortcut("search")}</Kbd>
              )}
            </InputGroupAddon>
          </InputGroup>
        </div>
        {query ? <Results {...props} /> : <Tree {...props} />}
      </Command>
      {view.problems.length > 0 && <ProblemsButton view={view} onGo={props.onProblem} />}
      <footer className="flex items-center justify-between gap-2 border-t border-border py-2 pr-2 pl-4">
        <span className="text-[13px] text-muted-foreground">外观</span>
        <Appearance theme={theme} setTheme={setTheme} />
      </footer>
    </div>
  );
}

/** What matches the search, by kind; arrow keys move through it, Enter goes there. */
function Results({ view, pages, onPage, onReveal, onDetail }: SidebarProps) {
  const frames = useMemo(() => {
    const all = (some: OutlineFrame[], page: OutlinePage, context: string): { frame: OutlineFrame; page: OutlinePage; context: string }[] =>
      some.flatMap((frame) => [{ frame, page, context }, ...all(frame.children, page, frame.title)]);
    return pages.flatMap((p) => all(p.frames, p, p.title));
  }, [pages]);
  return (
    <CommandList className="max-h-none min-h-0 flex-1 px-1.5 pb-2">
      <CommandEmpty className="py-8 text-[13px] text-muted-foreground">没有结果</CommandEmpty>
      <CommandGroup heading="页面">
        {pages.map((p) => (
          <CommandItem key={p.index} value={`page:${p.index}`} keywords={[p.title]} onSelect={() => onPage(p.index)} className="text-[13px] max-md:h-10">
            <File className="text-muted-foreground" />
            <span className="truncate">{p.title}</span>
          </CommandItem>
        ))}
      </CommandGroup>
      <CommandGroup heading="Frame">
        {frames.map(({ frame, page, context }) => {
          const Icon = ICONS[frame.kind];
          return (
            <CommandItem key={frame.anchor} value={`frame:${frame.anchor}`} keywords={[frame.title]} onSelect={() => onReveal(page.index, frame.anchor)} className="text-[13px] max-md:h-10">
              <Icon className="text-muted-foreground" />
              <span className="truncate">{frame.title}</span>
              <CommandShortcut className="max-w-[45%] truncate text-[11px] tracking-normal">{context}</CommandShortcut>
            </CommandItem>
          );
        })}
      </CommandGroup>
      <CommandGroup heading="声明">
        {Object.entries(view.details).map(([id, detail]) => (
          <CommandItem key={id} value={`detail:${id}`} keywords={[detail.title, id.slice(id.indexOf(":") + 1)]} onSelect={() => onDetail(id)} className="text-[13px] max-md:h-10">
            <Braces className="text-muted-foreground" />
            <span className="truncate">{detail.title}</span>
            <CommandShortcut className="max-w-[45%] truncate text-[11px] tracking-normal">{id.slice(0, id.indexOf(":"))}</CommandShortcut>
          </CommandItem>
        ))}
      </CommandGroup>
    </CommandList>
  );
}

const row = "flex h-7 max-md:h-10 max-md:text-[15px] w-full min-w-0 items-center gap-1.5 rounded-[5px] pr-2 text-left text-[12px]";
const heading = "px-4 pt-2.5 pb-1 text-[11px] font-medium text-muted-foreground";

/** The pages, and under them the layers of the one shown, as a design tool has them. */
function Tree({ pages, page, onPage, onReveal }: SidebarProps) {
  const frames = pages[page]?.frames ?? [];
  // A page of one board is that board: its frames stand at the top.
  const layers = frames.length === 1 && frames[0].children.length ? frames[0].children : frames;
  return (
    <>
      <div className={heading}>页面</div>
      <nav className="flex max-h-[38%] flex-none flex-col gap-px overflow-y-auto border-b border-border px-2 pb-2.5">
        {pages.map((p) => (
          <button
            key={p.title}
            type="button"
            title={p.title}
            aria-current={p.index === page ? "page" : undefined}
            className={cn(row, "flex-none pl-2", p.index === page ? "bg-foreground/[0.08] font-medium" : "hover:bg-foreground/[0.05]")}
            onClick={() => onPage(p.index)}
          >
            <span className="truncate">{p.title}</span>
          </button>
        ))}
      </nav>
      <div className={heading}>图层</div>
      <Layers key={page} frames={layers} onReveal={(anchor) => onReveal(page, anchor)} />
    </>
  );
}

/** Opens as deep as the selected frame and brings its row into view. */
function Layers({ frames, onReveal }: { frames: OutlineFrame[]; onReveal: (anchor: string) => void }) {
  const selected = useSelected();
  const [open, setOpen] = useState<Set<string>>(() => new Set(frames.filter((f) => f.kind !== "group" && f.children.length < 12).map((f) => f.anchor)));
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected) return;
    const path = pathTo(frames, selected).map((f) => f.anchor);
    setOpen((o) => (path.every((a) => o.has(a)) ? o : new Set([...o, ...path])));
    const timer = requestAnimationFrame(() => list.current?.querySelector(`[data-row="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(timer);
  }, [selected, frames]);
  const toggle = (anchor: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(anchor)) next.add(anchor);
      return next;
    });
  const rows = (some: OutlineFrame[], depth: number): React.ReactNode =>
    some.map((frame) => (
      <div key={frame.anchor}>
        <Row frame={frame} depth={depth} open={open.has(frame.anchor)} onToggle={() => toggle(frame.anchor)} onReveal={onReveal} />
        {open.has(frame.anchor) && rows(frame.children, depth + 1)}
      </div>
    ));
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div ref={list} className="px-2 pb-3" onPointerLeave={() => selection.hover(null)}>
        {rows(frames, 0)}
      </div>
    </ScrollArea>
  );
}

function Row({ frame, depth, open, onToggle, onReveal }: { frame: OutlineFrame; depth: number; open: boolean; onToggle: () => void; onReveal: (anchor: string) => void }) {
  const Icon = ICONS[frame.kind];
  const standing = useStanding(frame.anchor);
  return (
    <div
      data-row={frame.anchor}
      className={cn(row, "relative", standing === "selected" ? "bg-select/18 font-medium" : standing === "hovered" && "bg-foreground/[0.05]")}
      style={{ paddingLeft: depth * 16 }}
      onPointerEnter={(event) => event.pointerType === "mouse" && selection.hover(frame.anchor)}
    >
      {frame.children.length > 0 ? (
        <button type="button" className="grid size-5 flex-none place-items-center text-muted-foreground hover:text-foreground max-md:size-9" aria-label={open ? "收起" : "展开"} aria-expanded={open} onClick={onToggle}>
          <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
        </button>
      ) : (
        <span className="w-5 flex-none max-md:w-9" />
      )}
      <button type="button" className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left" title={frame.title} aria-current={standing === "selected" || undefined} onClick={() => onReveal(frame.anchor)}>
        <Icon className={cn("size-3.5 flex-none", frame.kind === "group" ? "text-select" : "text-muted-foreground")} />
        <span className="truncate">{frame.title}</span>
        <Count of={frame.children} />
      </button>
    </div>
  );
}

/** How many rows sit directly under this one. */
function Count({ of }: { of: readonly unknown[] }) {
  if (!of.length) return null;
  return <span className="ml-auto flex-none pl-2 text-[11px] font-normal text-muted-foreground tabular-nums">{of.length}</span>;
}

const THEMES: [Theme, string, LucideIcon][] = [
  ["auto", "跟随系统", Monitor],
  ["light", "浅色", Sun],
  ["dark", "深色", Moon],
];

/** Light, dark or the system's, as one segmented control. */
function Appearance({ theme, setTheme }: { theme: Theme; setTheme: (theme: Theme) => void }) {
  return (
    <ToggleGroup
      type="single"
      size="sm"
      spacing={0}
      value={theme}
      onValueChange={(value) => value && setTheme(value as Theme)}
      className="rounded-lg bg-foreground/[0.06] p-0.5"
      aria-label="外观"
    >
      {THEMES.map(([value, label, Icon]) => (
        <Tooltip key={value}>
          <TooltipTrigger asChild>
            <ToggleGroupItem
              value={value}
              aria-label={label}
              // The tooltip's trigger sets its own data-state over the toggle's, so the checked one is told by aria-checked.
              className="h-6 min-w-8 rounded-md! px-2 text-muted-foreground hover:bg-transparent aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-sm dark:aria-checked:bg-foreground/15"
            >
              <Icon />
            </ToggleGroupItem>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      ))}
    </ToggleGroup>
  );
}
