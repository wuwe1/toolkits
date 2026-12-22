import { ChevronDown } from "lucide-react";
import { Fragment } from "react";
import { type Command, COMMANDS, shortcut } from "@/commands";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { useZoomPercent } from "@/zoom";

const ITEMS: Command[][] = [["in", "out", "actual"], ["fit", "focus"], ["help"]];

/** The zoom the canvas is at, and a menu to change it. */
export function ZoomControl({ run, selected }: { run: (command: Command) => void; selected: boolean }) {
  const percent = useZoomPercent();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="h-7 gap-0.5 rounded-md pr-1.5 pl-2 text-[12px] font-medium tabular-nums max-md:h-9" aria-label="缩放">
          {percent}%
          <ChevronDown className="size-3.5 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" sideOffset={8} className="w-52 max-md:w-44">
        {ITEMS.map((group, i) => (
          <Fragment key={i}>
            {i > 0 && <DropdownMenuSeparator className={i === 2 ? "max-md:hidden" : undefined} />}
            {group.map((command) => (
              <DropdownMenuItem key={command} disabled={command === "focus" && !selected} className={command === "help" ? "max-md:hidden" : undefined} onSelect={() => run(command)}>
                {COMMANDS[command].label}
                <Kbd className="ml-auto max-md:hidden">{shortcut(command)}</Kbd>
              </DropdownMenuItem>
            ))}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
