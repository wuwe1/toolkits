import elkjs from "elkjs/lib/elk.bundled.js";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api.js";
import type { Flow, FlowEdge, FlowNode } from "./ir.ts";
import type { FlowLabel } from "./view.ts";

/**
 * Room above a screen for its name, which the viewer (app/src/labels.ts) writes at one size on
 * screen however far out the canvas is zoomed: enough for it down to about a third of life size.
 */
export const CAPTION = 56;

/**
 * An arrow's label at its largest, since the viewer (app/src/Flow.tsx) draws it larger as the canvas
 * zooms out and the layout leaves room for that: one line of 30px text in a pill 1.7em tall, 0.8em padding. */
const LABEL = { font: 30, height: 51, padding: 48, wide: 1, narrow: 0.56 };

/** Wide enough for the label in the viewer's font; CJK runs about a full em, Latin about half. */
export function labelWidth(text: string): number {
  let ems = 0;
  for (const c of text) ems += /[\u1100-\uffff]/.test(c) ? LABEL.wide : LABEL.narrow;
  return Math.ceil(LABEL.padding + ems * LABEL.font);
}

export type Point = { x: number; y: number };

/**
 * A flow placed: every screen's top-left corner, every group's frame, and every arrow's path,
 * head and label box. An arrow runs between frames: `from` and `to` name a group, or a screen in
 * none. `area` is the area of the frame it leads into, which the viewer colors it by.
 */
export type FlowLayout = {
  width: number;
  height: number;
  /** `frame` is the group a screen is drawn in, or the screen itself. */
  nodes: { id: string; x: number; y: number; frame: string }[];
  groups: { id: string; title: string; x: number; y: number; width: number; height: number }[];
  edges: { from: string; to: string; points: Point[]; label?: FlowLabel; area?: string; kind?: FlowEdge["kind"] }[];
};

/** Inside a group's frame: room around its screens and between them. Each screen's caption sits above it, in the frame. */
export const GROUP = { padding: 32, gap: 64, aspect: 2.5 };

/**
 * Boxes in rows, each with its caption above it, in the order given: left to right, and one that
 * fits under the box before it goes there, so a small component does not take a phone screen's
 * height. Rows stand `between` apart
 * and wrap where the whole shows largest in a window `aspect` times as wide as tall.
 */
function rows(boxes: { width: number; height: number }[], gap: number, between: number, aspect: number): { at: Point[]; width: number; height: number } {
  const wrap = (limit: number) => {
    let [x, top, row, width] = [0, CAPTION, 0, 0];
    let column = { width: 0, bottom: 0 };
    const at = boxes.map((b) => {
      const under = column.bottom + gap + CAPTION;
      if (column.width >= b.width && under + b.height <= top + row) {
        column.bottom = under + b.height;
        return { x, y: under };
      }
      if (column.width) x += column.width + gap;
      if (x > 0 && x + b.width > limit) [x, top, row] = [0, top + row + CAPTION + between, 0];
      column = { width: b.width, bottom: top + b.height };
      width = Math.max(width, x + b.width);
      row = Math.max(row, b.height);
      return { x, y: top };
    });
    return { at, width, height: top + row };
  };
  const widest = Math.max(...boxes.map((b) => b.width));
  const all = boxes.reduce((sum, b) => sum + b.width + gap, 0);
  let best = wrap(widest);
  for (let limit = widest * 1.05; limit < all * 1.05; limit *= 1.05) {
    const next = wrap(limit);
    if (Math.max(next.width / aspect, next.height) < Math.max(best.width / aspect, best.height)) best = next;
  }
  return best;
}

/** From this many on, the pages a screen leads to are gathered into one frame. */
const MANY = 4;

/**
 * Pages that one screen leads to and that lead nowhere but back, such as a settings list's, stood
 * in a column of their own, each with two arrows: a map of 37 screens was four times as tall as
 * wide. Gathered into a group named for that screen, one arrow leads to them all. What each arrow
 * said is in the view's `links`.
 */
