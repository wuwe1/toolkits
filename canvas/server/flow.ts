import elkjs from "elkjs/lib/elk.bundled.js";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api.js";
import type { Flow, FlowEdge, FlowNode } from "./ir.ts";
import type { FlowLabel } from "./view.ts";

/**
 * The viewer (app/src/Flow.tsx) draws a screen's name and an arrow's label larger as the canvas
 * zooms out, so they stay readable over a whole map, up to these sizes; the layout leaves room
 * for them at that size. Room above a screen for its name: up to 26px text and an 8px gap.
 */
export const CAPTION = 40;

/** An arrow's label at its largest: one line of 30px text in a pill 1.7em tall, 0.8em padding. */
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
  nodes: { id: string; x: number; y: number }[];
  groups: { id: string; x: number; y: number; width: number; height: number }[];
  edges: { from: string; to: string; points: Point[]; label?: FlowLabel; area?: string; kind?: FlowEdge["kind"] }[];
};

/** Inside a group's frame: room around its screens and between them. Each screen's caption sits above it, in the frame. */
export const GROUP = { padding: 32, gap: 64 };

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
    let x = GROUP.padding;
    const at = nodes.map((n) => {
      const placed = { id: n.id, x, y: GROUP.padding + CAPTION };
      x += n.image.width + GROUP.gap;
      return placed;
    });
    const height = GROUP.padding * 2 + CAPTION + Math.max(...nodes.map((n) => n.image.height));
    return { id, title: titles.get(id)!, group: true, width: x - GROUP.gap + GROUP.padding, height, at };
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
export async function layoutFlow(flow: Flow): Promise<FlowLayout> {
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
    nodes: placed.flatMap((f) => f.at.map((n) => ({ id: n.id, x: corner.get(f.id)!.x + n.x, y: corner.get(f.id)!.y + n.y }))),
    groups: placed.filter((f) => f.group).map((f) => ({ id: f.id, ...corner.get(f.id)!, width: f.width, height: f.height })),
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

/** Between frames laid out in rows, and between rows, besides the caption above each frame. */
const SHELF = { gap: 96, aspect: 1.6 };

/**
 * Frames joined by nothing (a catalog of components): ELK's layers would put them all in one
 * column. They read left to right in the order given instead, a row wrapping at a width that makes
 * the whole about `aspect` wide, never narrower than the widest frame.
 */
function shelves(placed: ReturnType<typeof frames>): FlowLayout {
  const area = placed.reduce((sum, f) => sum + (f.width + SHELF.gap) * (f.height + CAPTION + SHELF.gap), 0);
  const limit = Math.max(...placed.map((f) => f.width), Math.sqrt(area * SHELF.aspect));
  const corner = new Map<string, Point>();
  let [x, y, row, width] = [0, CAPTION, 0, 0];
  for (const f of placed) {
    if (x > 0 && x + f.width > limit) [x, y, row] = [0, y + row + CAPTION + SHELF.gap, 0];
    corner.set(f.id, { x, y });
    width = Math.max(width, x + f.width);
    row = Math.max(row, f.height);
    x += f.width + SHELF.gap;
  }
  return {
    width,
    height: y + row,
    nodes: placed.flatMap((f) => f.at.map((n) => ({ id: n.id, x: corner.get(f.id)!.x + n.x, y: corner.get(f.id)!.y + n.y }))),
    groups: placed.filter((f) => f.group).map((f) => ({ id: f.id, ...corner.get(f.id)!, width: f.width, height: f.height })),
    edges: [],
  };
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
