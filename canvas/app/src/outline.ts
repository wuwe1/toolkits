import type { View, ViewBoard, ViewFlow } from "../../server/view.ts";

/** Where a reference or a search lands on one screen inside a storyboard or a flow. */
export const childAnchor = (board: string, key: string | number) => `${board}#${key}`;

export type Kind = ViewBoard["content"]["kind"] | "declaration" | "table" | "list" | "diagram" | "sequence" | "screen" | "group";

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
            ? flowFrames(board.id, content)
            : [];
      return { title: board.title, anchor: board.id, kind, children };
    }),
  }));
}

/** A flow's frames as the layers panel lists them, in the order each one's first screen is given: a group, with its screens under it, or a screen in none. */
function flowFrames(board: string, flow: ViewFlow): OutlineFrame[] {
  const groups = new Map<string, OutlineFrame>(flow.groups.map((g) => [g.id, { title: g.title, anchor: childAnchor(board, g.id), kind: "group", children: [] }]));
  const listed = new Set<OutlineFrame>();
  for (const node of flow.nodes) {
    const screen: OutlineFrame = { title: node.title, anchor: childAnchor(board, node.id), kind: "screen", children: [] };
    const group = groups.get(node.frame);
    group?.children.push(screen);
    listed.add(group ?? screen);
  }
  return [...listed];
}

/** The frames that hold `anchor`, outermost first; empty when it is at the top or nowhere. */
export function pathTo(frames: OutlineFrame[], anchor: string): OutlineFrame[] {
  for (const frame of frames) {
    if (frame.children.some((c) => c.anchor === anchor)) return [frame];
    const path = pathTo(frame.children, anchor);
    if (path.length) return [frame, ...path];
  }
  return [];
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