function gather(flow: Flow): Flow {
  const tabs = new Set((flow.tabs ?? []).map((t) => t.to));
  const leaves = new Map<string, FlowNode[]>();
  for (const node of flow.nodes) {
    if (node.group || tabs.has(node.id)) continue;
    const into = flow.edges.filter((e) => e.to === node.id);
    const out = flow.edges.filter((e) => e.from === node.id);
    const others = new Set([...into.map((e) => e.from), ...out.map((e) => e.to)]);
    if (!into.length || others.size !== 1 || others.has(node.id) || into.some((e) => e.kind === "back") || out.some((e) => e.kind !== "back")) continue;
    const [parent] = others;
    leaves.set(parent, [...(leaves.get(parent) ?? []), node]);
  }
  const home = new Map<string, string>();
  const groups = [...(flow.groups ?? [])];
  for (const [parent, nodes] of leaves) {
    if (nodes.length < MANY) continue;
    const id = `${parent}/pages`;
    const title = [...flow.nodes, ...(flow.groups ?? [])].find((n) => n.id === parent)!.title;
    const areas = new Set(nodes.map((n) => n.area));
    groups.push({ id, title, ...(areas.size === 1 && nodes[0].area ? { area: nodes[0].area } : {}) });
    for (const node of nodes) home.set(node.id, id);
  }
  if (!home.size) return flow;
  return {
    ...flow,
    groups,
    nodes: flow.nodes.map(({ area, ...node }) => (home.has(node.id) ? { ...node, group: home.get(node.id)! } : { ...node, ...(area ? { area } : {}) })),
    edges: flow.edges.map(({ label, ...edge }) => (home.has(edge.to) || label === undefined ? edge : { ...edge, label })),
  };
}

/** What an arrow or a tab that names `id` meets: the frame of the screen's group, or the screen. */
export function frameOf(flow: Flow): (id: string) => string {
  const group = new Map(flow.nodes.map((n) => [n.id, n.group ?? n.id]));
  return (id) => group.get(id) ?? id;
}

/** The area a frame is in: its group's, or its screen's when the screen is in no group. */
export function areaOf(flow: Flow): (frame: string) => string | undefined {
  const area = new Map<string, string | undefined>([...flow.nodes.map((n) => [n.id, n.area] as const), ...(flow.groups ?? []).map((g) => [g.id, g.area] as const)]);
  return (frame) => area.get(frame);
}

/** Each frame the layout places, in the order its first screen is given, with its screens' offsets inside it. */
function frames(flow: Flow) {
  const titles = new Map((flow.groups ?? []).map((g) => [g.id, g.title]));
  const members = new Map<string, FlowNode[]>();
  for (const node of flow.nodes) {
    const id = node.group ?? node.id;
    members.set(id, [...(members.get(id) ?? []), node]);
  }
  return [...members].map(([id, nodes]) => {
    if (!titles.has(id)) return { id, title: nodes[0].title, group: false, width: nodes[0].image.width, height: nodes[0].image.height, at: [{ id, x: 0, y: 0 }] };
    const inside = rows(nodes.map((n) => n.image), GROUP.gap, GROUP.gap, GROUP.aspect);
    const at = nodes.map((n, i) => ({ id: n.id, x: GROUP.padding + inside.at[i].x, y: GROUP.padding + inside.at[i].y }));
    return { id, title: titles.get(id)!, group: true, width: inside.width + GROUP.padding * 2, height: inside.height + GROUP.padding * 2, at };
  });
}

/** Which side of a label's box its line runs along: the horizontal run under or over its middle. */
export function lineSide(points: Point[], box: { x: number; y: number; width: number; height: number }): FlowLabel["line"] {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const runs = points.slice(1).flatMap((q, i) => {
    const p = points[i];
    return p.y === q.y && Math.min(p.x, q.x) <= cx && cx <= Math.max(p.x, q.x) ? [p.y] : [];
  });
  if (!runs.length) return "middle";
  const y = runs.reduce((a, b) => (Math.abs(b - cy) < Math.abs(a - cy) ? b : a));
  return y <= box.y ? "top" : y >= box.y + box.height ? "bottom" : "middle";
}

// elkjs is CommonJS; under Node's interop its class is the default export's `default` too.
const elk = new elkjs.default();

/**
 * Lays a flow out with ELK's layered algorithm, left to right. The order the nodes are given in
 * decides which way an arrow points: one to a node given earlier is a back edge, and is routed
 * between the layers, around the screens, never over them. The screens a tab bar shows come
 * first, in tab order: every screen leads to them, so they are where the map starts.
 */
