import type { View, ViewBoard, ViewFlow } from "../../server/view.ts";

/** Where a reference or a search lands on one screen inside a storyboard or a flow. */
export const childAnchor = (board: string, key: string | number) => `${board}#${key}`;

export type Kind = ViewBoard["content"]["kind"] | "declaration" | "table" | "list" | "diagram" | "sequence" | "screen";

/** A frame as the layers panel lists it: what it is, where it lands, the screens inside it. */
export type OutlineFrame = { title: string; anchor: string; kind: Kind; children: OutlineFrame[] };

export type OutlinePage = { title: string; index: number; frames: OutlineFrame[] };

/** Every page and the frames on it, in the order the manifest places them. */
export function outline(view: View): OutlinePage[] {
  return view.pages.map((page, index) => ({
    title: page.title,
    index,
    frames: page.rows.flat().map((board): OutlineFrame => {
      const { content } = board;
      const kind: Kind = content.kind === "html" ? content.block : content.kind;
      const children =
        content.kind === "storyboard"
          ? content.frames.map((f, i) => ({ title: f.title, anchor: childAnchor(board.id, i), kind: "screen" as const, children: [] }))
          : content.kind === "flow"
            ? flowFrames(content).map((f) => ({ title: f.title, anchor: childAnchor(board.id, f.id), kind: "screen" as const, children: [] }))
            : [];
      return { title: board.title, anchor: board.id, kind, children };
    }),
  }));
}

/** A flow's frames as the layers panel lists them: a group once, under its page's name, in the order its first screen is given. */
function flowFrames(flow: ViewFlow): { id: string; title: string }[] {
  const groups = new Map(flow.groups.map((g) => [g.id, g.title]));
  const seen = new Set<string>();
  return flow.nodes.flatMap((n) => {
    if (seen.has(n.frame)) return [];
    seen.add(n.frame);
    return [{ id: n.frame, title: groups.get(n.frame) ?? n.title }];
  });
}

/**
 * How well `text` answers `query`, for cmdk: 0 hides it. Case is ignored for Latin letters;
 * Chinese matches as a substring, since a title has no word breaks to match at. Every
 * space-separated term must appear; a match at the start ranks first.
 */
export function match(text: string, query: string): number {
  const hay = text.toLocaleLowerCase();
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return 1;
  if (!terms.every((t) => hay.includes(t))) return 0;
  return hay.startsWith(terms[0]) ? 1 : 0.5;
}
