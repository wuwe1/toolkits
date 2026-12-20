import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "./ir.ts";

const output = (fragments: unknown[], ir = 1) => JSON.stringify({ ir, fragments });

test("a plain string is one run of text", () => {
  const { fragments } = parse(output([{ id: "a", title: "A", block: { kind: "list", items: ["one", [{ text: "two", ref: "b" }]] } }]));
  assert.deepEqual(fragments[0].block, { kind: "list", items: [[{ text: "one" }], [{ text: "two", ref: "b" }]] });
});

test("the error says where the output breaks the format", () => {
  assert.throws(() => parse(output([{ id: "a", title: "A", block: { kind: "table", columns: ["x", "y"], rows: [["1"]] } }])), /\$\.fragments\[0\]\.block\.rows\[0\]: has 1 cells for 2 columns/);
  assert.throws(() => parse(output([{ id: "a", title: "A", block: { kind: "chart" } }])), /\$\.fragments\[0\]\.block\.kind: expected "declaration", "table", "list", "image", "diagram", "sequence", "storyboard" or "flow"/);
  assert.throws(() => parse(output([{ id: "a b", title: "A", block: { kind: "list", items: [] } }])), /"a b" may use only/);
});

test("an id appears once in one adapter's output", () => {
  const twice = { id: "a", title: "A", block: { kind: "list", items: [] } };
  assert.throws(() => parse(output([twice, twice])), /"a" appears twice/);
});

test("a canvas refuses another version of the IR instead of misreading it", () => {
  assert.throws(() => parse(output([], 2)), /reads IR version 1, the adapter wrote 2/);
});

test("an image may carry its dark-mode picture", () => {
  const out = parse(JSON.stringify({ ir: 1, fragments: [{ id: "chat", title: "对话", block: { kind: "image", src: "a.png", dark: "b.png", width: 402, height: 874 } }] }));
  assert.deepEqual(out.fragments[0].block, { kind: "image", src: "a.png", dark: "b.png", width: 402, height: 874 });
});

