import type { Picture, ViewBoard, ViewFlow, ViewPage } from "../../server/view.ts";
import { childAnchor, type Kind } from "./outline.ts";

/** A way to or from a frame: the screen at its other end, and what the person does. */
export type Way = { anchor: string; title: string; label?: string; back: boolean };

/** What the inspector says about a frame. */
export type Facts = {
  title: string;
  kind: Kind;
  /** The titles of the frames that hold it, outermost first. */
  within: string[];
  source: string;
  adapter: string;
  picture?: Picture;
  /** A storyboard's step as the code sees it. */
  detail: string[];
  into: Way[];
  out: Way[];
};

export function factsOf(page: ViewPage, anchor: string): Facts | null {
  for (const board of page.rows.flat()) {
    if (board.id === anchor) return boardFacts(board);
    const { content } = board;
    const shared = { source: board.source, adapter: board.adapter, detail: [], into: [], out: [] };
    if (content.kind === "storyboard") {
      const i = content.frames.findIndex((_, i) => childAnchor(board.id, i) === anchor);
      if (i < 0) continue;
      const frame = content.frames[i];
      const beside = (at: number, label: string): Way[] =>
        content.frames[at] ? [{ anchor: childAnchor(board.id, at), title: content.frames[at].title, label, back: false }] : [];
      return {
        ...shared,
        title: frame.title,
        kind: "screen",
        within: [board.title],
        picture: frame.picture,
        detail: frame.detail,
        into: beside(i - 1, `${frame.actor} ${frame.caption}`),
        out: beside(i + 1, content.frames[i + 1] ? `${content.frames[i + 1].actor} ${content.frames[i + 1].caption}` : ""),
      };
    }
    if (content.kind === "flow") {
      const node = content.nodes.find((n) => childAnchor(board.id, n.id) === anchor);
      if (node) {
        const group = content.groups.find((g) => g.id === node.frame);
        return {
          ...shared,
          title: node.title,
          kind: "screen",
          within: [board.title, ...(group ? [group.title] : [])],
          // A picture's own source; the board's is only where the first one is drawn.
          source: node.source ?? "",
          picture: node.picture,
          ...ways(board.id, content, new Set([node.id])),
        };
      }
      const group = content.groups.find((g) => childAnchor(board.id, g.id) === anchor);
      if (group) {
        const members = new Set([group.id, ...content.nodes.filter((n) => n.frame === group.id).map((n) => n.id)]);
        return { ...shared, title: group.title, kind: "group", within: [board.title], source: "", ...ways(board.id, content, members) };
      }
    }
  }
  return null;
}

function boardFacts(board: ViewBoard): Facts {
  const { content } = board;
  return {
    title: board.title,
    kind: content.kind === "html" ? content.block : content.kind,
    within: [],
    source: board.source,
    adapter: board.adapter,
    ...(content.kind === "image" ? { picture: content.picture } : {}),
    detail: [],
    into: [],
    out: [],
  };
}

/** The links between `inside` and the rest of the flow, each end by its own name rather than its group's. */
function ways(board: string, flow: ViewFlow, inside: Set<string>): { into: Way[]; out: Way[] } {
  const titles = new Map([...flow.groups, ...flow.nodes].map((n) => [n.id, n.title]));
  const way = (id: string, link: ViewFlow["links"][number]): Way => ({
    anchor: childAnchor(board, id),
    title: titles.get(id) ?? id,
    ...(link.label ? { label: link.label } : {}),
    back: link.kind === "back",
  });
  return {
    into: flow.links.filter((l) => inside.has(l.to) && !inside.has(l.from)).map((l) => way(l.from, l)),
    out: flow.links.filter((l) => inside.has(l.from) && !inside.has(l.to)).map((l) => way(l.to, l)),
  };
}
