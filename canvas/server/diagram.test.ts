import { test } from "node:test";
import assert from "node:assert/strict";
import { fold, nest, toDot } from "./diagram.ts";
import type { Diagram } from "./ir.ts";

test("a leaf held by one owner folds into it as a line; shared or structuring types keep their box", () => {
  const diagram: Diagram = {
    kind: "diagram",
    nodes: ["Root", "Item", "Tag", "Kind", "Ref"].map((id) => ({ id, title: id, ref: `swift:${id}` })),
    edges: [
      { from: "Root", to: "Item", label: "items", multiplicity: "*", style: "composition" },
      { from: "Item", to: "Tag", label: "tag", multiplicity: "0..1", style: "composition" },
      { from: "Root", to: "Kind", label: "kind", multiplicity: "1", style: "composition" },
      { from: "Root", to: "Ref", label: "refs", multiplicity: "*", style: "composition" },
      { from: "Item", to: "Ref", label: "ref", style: "association" },
    ],
  };
  const { boxes, lines, edges } = fold(diagram);
  assert.deepEqual(boxes.map((b) => b.id), ["Root", "Item", "Ref"]);
  assert.deepEqual(lines.get("Root"), [{ text: "kind: Kind", ref: "swift:Kind" }]);
  assert.deepEqual(lines.get("Item"), [{ text: "tag: Tag?", ref: "swift:Tag" }]);
  assert.deepEqual(edges.map((e) => `${e.from}-${e.to}`), ["Root-Item", "Root-Ref", "Item-Ref"]);
});

test("clusters draw as nested subgraphs; an edge to a cluster runs to its first node and stops at its border", () => {
  const diagram: Diagram = {
    kind: "diagram",
    nodes: ["Idle", "Connecting", "Ready", "Failed"].map((id) => ({ id, title: id })),
    clusters: [
      { id: "online", label: "在线", members: ["ready", "Connecting"] },
      { id: "ready", label: "可用", members: ["Ready"] },
    ],
    edges: [
      { from: "Idle", to: "online", style: "flow" },
      { from: "online", to: "Failed", label: "断开", style: "flow" },
      { from: "Connecting", to: "ready", style: "flow" },
    ],
  };
  const { representative, clusterOf } = nest(diagram.clusters!, new Set(diagram.nodes.map((n) => n.id)));
  assert.equal(representative.get("online"), "Ready", "depth first, in member order");
  assert.equal(clusterOf.get("ready"), "online");
  const dot = toDot(diagram);
  assert.match(dot, /compound=true, newrank=true/);
  assert.match(dot, /subgraph cluster_0 \{[^]*subgraph cluster_1 \{[^]*n2 \[[^]*\}[^]*n1 \[[^]*\}/, "可用 nests in 在线, with Ready in it and Connecting beside it");
  assert.match(dot, /n0 -> n2 \[arrowhead=normal, lhead=cluster_0\]/);
  assert.match(dot, /n2 -> n3 \[arrowhead=normal, ltail=cluster_0, xlabel=" 断开 "\]/);
  assert.match(dot, /n1 -> n2 \[arrowhead=normal, lhead=cluster_1\]/);
  assert.doesNotMatch(toDot({ ...diagram, clusters: undefined, edges: [] }), /compound/);
});
