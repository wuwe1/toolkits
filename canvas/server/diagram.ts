import { execFile } from "node:child_process";
import type { Diagram, DiagramCluster, DiagramEdge, DiagramNode } from "./ir.ts";

/**
 * Colors the DOT source draws with. The SVG keeps them as attributes; viewer.css matches each
 * one and swaps in the theme's color, so a diagram follows light and dark like the rest.
 */
export const INK = {
  card: "#fffffe",
  border: "#d0d0d1",
  line: "#9a9a9b",
  title: "#191919",
  kind: "#9b2c6c",
  summary: "#6b6b6c",
  /** A cluster's ground by how deep it is nested, outermost first; deeper ones repeat the last. */
  clusters: ["#f6f6f5", "#efefee", "#e8e8e7"],
  clusterBorder: "#dcdcdb",
};

const html = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const quoted = (text: string) => `"${text.replace(/["\\]/g, "\\$&")}"`;

/** Graphviz does not wrap labels. */
function wrap(text: string, width = 38): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

/** Plain text of a Markdown summary: ``Name`` and `code` keep their words. */
const plain = (markdown: string) => markdown.replace(/``([^`]+)``/g, (_, name: string) => name.split("/").pop()!).replace(/`([^`]+)`/g, "$1").replace(/\*\*?([^*]+)\*\*?/g, "$1");

/** The first sentence of a summary: what fits in a box. */
const firstSentence = (text: string) => text.split(/(?<=[.。;；])\s+/)[0];

/**
 * Which boxes a diagram draws. A type nothing hangs from (no composition out of it), held by
 * exactly one owner, folds into that owner as one line, `name: Type`: the overview keeps the
 * types that structure the model, and the folded ones still open from their line.
 */
export function fold(diagram: Diagram): { boxes: DiagramNode[]; lines: Map<string, { text: string; ref?: string }[]>; edges: DiagramEdge[] } {
  const owns = (id: string) => diagram.edges.some((e) => e.from === id && e.style === "composition");
  const into = (id: string) => diagram.edges.filter((e) => e.to === id);
  const folded = new Map<string, DiagramEdge>();
  for (const node of diagram.nodes.slice(1)) {
    const incoming = into(node.id);
    if (!owns(node.id) && incoming.length === 1 && incoming[0].style === "composition") folded.set(node.id, incoming[0]);
  }
  const lines = new Map<string, { text: string; ref?: string }[]>();
  for (const [id, edge] of folded) {
    const node = diagram.nodes.find((n) => n.id === id)!;
    const shape = edge.multiplicity === "*" ? `[${node.title}]` : edge.multiplicity === "0..1" ? `${node.title}?` : node.title;
    lines.set(edge.from, [...(lines.get(edge.from) ?? []), { text: `${edge.label ?? ""}: ${shape}`, ref: node.ref }]);
  }
  return {
    boxes: diagram.nodes.filter((n) => !folded.has(n.id)),
    lines,
    edges: diagram.edges.filter((e) => !folded.has(e.to) && !folded.has(e.from)),
  };
}

/**
 * DOT for a class diagram in the UML manner: a box per type (its kind, name, first sentence of
 * its summary, folded types as lines), a filled diamond at the owner for composition, a dashed
 * open arrow for association. Each box and line carries the `ref` it opens.
 */
export function toDot(diagram: Diagram): string {
  const { boxes, lines, edges: kept } = fold(diagram);
  const index = new Map(boxes.map((n, i) => [n.id, `n${i}`]));
  const { clusterOf, tree, representative } = nest(diagram.clusters ?? [], new Set(index.keys()));
  const nodes = boxes.map((node) => {
    const summary = node.summary ? wrap(plain(firstSentence(node.summary))).map(html).join("<br/>") : "";
    const attributes = (lines.get(node.id) ?? []).map(
      (line) => `<tr><td align="left"${line.ref ? ` href="#${html(line.ref)}" title="${html(line.ref)}"` : ""}><font point-size="12" face="Menlo" color="${INK.title}">${html(line.text)}</font></td></tr>`,
    );
    const rows = [
      `<tr><td align="left" balign="left">${node.kind ? `<font point-size="10" color="${INK.kind}">${html(node.kind)}</font><br/>` : ""}<font point-size="15" color="${INK.title}"><b>${html(node.title)}</b></font></td></tr>`,
      summary ? `<tr><td align="left" balign="left"><font point-size="11" color="${INK.summary}">${summary}</font></td></tr>` : "",
      attributes.length ? `<hr/>${attributes.join("")}` : "",
    ].join("");
    const label = `<<table border="1" cellborder="0" cellspacing="0" cellpadding="6" style="rounded" color="${INK.border}" bgcolor="${INK.card}">${rows}</table>>`;
    return `  ${index.get(node.id)} [id=${quoted(`node:${node.ref ?? node.id}`)}, label=${label}];`;
  });
  // An edge to a cluster runs to a node inside it and is clipped at the cluster's border
  // (compound=true with lhead/ltail); from a node already inside, it stays a plain edge.
  const edges = kept.flatMap((edge) => {
    const from = representative.get(edge.from) ?? edge.from;
    const to = representative.get(edge.to) ?? edge.to;
    if (!index.has(from) || !index.has(to)) return [];
    const inside = (node: string, cluster: string) => {
      for (let c = clusterOf.get(node); c; c = clusterOf.get(c)) if (c === cluster) return true;
      return false;
    };
    const clip = [
      tree.has(edge.from) && !inside(to, edge.from) ? `ltail=${tree.get(edge.from)!.name}` : "",
      tree.has(edge.to) && !inside(from, edge.to) ? `lhead=${tree.get(edge.to)!.name}` : "",
    ].filter(Boolean);
    const text = [edge.label, edge.multiplicity].filter(Boolean).join(" ");
    const shape =
      edge.style === "composition"
        ? "dir=both, arrowtail=diamond, arrowhead=none"
        : edge.style === "association"
          ? "style=dashed, arrowhead=vee"
          : "arrowhead=normal";
    // dot places a clipped edge's label where the unclipped edge would run, away from the line
    // drawn; an xlabel is placed by the line as drawn.
    const label = text ? `, ${clip.length ? "xlabel" : "label"}=${quoted(` ${text} `)}` : "";
    return [`  ${index.get(from)} -> ${index.get(to)} [${[shape, ...clip].join(", ")}${label}];`];
  });
  const byNode = new Map(boxes.map((node, i) => [node.id, nodes[i]]));
  const subgraph = (cluster: string, depth: number): string[] => {
    const { name, label, members } = tree.get(cluster)!;
    const fill = INK.clusters[Math.min(depth, INK.clusters.length - 1)];
    return [
      `  subgraph ${name} {`,
      `    graph [label=<<b>${html(label)}</b>>, labeljust=l, labelloc=t, style="rounded,filled", fillcolor="${fill}", color="${INK.clusterBorder}", penwidth=1, margin=16, fontsize=12, fontcolor="${INK.title}"];`,
      ...members.flatMap((m) => (tree.has(m) ? subgraph(m, depth + 1) : byNode.has(m) ? [`  ${byNode.get(m)!.trim()}`] : [])),
      "  }",
    ];
  };
  const top = [...boxes.filter((n) => !clusterOf.has(n.id)).map((n) => byNode.get(n.id)!), ...[...tree.keys()].filter((c) => !clusterOf.has(c)).flatMap((c) => subgraph(c, 0))];
  return [
    "digraph {",
    `  graph [rankdir=LR, bgcolor="transparent", nodesep=0.45, ranksep=1.1, pad=0.1, fontname="Helvetica"${tree.size ? CLUSTERED : ""}];`,
    '  node [shape=plain, fontname="Helvetica"];',
    `  edge [fontname="Helvetica", fontsize=11, color="${INK.line}", fontcolor="${INK.summary}", arrowsize=0.8, penwidth=1.2];`,
    ...top,
    ...edges,
    "}",
  ].join("\n");
}

// newrank ranks a cluster's nodes with the rest of the graph; without it dot ranks each cluster
// on its own and a cycle through one (connect, fail, retry) starts the map in the middle.
const CLUSTERED = ", compound=true, newrank=true, forcelabels=true";

/**
 * The clusters as Graphviz draws them: each cluster's subgraph name and the members still
 * drawn, which cluster holds each node or cluster, and the node an edge to a cluster runs to:
 * its first node, depth first in member order, so the same diagram always picks the same one.
 * A cluster left with no node (every one folded) is not drawn.
 */
export function nest(clusters: DiagramCluster[], drawn: Set<string>) {
  const byId = new Map(clusters.map((c) => [c.id, c]));
  const first = (id: string): string | undefined => {
    const c = byId.get(id);
    if (!c) return drawn.has(id) ? id : undefined;
    for (const m of c.members) {
      const found = first(m);
      if (found) return found;
    }
    return undefined;
  };
  const representative = new Map<string, string>();
  const tree = new Map<string, { name: string; label: string; members: string[] }>();
  const clusterOf = new Map<string, string>();
  clusters.forEach((c, i) => {
    const rep = first(c.id);
    if (!rep) return;
    representative.set(c.id, rep);
    tree.set(c.id, { name: `cluster_${i}`, label: c.label, members: c.members.filter((m) => drawn.has(m) || first(m)) });
  });
  for (const [id, { members }] of tree) for (const m of members) clusterOf.set(m, id);
  return { clusterOf, tree, representative };
}

const cache = new Map<string, Promise<string>>();

/** The diagram as SVG, laid out by Graphviz's `dot`. The same source is laid out once. */
export function layout(diagram: Diagram): Promise<string> {
  const dot = toDot(diagram);
  let svg = cache.get(dot);
  if (!svg) {
    svg = new Promise((done, failed) => {
      const child = execFile("dot", ["-Tsvg"], { maxBuffer: 32 << 20 }, (error, stdout, stderr) => {
        if (error) {
          const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
          return failed(new Error(missing ? "diagrams need Graphviz's `dot` on PATH" : `dot failed: ${stderr.trim() || error.message}`));
        }
        done(stdout.slice(stdout.indexOf("<svg")));
      });
      child.stdin!.end(dot);
    });
    cache.set(dot, svg);
    svg.catch(() => cache.delete(dot));
  }
  return svg;
}
