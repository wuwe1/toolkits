import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Frame, Picture } from "@/Board";
import { childAnchor } from "@/outline";
import type { Picture as PictureData, ViewStep } from "../../server/view.ts";

/**
 * A flow read left to right: what holds before it, then each screen, joined by an arrow that says
 * what led there. The code's side of a step opens from the arrow's label.
 */
export function Storyboard({ anchor, given, frames }: { anchor: string; given: ViewStep[]; frames: (ViewStep & { title: string; picture: PictureData })[] }) {
  return (
    <div className="flex items-center">
      {given.length > 0 && (
        <Frame title="前提" className="self-start">
          <ol data-board className="m-0 w-72 list-none space-y-0 divide-y divide-border rounded-2xl bg-card p-0 px-5 py-2 shadow-sm ring-1 ring-border">
            {given.map((step, i) => (
              <li key={i} className="flex items-baseline gap-2 py-3 text-sm">
                <Badge variant="secondary" className="flex-none">
                  {step.actor}
                </Badge>
                <Code detail={step.detail}>{step.caption}</Code>
              </li>
            ))}
          </ol>
        </Frame>
      )}
      {frames.map((frame, i) => (
        <div key={i} className="flex items-center">
          <Arrow n={i + 1} step={frame} />
          <Frame title={frame.title} anchor={childAnchor(anchor, i)}>
            <div data-board>
              <Picture picture={frame.picture} />
            </div>
          </Frame>
        </div>
      ))}
    </div>
  );
}

/** What led from one screen to the next: who did what, over a line with a head. */
function Arrow({ n, step }: { n: number; step: ViewStep }) {
  return (
    <div className="flex w-56 flex-none flex-col items-center gap-2 px-4">
      <div data-board className="flex max-w-full flex-col items-center gap-1.5 text-center">
        <div className="flex items-center gap-1.5">
          <span className="grid size-5 place-items-center rounded-full bg-foreground text-[11px] font-medium text-background">{n}</span>
          <Badge variant="secondary">{step.actor}</Badge>
        </div>
        <Code detail={step.detail}>
          <span className="block text-center text-[15px] leading-snug font-medium text-balance">{step.caption}</span>
        </Code>
      </div>
      <svg className="w-full text-foreground/60" height="12" viewBox="0 0 184 12" preserveAspectRatio="none" aria-hidden>
        <path d="M0 6 H176" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        <path d="M172 1 L183 6 L172 11 Z" fill="currentColor" />
      </svg>
    </div>
  );
}

/** Text that opens the step as the code sees it, when there is any. */
function Code({ detail, children }: { detail: string[]; children: React.ReactNode }) {
  if (!detail.length) return <span>{children}</span>;
  return (
    <Popover>
      <PopoverTrigger className="cursor-pointer rounded-md text-left decoration-muted-foreground/50 decoration-dotted underline-offset-4 hover:underline">
        {children}
      </PopoverTrigger>
      <PopoverContent className="w-auto max-w-[560px]">
        <div className="space-y-1 font-mono text-xs">
          {detail.map((line, i) => (
            <div key={i} className="break-all">
              {line}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
