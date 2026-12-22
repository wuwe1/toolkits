import { Command as CommandPrimitive } from "cmdk";
import {
  ArrowLeftRight,
  Braces,
  ChevronRight,
  File,
  Frame,
  GalleryHorizontalEnd,
  Image,
  List,
  type LucideIcon,
  Monitor,
  Moon,
  Network,
  PanelLeftClose,
  Search,
  Smartphone,
  SquareDashed,
  Sun,
  Table2,
  Workflow,
  X,
} from "lucide-react";
import { type RefObject, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { InputGroup, InputGroupAddon, InputGroupButton } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { type Kind, match, type OutlineFrame, outline } from "@/outline";
import { ProblemsButton, Updating } from "@/Problems";
import type { Theme } from "@/theme";
import { shortcut } from "@/ZoomControl";
import type { Problem, View } from "../../server/view.ts";

const ICONS: Record<Kind, LucideIcon> = {
  declaration: Braces,
  table: Table2,
  list: List,
  diagram: Network,
  sequence: ArrowLeftRight,
  html: Frame,
  image: Image,
  storyboard: GalleryHorizontalEnd,
  flow: Workflow,
  screen: Smartphone,
  missing: SquareDashed,
  waiting: SquareDashed,
};

export type SidebarProps = {
  view: View;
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
            <Kbd>{shortcut("\\")}</Kbd>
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
                <Kbd className="hidden md:inline-flex">{shortcut("K")}</Kbd>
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
function Results({ view, onPage, onReveal, onDetail }: SidebarProps) {
  const pages = useMemo(() => outline(view), [view]);
  const frames = pages.flatMap((p) =>
    p.frames.flatMap((f) => [
      { frame: f, page: p, context: p.title },
      ...f.children.map((child) => ({ frame: child, page: p, context: f.title })),
    ]),
  );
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

const row = "flex h-7 max-md:h-10 max-md:text-[15px] w-full min-w-0 items-center gap-1.5 rounded-md pr-2 text-left text-[13px] transition-colors hover:bg-foreground/[0.05]";

/** Every page, and under one the frames on it; the current page starts open. */
function Tree({ view, page, onPage, onReveal }: SidebarProps) {
  const pages = useMemo(() => outline(view), [view]);
  const [open, setOpen] = useState(() => new Set([page]));
  useEffect(() => setOpen((o) => (o.has(page) ? o : new Set(o).add(page))), [page]);
  const toggle = (i: number) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(i)) next.add(i);
      return next;
    });
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="px-4 pt-1 pb-1.5 text-[11px] font-medium text-muted-foreground">页面</div>
      <nav className="flex flex-col gap-px px-1.5 pb-2">
        {pages.map((p) => (
          <Collapsible key={p.index} open={open.has(p.index)} onOpenChange={() => toggle(p.index)}>
            <div
              className={cn(row, "group/page pl-0.5", p.index === page && "bg-foreground/[0.07] font-medium hover:bg-foreground/[0.09]")}
              aria-current={p.index === page ? "page" : undefined}
            >
              <CollapsibleTrigger asChild>
                <button type="button" className="grid size-6 flex-none place-items-center rounded text-muted-foreground hover:text-foreground" aria-label={open.has(p.index) ? "收起" : "展开"}>
                  <ChevronRight className={cn("size-3.5 transition-transform", open.has(p.index) && "rotate-90")} />
                </button>
              </CollapsibleTrigger>
              <button type="button" className="flex h-full min-w-0 flex-1 items-center gap-1.5" title={p.title} onClick={() => onPage(p.index)}>
                <span className="truncate">{p.title}</span>
                <Count of={p.frames} />
              </button>
            </div>
            <CollapsibleContent>
              <div className="flex flex-col gap-px py-px">
                {p.frames.map((f) => (
                  <FrameRow key={f.anchor} frame={f} depth={1} onReveal={(anchor) => onReveal(p.index, anchor)} />
                ))}
              </div>
            </CollapsibleContent>
          </Collapsible>
        ))}
      </nav>
    </ScrollArea>
  );
}

function FrameRow({ frame, depth, onReveal }: { frame: OutlineFrame; depth: number; onReveal: (anchor: string) => void }) {
  const Icon = ICONS[frame.kind];
  return (
    <>
      <button type="button" className={cn(row, "text-foreground/85")} style={{ paddingLeft: 8 + depth * 18 }} title={frame.title} onClick={() => onReveal(frame.anchor)}>
        <Icon className="size-3.5 flex-none text-muted-foreground" />
        <span className="truncate">{frame.title}</span>
        <Count of={frame.children} />
      </button>
      {frame.children.map((child) => (
        <FrameRow key={child.anchor} frame={child} depth={depth + 1} onReveal={onReveal} />
      ))}
    </>
  );
}

/** How many rows sit directly under this one, the same at every level, open or closed. */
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