test("a diagram's edges must join its own nodes", () => {
  const diagram = (edges: unknown[]) =>
    JSON.stringify({ ir: 1, fragments: [{ id: "model/App", title: "App", block: { kind: "diagram", nodes: [{ id: "App", title: "App", ref: "App" }, { id: "Host", title: "Host" }], edges } }] });
  const out = parse(diagram([{ from: "App", to: "Host", label: "hosts", multiplicity: "*", style: "composition" }]));
  assert.deepEqual(out.fragments[0].block, {
    kind: "diagram",
    nodes: [{ id: "App", title: "App", ref: "App" }, { id: "Host", title: "Host" }],
    edges: [{ from: "App", to: "Host", label: "hosts", multiplicity: "*", style: "composition" }],
  });
  assert.throws(() => parse(diagram([{ from: "App", to: "Window", style: "composition" }])), /edges\[0\]\.to: "Window" is not one of this diagram's nodes/);
});

test("a diagram's clusters nest its nodes, and an edge may start or end at one", () => {
  const nodes = ["Idle", "Connecting", "Ready", "Failed"].map((id) => ({ id, title: id }));
  const diagram = (clusters: unknown[], edges: unknown[] = []) =>
    JSON.stringify({ ir: 1, fragments: [{ id: "state/host", title: "Host", block: { kind: "diagram", nodes, edges, clusters } }] });
  const clusters = [
    { id: "online", label: "在线", members: ["Connecting", "ready"] },
    { id: "ready", label: "可用", members: ["Ready"] },
  ];
  const out = parse(diagram(clusters, [{ from: "Idle", to: "online", style: "flow" }, { from: "online", to: "Failed", label: "断开", style: "flow" }]));
  const block = out.fragments[0].block;
  assert.deepEqual(block.kind === "diagram" && block.clusters, clusters);
  assert.equal(block.kind === "diagram" && block.edges[0].to, "online");

  const fails = (c: unknown[], pattern: RegExp, edges: unknown[] = []) => assert.throws(() => parse(diagram(c, edges)), pattern);
  fails([{ id: "online", label: "在线", members: ["Gone"] }], /clusters\[0\]\.members\[0\]: "Gone" 不是这张图的节点或分组；改成已有的 id，或先加上它/);
  fails(
    [{ id: "a", label: "A", members: ["Ready"] }, { id: "b", label: "B", members: ["Ready"] }],
    /clusters\[1\]\.members\[0\]: "Ready" 已经在分组 "a" 里；一个节点或分组只能属于一个分组/,
  );
  fails(
    [{ id: "a", label: "A", members: ["b", "Idle"] }, { id: "b", label: "B", members: ["a"] }, { id: "c", label: "C", members: ["Ready", "a"] }],
    /"a" 已经在分组 "b" 里|分组 "a" 经由成员包含了自己；去掉形成环的那个成员/,
  );
  fails([{ id: "a", label: "A", members: ["b"] }, { id: "b", label: "B", members: ["a"] }], /分组 "a" 经由成员包含了自己/);
  fails([{ id: "Idle", label: "A", members: ["Ready"] }], /clusters\[0\]\.id: "Idle" 已经是一个节点或分组的 id/);
  fails([{ id: "a", label: "A", members: ["b"] }, { id: "b", label: "B", members: [] }], /分组 "a" 里没有节点；至少放进一个节点/);
  fails([], /edges\[0\]\.to: "online" is not one of this diagram's nodes or clusters/, [{ from: "Idle", to: "online", style: "flow" }]);
});

test("a sequence's steps run between its participants, and a step to anyone else is an error", () => {
  const sequence = (to: string) =>
    JSON.stringify({
      ir: 1,
      fragments: [{
        id: "flow", title: "Flow",
        block: {
          kind: "sequence",
          participants: [{ id: "agent", title: "Agent" }, { id: "state", title: "AppState", ref: "AppState" }],
          steps: [{ from: "agent", to, label: "call: add_host", style: "call", note: "connecting" }],
        },
      }],
    });
  const step = parse(sequence("state")).fragments[0].block;
  assert.deepEqual(step.kind === "sequence" && step.steps[0], { from: "agent", to: "state", label: "call: add_host", style: "call", note: "connecting" });
  assert.throws(() => parse(sequence("world")), /steps\[0\]\.to: "world" is not one of this sequence's participants/);
});

test("a storyboard's frames each carry a picture, and its given steps none", () => {
  const image = { kind: "image", src: "a.png", width: 402, height: 874 };
  const board = (frame: object) => output([{ id: "s", title: "S", block: { kind: "storyboard", given: [{ actor: "你", caption: "先" }], frames: [frame] } }]);
  const parsed = parse(board({ title: "侧栏", actor: "你", caption: "点", detail: [".show(.sidebar)"], image })).fragments[0].block;
  assert.deepEqual(parsed, {
    kind: "storyboard",
    given: [{ actor: "你", caption: "先", detail: [] }],
    frames: [{ title: "侧栏", actor: "你", caption: "点", detail: [".show(.sidebar)"], image }],
  });
  assert.throws(() => parse(board({ title: "侧栏", actor: "你", caption: "点" })), /\$\.fragments\[0\]\.block\.frames\[0\]\.image: expected an object/);
});

test("a flow's arrows join its own screens, may run back, and may repeat between two screens", () => {
  const image = { kind: "image", src: "a.png", width: 402, height: 874 };
  const flow = (nodes: unknown[], edges: unknown[]) => output([{ id: "map", title: "Map", block: { kind: "flow", nodes, edges } }]);
  const nodes = [{ id: "chat", title: "对话", image }, { id: "sidebar", title: "侧栏", image }];
  const edges = [
    { from: "chat", to: "sidebar", label: "待处理" },
    { from: "chat", to: "sidebar", label: "侧栏按钮" },
    { from: "sidebar", to: "chat" },
  ];
  assert.deepEqual(parse(flow(nodes, edges)).fragments[0].block, { kind: "flow", nodes, edges });
  assert.throws(() => parse(flow(nodes, [{ from: "chat", to: "settings" }])), /edges\[0\]\.to: "settings" is not one of this flow's nodes or groups; use one of "chat", "sidebar" or add a node with that id/);
  assert.throws(() => parse(flow([...nodes, { id: "chat", title: "又一个", image }], [])), /nodes\[2\]\.id: "chat" names two nodes/);
  assert.throws(() => parse(flow([{ id: "chat", title: "对话" }], [])), /nodes\[0\]\.image: expected an object/);
});

test("a flow's group holds the variants of one page, and arrows and tabs may name it", () => {
  const image = { kind: "image", src: "a.png", width: 402, height: 874 };
  const flow = (groups: unknown, nodes: unknown[], edges: unknown[] = []) => output([{ id: "map", title: "Map", block: { kind: "flow", groups, nodes, edges } }]);
  const groups = [{ id: "history", title: "历史" }];
  const nodes = [{ id: "chat", title: "对话", image }, { id: "history-1", title: "没有对话", image, group: "history" }, { id: "history-2", title: "有对话", image, group: "history" }];
  const edges = [{ from: "chat", to: "history", label: "历史" }, { from: "history-2", to: "chat", label: "返回" }];
  assert.deepEqual(parse(flow(groups, nodes, edges)).fragments[0].block, { kind: "flow", groups, nodes, edges });
  assert.throws(() => parse(flow(groups, [{ ...nodes[1], group: "settings" }])), /nodes\[0\]\.group: "settings" is not one of this flow's groups/);
  assert.throws(() => parse(flow(groups, [nodes[0]])), /groups: "history" holds no screen/);
  assert.throws(() => parse(flow(groups, [{ ...nodes[0], id: "history" }])), /nodes\[0\]\.id: "history" names two nodes or a node and a group/);
});

test("a flow's tab bar is said once, each tab showing one of its screens", () => {
  const image = { kind: "image", src: "a.png", width: 402, height: 874 };
  const flow = (tabs: unknown) => output([{ id: "map", title: "Map", block: { kind: "flow", nodes: [{ id: "chat", title: "对话", image }, { id: "terminal", title: "终端", image }], edges: [], tabs } }]);
  const tabs = [{ label: "对话", to: "chat" }, { label: "终端", to: "terminal" }];
  const block = parse(flow(tabs)).fragments[0].block;
  assert.deepEqual(block.kind === "flow" && block.tabs, tabs);
  const none = parse(flow(undefined)).fragments[0].block;
  assert.ok(none.kind === "flow" && !("tabs" in none), "a flow without a tab bar has no tabs");
  assert.throws(() => parse(flow([{ label: "Artifacts", to: "artifacts" }])), /tabs\[0\]\.to: "artifacts" is not one of this flow's nodes or groups; use one of "chat", "terminal" or add a node with that id/);
  assert.throws(() => parse(flow([{ to: "chat" }])), /tabs\[0\]\.label: expected a string/);
});

test("a flow's areas color the arrows into them: at most three, named by screens in no group and by groups", () => {
  const image = { kind: "image", src: "a.png", width: 402, height: 874 };
  const flow = (block: object) => output([{ id: "map", title: "Map", block: { kind: "flow", nodes: [], edges: [], ...block } }]);
  const areas = [{ id: "talk", title: "对话" }, { id: "work", title: "终端" }];
  const groups = [{ id: "history", title: "历史", area: "talk" }];
  const nodes = [
    { id: "chat", title: "对话", image, area: "talk" },
    { id: "history-1", title: "没有对话", image, group: "history" },
    { id: "terminal", title: "终端", image, area: "work" },
    { id: "settings", title: "设置", image },
  ];
  const edges = [{ from: "chat", to: "terminal", label: "整理周报" }, { from: "terminal", to: "chat", label: "返回", kind: "back" }];
  assert.deepEqual(parse(flow({ areas, groups, nodes, edges })).fragments[0].block, { kind: "flow", areas, groups, nodes, edges });

  const fails = (block: object, pattern: RegExp) => assert.throws(() => parse(flow(block)), pattern);
  fails({ areas, nodes: [{ ...nodes[0], area: "settings" }] }, /nodes\[0\]\.area: "settings" is not one of this flow's areas; add it to "areas" or leave "area" out/);
  fails({ areas, groups: [{ ...groups[0], area: "files" }], nodes: [nodes[1]] }, /groups\[0\]\.area: "files" is not one of this flow's areas/);
  fails({ nodes: [nodes[0]] }, /nodes\[0\]\.area: "talk" is not one of this flow's areas/);
  fails(
    { areas: [...areas, { id: "files", title: "Artifacts" }, { id: "settings", title: "设置" }] },
    /areas: has 4 areas; only 3 hues stay distinguishable for every pair of arrows, so fold the rest into fewer areas/,
  );
  fails({ areas: [areas[0], areas[0]] }, /areas\[1\]\.id: "talk" names two areas/);
  fails(
    { areas, groups, nodes: [{ ...nodes[1], area: "work" }] },
    /nodes\[0\]\.area: a screen in group "history" is in the group's area; set "area" on the group and leave it off the screen/,
  );
  fails({ nodes, areas, groups, edges: [{ ...edges[1], kind: "up" }] }, /edges\[0\]\.kind: expected "back"; leave "kind" out for an arrow that goes forward/);
});
