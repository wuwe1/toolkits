import { ImageOff } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Flow } from "@/Flow";
import { cn } from "@/lib/utils";
import { Hole, Waiting } from "@/Problems";
import { Storyboard } from "@/Storyboard";
import { useDark } from "@/theme";
import { useFull } from "@/zoom";
import type { Picture as PictureData, ViewBoard } from "../../server/view.ts";

/** What can be pointed at, selected and linked to: the overlay writes its name above it (Overlay.tsx). */
export function Frame({ anchor, children, className }: { anchor: string; children: ReactNode; className?: string }) {
  return (
    <div data-anchor={anchor} data-frame={anchor} className={cn("w-max flex-none", className)}>
      {children}
    </div>
  );
}

/** Frames that belong together, on a tinted ground, as a design tool's section. */
export function Section({ anchor, children }: { anchor: string; children: ReactNode }) {
  return (
    <Frame anchor={anchor} className="rounded-[40px] bg-section p-12">
      {children}
    </Frame>
  );
}

/**
 * A picture in the theme's variant: one without a dark variant shows its light one in both. While
 * it is small on screen it shows its thumbnail, and the full image over it once it is not. One
 * that does not load shows an empty state in its place; the missing file is reported as a problem
 * on the frame.
 */
export function Picture({ picture, className }: { picture: PictureData; className?: string }) {
  const size = { width: picture.width, height: picture.height };
  const dark = useDark() && picture.dark !== undefined;
  const src = (dark && picture.dark) || picture.light;
  const thumbnail = dark ? picture.thumbnail?.dark : picture.thumbnail?.light;
  const full = useFull(picture.width, thumbnail ? picture.thumbnail?.width : undefined);
  const shown = thumbnail ?? src;
  const [broken, setBroken] = useState<string | null>(null);
  const gone = broken === shown;
  return (
    <div className={cn("relative overflow-hidden rounded-[28px] bg-card", className)} style={size}>
      <img
        src={shown}
        {...size}
        alt=""
        draggable={false}
        decoding="async"
        // A full image far off screen waits until the view nears it; a thumbnail is small enough to load at once.
        loading={thumbnail ? undefined : "lazy"}
        onError={() => setBroken(shown)}
        className={cn("block", gone && "invisible")}
      />
      {thumbnail && full && !gone && <Sharp key={src} src={src} size={size} />}
      {gone && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-foreground/[0.03] text-[15px] text-muted-foreground">
          <ImageOff className="size-8 opacity-60" />
          图片不存在
        </div>
      )}
    </div>
  );
}

/** A full image over its thumbnail, shown once decoded: zooming in never flashes an empty frame. */
function Sharp({ src, size }: { src: string; size: { width: number; height: number } }) {
  const [ready, setReady] = useState(false);
  return (
    <img
      src={src}
      {...size}
      alt=""
      draggable={false}
      decoding="async"
      loading="lazy"
      onLoad={(event) => void event.currentTarget.decode().finally(() => setReady(true))}
      className={cn("absolute inset-0", !ready && "invisible")}
    />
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
export function Board({ board }: { board: ViewBoard }) {
  const { content, id } = board;
  switch (content.kind) {
    case "waiting":
      return (
        <Frame anchor={id}>
          <Waiting />
        </Frame>
      );
    case "missing":
      return (
        <Frame anchor={id}>
          <Hole problem={content.problem} />
        </Frame>
      );
    case "image":
      return (
        <Frame anchor={id}>
          <Picture picture={content.picture} />
        </Frame>
      );
    case "storyboard":
      return (
        <Section anchor={id}>
          <Storyboard anchor={id} given={content.given} frames={content.frames} />
        </Section>
      );
    case "flow":
      return <Flow flow={content} anchor={id} />;
    case "html":
      return (
        <Frame anchor={id}>
          <div className={cn("content rounded-2xl bg-card p-7", WIDTH[content.block])} dangerouslySetInnerHTML={{ __html: content.html }} />
        </Frame>
      );
  }
}