export async function layoutFlow(given: Flow): Promise<FlowLayout> {
  const flow = gather(given);
  const frame = frameOf(flow);
  const roots = [...new Set((flow.tabs ?? []).map((t) => frame(t.to)))];
  const placed = frames(flow);
  const grouped = new Set(placed.filter((f) => f.group).map((f) => f.id));
  const area = areaOf(flow);
  // Arrows between variants of two pages are arrows between the pages: one per label. One from a
  // page to itself (a variant to another) says nothing the frame does not. A merged arrow runs
  // back only if each arrow in it does: a forward press must not be drawn faint.
  const merged = new Map<string, FlowEdge>();
  for (const edge of flow.edges) {
    const [from, to] = [frame(edge.from), frame(edge.to)];
    const key = JSON.stringify([from, to, edge.label ?? null]);
    if (from === to && grouped.has(from)) continue;
    const kept = merged.get(key);
    if (!kept) merged.set(key, { ...edge, from, to });
    else if (kept.kind !== edge.kind) delete kept.kind;
  }
  const arrows = [...merged.values()];
  if (!arrows.length && !(flow.tabs ?? []).length) return shelves(placed);
  const nodes = [...placed].sort((a, b) => rank(roots, a.id) - rank(roots, b.id));
  // ELK fails (a null dereference inside it) when an edge joins two nodes both held to the first
  // layer; a tab root joined to another by an edge of its own is left to the order alone.
  const joined = (id: string) => arrows.some((e) => e.from !== e.to && (e.from === id || e.to === id) && roots.includes(e.from) && roots.includes(e.to));
  const pinned = new Set(roots.filter((id) => !joined(id)));
  // Down the first column in tab order. Crossing minimization reorders a layer even with the
  // model order forced; semi-interactive mode keeps the order of nodes given a position.
  const order = roots.filter((id) => pinned.has(id));
  const position = (id: string) => ({ "elk.position": `(0,${order.indexOf(id) * 1000})` });
  const graph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.padding": `[top=${CAPTION},left=0,bottom=0,right=0]`,
      "elk.spacing.nodeNode": "96",
      "elk.layered.spacing.nodeNodeBetweenLayers": "120",
      "elk.spacing.edgeNode": "32",
      "elk.spacing.edgeEdge": "24",
      "elk.layered.spacing.edgeEdgeBetweenLayers": "24",
      "elk.layered.spacing.edgeNodeBetweenLayers": "32",
      "elk.spacing.edgeLabel": "8",
      "elk.edgeLabels.placement": "CENTER",
      "elk.layered.edgeLabels.centerLabelPlacementStrategy": "SPACE_EFFICIENT_LAYER",
      "elk.layered.cycleBreaking.strategy": "MODEL_ORDER",
      "elk.layered.considerModelOrder.strategy": "PREFER_EDGES",
      "elk.layered.crossingMinimization.forceNodeModelOrder": "true",
      "elk.layered.crossingMinimization.semiInteractive": "true",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
      "elk.layered.mergeEdges": "false",
    },
    children: nodes.map((node) => ({
      id: node.id,
      width: node.width,
      height: node.height,
      // The caption is a label outside the box, so ELK keeps arrows from running over it.
      labels: [{ text: node.title, width: Math.min(node.width, labelWidth(node.title)), height: CAPTION }],
      layoutOptions: { "elk.nodeLabels.placement": "OUTSIDE V_TOP H_LEFT", ...(pinned.has(node.id) ? { "elk.layered.layering.layerConstraint": "FIRST", ...position(node.id) } : {}) },
    })),
    edges: arrows.map((edge, i): ElkExtendedEdge => ({
      id: `e${i}`,
      sources: [edge.from],
      targets: [edge.to],
      labels: edge.label ? [{ text: edge.label, width: labelWidth(edge.label), height: LABEL.height }] : [],
    })),
  };
  const laid = await elk.layout(graph);
  const edges = new Map((laid.edges ?? []).map((e) => [e.id, e]));
  const corner = new Map((laid.children ?? []).map((n) => [n.id, { x: n.x ?? 0, y: n.y ?? 0 }]));
  return {
    width: laid.width ?? 0,
    height: laid.height ?? 0,
    ...cornered(placed, (id) => corner.get(id)!),
    edges: arrows.map((edge, i) => {
      const e = edges.get(`e${i}`)!;
      const points = (e.sections ?? []).flatMap((s, j) => [...(j ? [] : [s.startPoint]), ...(s.bendPoints ?? []), s.endPoint]);
      const label = e.labels?.[0];
      const box = label && { x: label.x ?? 0, y: label.y ?? 0, width: label.width ?? 0, height: label.height ?? 0 };
      const into = area(edge.to);
      return {
        from: edge.from,
        to: edge.to,
        points,
        ...(edge.label && box ? { label: { text: edge.label, ...box, line: lineSide(points, box) } } : {}),
        ...(into ? { area: into } : {}),
        ...(edge.kind ? { kind: edge.kind } : {}),
      };
    }),
  };
}

