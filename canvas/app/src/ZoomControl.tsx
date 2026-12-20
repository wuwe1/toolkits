import { ChevronDown } from "lucide-react";
import { Fragment } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { useZoomPercent } from "@/zoom";

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

/** A shortcut as this platform writes it on one keycap: ⌘K on a Mac, Ctrl+K elsewhere. */
export const shortcut = (key: string, modifier: "mod" | "shift" = "mod") =>
  modifier === "shift" ? (MAC ? `⇧${key}` : `Shift+${key}`) : MAC ? `⌘${key}` : `Ctrl+${key}`;

/** What the zoom menu does; App binds the same keys. */
export type ZoomAction = "in" | "out" | "actual" | "fit";

const ITEMS: [ZoomAction, string, string][] = [
  ["in", "放大", shortcut("+")],
  ["out", "缩小", shortcut("−")],
  ["actual", "缩放到 100%", shortcut("0", "shift")],
  ["fit", "适应窗口", shortcut("1", "shift")],
];

/** The canvas's only floating control: the zoom it is at, and a menu to change it. */
export function ZoomControl({ onZoom, className }: { onZoom: (action: ZoomAction) => void; className?: string }) {
  const percent = useZoomPercent();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className={cn("h-8 gap-0.5 rounded-full pr-2 pl-3 text-xs font-medium tabular-nums", className)} aria-label="缩放">
          {percent}%
          <ChevronDown className="size-3.5 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" sideOffset={8} className="w-52 max-md:w-44">
        {ITEMS.map(([action, label, keys], i) => (
          <Fragment key={action}>
            {i === 2 && <DropdownMenuSeparator />}
            <DropdownMenuItem onSelect={() => onZoom(action)}>
              {label}
              <Kbd className="ml-auto max-md:hidden">{keys}</Kbd>
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
