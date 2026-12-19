import { ImageOff } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Flow } from "@/Flow";
import { cn } from "@/lib/utils";
import { grow } from "@/grow";
import { type BoardProblems, Hole, ProblemChip } from "@/Problems";
import { Storyboard } from "@/Storyboard";
import type { Picture as PictureData, ViewBoard } from "../../server/view.ts";

/**
 * A frame as a design tool draws one: its name small at the top left, outside, and the content
 * under it. `anchor` lets a reference find it.
 */
export function Frame({
  title,
  note,
  anchor,
  badges,
  children,
  className,
}: {
  title: string;
  note?: string;
  anchor?: string;
  badges?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <figure data-anchor={anchor} className={cn("group/frame m-0 flex flex-none flex-col", className)}>
      <Caption title={title} note={note} badges={badges} />
      {children}
    </figure>
  );
}

/** A frame's name: 13px, 8px above the frame. A flow lays out around exactly that (server/flow.ts CAPTION). */
export function Caption({
  title,
  note,
  icon,
  badges,
  className,
  style,
}: {
  title: string;
  note?: string;
  icon?: ReactNode;
  badges?: ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <figcaption className={cn("mb-2 flex items-baseline gap-2 px-0.5 text-[13px] leading-none whitespace-nowrap text-muted-foreground", className)} style={style}>
      <span className="flex items-center gap-[0.35em] font-medium">
        {icon}
        {title}
      </span>
      {badges}
      {note && <span className="font-mono text-[11px] opacity-0 transition-opacity group-hover/frame:opacity-100">{note}</span>}
    </figcaption>
  );
}

/**
 * Frames that belong together, on a tinted ground with its name inside, as a design tool's section.
 * `legend` follows the name: what the reader needs to read the frames.
 */
export function Section({
  title,
  note,
  anchor,
  legend,
  badges,
  children,
}: {
  title: string;
  note?: string;
  anchor?: string;
  legend?: ReactNode;
  badges?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section data-anchor={anchor} className="group/section flex-none rounded-[36px] bg-foreground/[0.035] px-12 pt-8 pb-12 ring-1 ring-foreground/[0.06]">
      {/* A fixed height, so the name growing as the canvas zooms out never moves the frames under it. */}
      <header className="mb-6 flex h-14 items-center gap-[0.6em]" style={{ fontSize: grow(18, 12, 44) }}>
        <h2 className="m-0 text-[1em] leading-none font-semibold tracking-tight whitespace-nowrap">{title}</h2>
        {badges}
        {legend}
        {note && <span className="font-mono text-[11px] text-muted-foreground opacity-0 transition-opacity group-hover/section:opacity-100">{note}</span>}
      </header>
      {children}
    </section>
  );
}

/**
 * A picture in light and dark; the theme shows one. One that does not load shows an empty state
 * in its place; the missing file is reported as a problem on the frame.
 */
export function Picture({ picture, className }: { picture: PictureData; className?: string }) {
  const size = { width: picture.width, height: picture.height };
  const [broken, setBroken] = useState({ light: false, dark: false });
  const lost = (variant: "light" | "dark") => () => setBroken((b) => ({ ...b, [variant]: true }));
  // Which variant each theme shows: a picture without a dark one shows its light one in both.
  const lightGone = broken.light;
  const darkGone = picture.dark ? broken.dark : broken.light;
  return (
    <div className={cn("relative overflow-hidden rounded-[28px] ring-1 ring-border", className)} style={size}>
      <img src={picture.light} {...size} alt="" draggable={false} onError={lost("light")} className={cn("block", picture.dark && "dark:hidden", lightGone && "invisible")} />
      {picture.dark && <img src={picture.dark} {...size} alt="" draggable={false} onError={lost("dark")} className={cn("hidden dark:block", darkGone && "invisible")} />}
      {(lightGone || darkGone) && (
        <div
          className={cn(
            "absolute inset-0 flex-col items-center justify-center gap-3 bg-foreground/[0.03] text-[15px] text-muted-foreground",
            lightGone ? "flex" : "hidden",
            darkGone ? "dark:flex" : "dark:hidden",
          )}
        >
          <ImageOff className="size-8 opacity-60" />
          图片不存在
        </div>
      )}
    </div>
  );
}

const WIDTH: Record<string, string> = {
  declaration: "w-[560px]",
  list: "w-[560px]",
  table: "w-[1180px]",
  diagram: "w-max",
  sequence: "w-max",
};

/** The chips beside a frame's name: its adapter failed since (「未更新」), and its own problems. */
function Badges({ problems }: { problems: BoardProblems }) {
  if (!problems.stale && !problems.own.length) return null;
  return (
    <>
      {problems.stale && <ProblemChip problems={[problems.stale]} label="未更新" />}
      {problems.own.length > 0 && <ProblemChip problems={problems.own} />}
    </>
  );
}

export function Board({ board, problems }: { board: ViewBoard; problems: BoardProblems }) {
  const { content } = board;
  const note = [board.adapter, board.source].filter(Boolean).join(" · ");
  const badges = <Badges problems={problems} />;
  switch (content.kind) {
    case "missing":
      return (
        <Frame title={board.title} anchor={board.id} className="opacity-90">
          <Hole problem={content.problem} />
        </Frame>
      );
    case "image":
      return (
        <Frame title={board.title} note={note} anchor={board.id} badges={badges}>
          <div data-board>
            <Picture picture={content.picture} />
          </div>
        </Frame>
      );
    case "storyboard":
      return (
        <Section title={board.title} note={note} anchor={board.id} badges={badges}>
          <Storyboard anchor={board.id} given={content.given} frames={content.frames} />
        </Section>
      );
    case "flow":
      return <Flow flow={content} title={board.title} note={note} anchor={board.id} badges={badges} />;
    case "html":
      return (
        <Frame title={board.title} note={note} anchor={board.id} badges={badges}>
          <div
            data-board
            className={cn("content cursor-auto rounded-2xl bg-card p-7 shadow-sm ring-1 ring-border select-text", WIDTH[content.block])}
            dangerouslySetInnerHTML={{ __html: content.html }}
          />
        </Frame>
      );
  }
}