/** The placed frames' screens and groups, each frame's corner given by `corner`. */
function cornered(placed: ReturnType<typeof frames>, corner: (id: string) => Point): Pick<FlowLayout, "nodes" | "groups"> {
  return {
    nodes: placed.flatMap((f) => f.at.map((n) => ({ id: n.id, x: corner(f.id).x + n.x, y: corner(f.id).y + n.y, frame: f.id }))),
    groups: placed.filter((f) => f.group).map((f) => ({ id: f.id, title: f.title, ...corner(f.id), width: f.width, height: f.height })),
  };
}

/**
 * Between frames laid out in rows. Rows stand further apart: a whole catalog fits a window at
 * under a tenth of life size, and there each frame's name still needs its line above it.
 */
const SHELF = { gap: 96, between: 200, aspect: 1.6 };

/**
 * Frames joined by nothing (a catalog of components): ELK's layers would put them all in one
 * column. They read left to right in rows instead.
 */
function shelves(placed: ReturnType<typeof frames>): FlowLayout {
  const { at, width, height } = rows(placed, SHELF.gap, SHELF.between, SHELF.aspect);
  const corner = new Map(placed.map((f, i) => [f.id, at[i]]));
  return { width, height, ...cornered(placed, (id) => corner.get(id)!), edges: [] };
}

/** Where a node goes in the order: tab roots first, in tab order, then the rest as given. */
const rank = (roots: string[], id: string) => (roots.includes(id) ? roots.indexOf(id) - roots.length : 0);

/**
 * An SVG path through orthogonal points with each corner rounded, stopping `shorten` short of
 * the last point so the arrowhead drawn there is not run through by the line.
 */
export function roundedPath(points: Point[], radius = 12, shorten = 0): string {
  if (points.length < 2) return "";
  const pts = points.map((p) => ({ ...p }));
  const [a, b] = [pts.at(-2)!, pts.at(-1)!];
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (shorten && length) {
    b.x -= ((b.x - a.x) / length) * Math.min(shorten, length);
    b.y -= ((b.y - a.y) / length) * Math.min(shorten, length);
  }
  const round = (n: number) => Math.round(n * 10) / 10;
  let d = `M${round(pts[0].x)} ${round(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [prev, at, next] = [pts[i - 1], pts[i], pts[i + 1]];
    const r = Math.min(radius, Math.hypot(at.x - prev.x, at.y - prev.y) / 2, Math.hypot(next.x - at.x, next.y - at.y) / 2);
    const towards = (from: Point, to: Point, by: number) => {
      const l = Math.hypot(to.x - from.x, to.y - from.y) || 1;
      return { x: from.x + ((to.x - from.x) / l) * by, y: from.y + ((to.y - from.y) / l) * by };
    };
    const enter = towards(at, prev, r);
    const leave = towards(at, next, r);
    d += ` L${round(enter.x)} ${round(enter.y)} Q${round(at.x)} ${round(at.y)} ${round(leave.x)} ${round(leave.y)}`;
  }
  return `${d} L${round(pts.at(-1)!.x)} ${round(pts.at(-1)!.y)}`;
}

/** The arrowhead at the end of `points`: a triangle pointing along the last segment. */
export function arrowhead(points: Point[], length = 10, width = 8): string {
  const [a, b] = [points.at(-2)!, points.at(-1)!];
  const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const [ux, uy] = [(b.x - a.x) / l, (b.y - a.y) / l];
  const base = { x: b.x - ux * length, y: b.y - uy * length };
  const corner = (side: number) => `${Math.round((base.x - uy * side * width / 2) * 10) / 10},${Math.round((base.y + ux * side * width / 2) * 10) / 10}`;
  return `${b.x},${b.y} ${corner(1)} ${corner(-1)}`;
}
