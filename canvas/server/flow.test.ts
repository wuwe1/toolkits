import assert from "node:assert/strict";
import { test } from "node:test";
import { arrowhead, CAPTION, GROUP, labelWidth, layoutFlow, lineSide, type Point, roundedPath } from "./flow.ts";
import type { Flow } from "./ir.ts";
import { assemble } from "./layout.ts";
import { view } from "./page.ts";

const image = { kind: "image" as const, src: "a.png", width: 402, height: 874 };
const node = (id: string) => ({ id, title: id, image });
const flow: Flow = {
  kind: "flow",
  nodes: [node("chat"), node("sidebar"), node("terminal"), node("settings")],
  edges: [
    { from: "chat", to: "sidebar", label: "待处理" },
    { from: "chat", to: "sidebar", label: "侧栏按钮" },
    { from: "sidebar", to: "terminal", label: "整理周报" },
    { from: "terminal", to: "chat", label: "返回" },
    { from: "sidebar", to: "settings" },
  ],
};

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Whether an axis-aligned segment passes through the inside of a box (touching its edge is fine). */
const crosses = (p: Point, q: Point, box: Box) => {
  const [x0, x1, y0, y1] = [Math.min(p.x, q.x), Math.max(p.x, q.x), Math.min(p.y, q.y), Math.max(p.y, q.y)];
  return x1 > box.x + 1 && x0 < box.x + box.width - 1 && y1 > box.y + 1 && y0 < box.y + box.height - 1;
};

test("a flow reads left to right in the order its nodes are given, and no screen covers another or its name", async () => {
  const laid = await layoutFlow(flow);
  const at = Object.fromEntries(laid.nodes.map((n) => [n.id, n]));
  assert.ok(at.chat.x < at.sidebar.x && at.sidebar.x < at.terminal.x, "each step leads right");
  const boxes = laid.nodes.map((n) => ({ x: n.x, y: n.y - CAPTION, width: image.width, height: image.height + CAPTION }));
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(!overlaps(a, b));
  for (const b of boxes) assert.ok(b.y >= 0 && b.x >= 0 && b.x + b.width <= laid.width && b.y + b.height <= laid.height, "the caption fits inside the layout");
});

test("every arrow, the back one too, runs between screens and never across one", async () => {
  const laid = await layoutFlow(flow);
  const boxes = laid.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y - CAPTION, width: image.width, height: image.height + CAPTION }));
  assert.equal(laid.edges.length, flow.edges.length, "two arrows between the same screens stay two");
  for (const edge of laid.edges) {
    assert.ok(edge.points.length >= 2);
    for (let i = 1; i < edge.points.length; i++) {
      const [p, q] = [edge.points[i - 1], edge.points[i]];
      assert.ok(p.x === q.x || p.y === q.y, "orthogonal");
      for (const box of boxes) assert.ok(!crosses(p, q, box), `${edge.from} → ${edge.to} crosses ${box.id}`);
    }
  }
  const back = laid.edges.find((e) => e.from === "terminal" && e.to === "chat")!;
  const chat = laid.nodes.find((n) => n.id === "chat")!;
  assert.equal(back.points.at(-1)!.x, chat.x + image.width, "the back arrow comes into its target from the right");
});

test("labels get room of their own, off the screens and off each other", async () => {
  const laid = await layoutFlow(flow);
  const labels = laid.edges.flatMap((e) => (e.label ? [e.label] : []));
  assert.deepEqual(labels.map((l) => l.text), ["待处理", "侧栏按钮", "整理周报", "返回"]);
  assert.equal(laid.edges[4].label, undefined);
  const boxes = laid.nodes.map((n) => ({ x: n.x, y: n.y, width: image.width, height: image.height }));
  for (const [i, a] of labels.entries()) {
    for (const b of [...boxes, ...labels.slice(i + 1)]) assert.ok(!overlaps(a, b), `"${a.text}" overlaps something`);
  }
});

test("a label knows which side its line runs along, so a smaller one can stay by it", async () => {
  const laid = await layoutFlow(flow);
  for (const edge of laid.edges) {
    if (!edge.label) continue;
    const { line, y, height } = edge.label;
    assert.notEqual(line, "middle", `"${edge.label.text}" sits beside its line`);
    const side = line === "top" ? y : y + height;
    const near = edge.points.some((p, i) => i > 0 && p.y === edge.points[i - 1].y && Math.abs(p.y - side) <= 16);
    assert.ok(near, `"${edge.label.text}" is within 16 of its line`);
  }
  assert.equal(lineSide([{ x: 0, y: 0 }, { x: 100, y: 0 }], { x: 40, y: 8, width: 20, height: 10 }), "top");
  assert.equal(lineSide([{ x: 0, y: 30 }, { x: 100, y: 30 }], { x: 40, y: 8, width: 20, height: 10 }), "bottom");
  assert.equal(lineSide([{ x: 0, y: 0 }, { x: 0, y: 50 }], { x: 40, y: 8, width: 20, height: 10 }), "middle", "no run under it");
});

test("a label is measured wider for CJK than for Latin", () => {
  assert.ok(labelWidth("待处理") > labelWidth("abc"));
  assert.equal(labelWidth(""), 48, "just the padding");
});

test("a path rounds its corners and stops short of the arrowhead", () => {
  const points = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }];
  assert.equal(roundedPath(points, 10, 10), "M0 0 L90 0 Q100 0 100 10 L100 40");
  assert.equal(roundedPath([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }], 10), "M0 0 L2 0 Q4 0 4 2 L4 4", "a corner never rounds past half a short segment");
  assert.equal(arrowhead(points, 10, 8), "100,50 96,40 104,40");
});

test("the screens a tab bar shows start the map, in tab order", async () => {
  const laid = await layoutFlow({ ...flow, tabs: [{ label: "终端", to: "terminal" }, { label: "设置", to: "settings" }] });
  const at = Object.fromEntries(laid.nodes.map((n) => [n.id, n]));
  assert.equal(at.terminal.x, 0, "a tab root sits in the first column");
  assert.equal(at.settings.x, 0);
  assert.ok(at.terminal.y < at.settings.y, "in tab order, top to bottom");
});

test("every arrow given is drawn, even one labeled as a tab: which presses the tab bar says is the generator's call", async () => {
  // A back button titled with the screen it returns to looks like a tab press, and is not one.
  const edges = [
    { from: "sidebar", to: "chat", label: "关闭" },
    { from: "terminal", to: "chat", label: "对话" },
  ];
  const laid = await layoutFlow({ ...flow, edges, tabs: [{ label: "对话", to: "chat" }] });
  assert.deepEqual(laid.edges.map((e) => e.label?.text), ["关闭", "对话"]);
});

test("two tab screens joined by an arrow still lay out", async () => {
  // ELK fails when both ends of an edge are held to the first layer.
  const laid = await layoutFlow({ ...flow, tabs: [{ label: "对话", to: "chat" }, { label: "终端", to: "terminal" }], edges: [{ from: "chat", to: "terminal", label: "整理周报" }, { from: "terminal", to: "sidebar" }] });
  const at = Object.fromEntries(laid.nodes.map((n) => [n.id, n]));
  assert.ok(at.chat.x < at.terminal.x && at.terminal.x < at.sidebar.x, "still read from the first tab");
});

test("the tab screens keep tab order down the first column, even where fewer crossings would swap them", async () => {
  const laid = await layoutFlow({
    kind: "flow",
    nodes: ["chat", "sidebar", "history", "terminal", "artifacts", "w1", "w2"].map(node),
    edges: [
      { from: "chat", to: "sidebar", label: "待处理" },
      { from: "chat", to: "history", label: "历史" },
      { from: "terminal", to: "w1", label: "整理周报" },
      { from: "terminal", to: "w2", label: "修复登录测试" },
      { from: "terminal", to: "sidebar", label: "待处理" },
      { from: "artifacts", to: "sidebar", label: "待处理" },
      { from: "w1", to: "terminal", label: "返回" },
      { from: "w2", to: "terminal", label: "返回" },
    ],
    tabs: [{ label: "对话", to: "chat" }, { label: "终端", to: "terminal" }, { label: "Artifacts", to: "artifacts" }],
  });
  const at = Object.fromEntries(laid.nodes.map((n) => [n.id, n]));
  assert.deepEqual([at.chat.x, at.terminal.x, at.artifacts.x], [0, 0, 0]);
  assert.ok(at.chat.y < at.terminal.y && at.terminal.y < at.artifacts.y);
});

test("a group's variants sit side by side in its frame, and arrows to any of them meet the frame once per label", async () => {
  const laid = await layoutFlow({
    kind: "flow",
    groups: [{ id: "history", title: "历史" }],
    nodes: [node("chat"), { ...node("history-1"), group: "history" }, { ...node("history-2"), group: "history" }, node("settings")],
    edges: [
      { from: "chat", to: "history-1", label: "历史" },
      { from: "chat", to: "history-2", label: "历史" },
      { from: "history-1", to: "history-2", label: "新对话" },
      { from: "history-2", to: "settings", label: "设置" },
    ],
    tabs: [{ label: "对话", to: "chat" }],
  });
  assert.deepEqual(laid.edges.map((e) => [e.from, e.to, e.label?.text]), [["chat", "history", "历史"], ["history", "settings", "设置"]]);
  const frame = laid.groups.find((g) => g.id === "history")!;
  const at = Object.fromEntries(laid.nodes.map((n) => [n.id, n]));
  assert.equal(at["history-1"].y, at["history-2"].y, "side by side");
  assert.equal(at["history-2"].x - at["history-1"].x, image.width + GROUP.gap);
  for (const id of ["history-1", "history-2"]) {
    const n = at[id];
    assert.ok(n.x >= frame.x + GROUP.padding && n.x + image.width <= frame.x + frame.width - GROUP.padding, `${id} inside the frame`);
    assert.ok(n.y - CAPTION >= frame.y && n.y + image.height <= frame.y + frame.height, `${id} and its caption inside the frame`);
  }
  assert.ok(at.chat.x + image.width < frame.x && frame.x + frame.width < at.settings.x, "the frame takes its place in the flow like a screen");
});

test("an arrow carries the area of the frame it leads into and whether it goes back, through a merge too", async () => {
  const laid = await layoutFlow({
    kind: "flow",
    areas: [{ id: "talk", title: "对话" }, { id: "work", title: "终端" }],
    groups: [{ id: "history", title: "历史", area: "talk" }],
    nodes: [node("chat"), { ...node("history-1"), group: "history" }, { ...node("history-2"), group: "history" }, { ...node("terminal"), area: "work" }, node("settings")],
    edges: [
      { from: "chat", to: "history-1", label: "历史" },
      { from: "chat", to: "history-2", label: "历史" },
      { from: "history-1", to: "terminal", label: "整理周报" },
      { from: "terminal", to: "history-1", label: "返回", kind: "back" },
      { from: "terminal", to: "history-2", label: "返回", kind: "back" },
      { from: "settings", to: "chat", label: "关闭", kind: "back" },
      { from: "terminal", to: "settings", label: "设置" },
      { from: "history-1", to: "chat", label: "对话", kind: "back" },
      { from: "history-2", to: "chat", label: "对话" },
    ],
  });
  assert.deepEqual(
    laid.edges.map((e) => [e.from, e.to, e.area, e.kind]),
    [
      ["chat", "history", "talk", undefined],
      ["history", "terminal", "work", undefined],
      ["terminal", "history", "talk", "back"],
      ["settings", "chat", undefined, "back"],
      ["terminal", "settings", undefined, undefined],
      ["history", "chat", undefined, undefined],
    ],
    "a merged arrow goes back only if each arrow in it does",
  );
  assert.ok(laid.edges.every((e) => !("area" in e && e.area === undefined) && !("kind" in e && e.kind === undefined)), "an arrow with neither leaves the fields out");
});

test("the view hands the viewer each arrow's area and kind, and the areas in color order for the legend", async () => {
  const map: Flow = {
    kind: "flow",
    areas: [{ id: "work", title: "终端" }],
    nodes: [node("chat"), { ...node("terminal"), area: "work" }],
    edges: [{ from: "chat", to: "terminal", label: "整理周报" }, { from: "terminal", to: "chat", label: "返回", kind: "back" }],
  };
  const { canvas } = assemble({ title: "T", adapters: { app: { run: "true" } }, pages: [{ title: "P", rows: [["app:map"]] }] }, new Map([["app", { ir: 1, fragments: [{ id: "map", title: "Map", block: map }] }]]));
  const shown = view(canvas, { stamp: "", live: false, updating: [], problems: [], picture: (src) => src, diagrams: new Map(), flows: new Map([["app:map", await layoutFlow(map)]]) });
  const content = shown.pages[0].rows[0][0].content;
  assert.ok(content.kind === "flow");
  assert.deepEqual(content.areas, map.areas);
  assert.deepEqual(content.edges.map((e) => [e.area, e.kind]), [["work", undefined], [undefined, "back"]]);
});

test("frames joined by nothing read left to right in rows, in the order given, none covering another or its caption", async () => {
  const small = { ...image, height: 120 };
  const laid = await layoutFlow({
    kind: "flow",
    groups: [{ id: "row", title: "WindowRow" }],
    nodes: [
      ...["a", "b", "c"].map((id) => ({ id: `row-${id}`, title: id, image: small, group: "row" })),
      ...["d", "e", "f", "g", "h"].map(node),
    ],
    edges: [],
  });
  assert.deepEqual(laid.edges, []);
  const frames = [
    ...laid.groups.map((g) => ({ id: g.id, x: g.x, y: g.y - CAPTION, width: g.width, height: g.height + CAPTION })),
    ...laid.nodes.filter((n) => !n.id.startsWith("row-")).map((n) => ({ id: n.id, x: n.x, y: n.y - CAPTION, width: image.width, height: image.height + CAPTION })),
  ];
  for (const [i, a] of frames.entries()) for (const b of frames.slice(i + 1)) assert.ok(!overlaps(a, b), `${a.id} covers ${b.id}`);
  for (const f of frames) assert.ok(f.x >= 0 && f.y >= 0 && f.x + f.width <= laid.width && f.y + f.height <= laid.height, `${f.id} inside`);
  const order = [...frames].sort((a, b) => a.y - b.y || a.x - b.x).map((f) => f.id);
  assert.deepEqual(order, ["row", "d", "e", "f", "g", "h"], "reading order is the order given");
  assert.ok(new Set(frames.map((f) => f.y)).size > 1, "it wraps instead of running on in one row");
  assert.ok(laid.width < laid.height * 3, "roughly as wide as it is tall, not one long strip");
});

test("a group of many variants wraps into rows instead of one long strip", async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ ...node(`v${i}`), group: "all" }));
  const laid = await layoutFlow({ kind: "flow", groups: [{ id: "all", title: "全部" }], nodes: many, edges: [] });
  const [frame] = laid.groups;
  assert.ok(frame.width / frame.height < GROUP.aspect * 1.5, `${frame.width} × ${frame.height}`);
  const boxes = laid.nodes.map((n) => ({ x: n.x, y: n.y - CAPTION, width: image.width, height: image.height + CAPTION }));
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(!overlaps(a, b));
  for (const b of boxes) assert.ok(b.x >= frame.x && b.y >= frame.y && b.x + b.width <= frame.x + frame.width && b.y + b.height <= frame.y + frame.height);
  assert.deepEqual(laid.nodes.map((n) => n.id), [...laid.nodes].sort((a, b) => a.y - b.y || a.x - b.x).map((n) => n.id), "they read in the order given");
});

test("the pages one screen leads to that lead nowhere else share a frame, and one arrow leads to it", async () => {
  const leaves = ["about", "voice", "model", "usage"];
  const list: Flow = {
    kind: "flow",
    nodes: [node("chat"), node("settings"), ...leaves.map((id) => ({ ...node(id), area: "app" })), node("other")],
    areas: [{ id: "app", title: "设置" }],
    edges: [
      { from: "chat", to: "settings" },
      ...leaves.flatMap((id) => [{ from: "settings", to: id, label: id }, { from: id, to: "settings", kind: "back" as const }]),
      { from: "settings", to: "other" },
      { from: "other", to: "chat" },
    ],
  };
  const laid = await layoutFlow(list);
  assert.deepEqual(laid.groups.map((g) => g.title), ["settings"], "named for the screen that leads there");
  assert.deepEqual(laid.nodes.filter((n) => n.frame === laid.groups[0].id).map((n) => n.id), leaves, "a screen that leads elsewhere stays out");
  const between = laid.edges.filter((e) => e.from === "settings" && e.to === laid.groups[0].id);
  assert.equal(between.length, 1);
  assert.equal(between[0].area, "app");
  const three = await layoutFlow({ ...list, nodes: list.nodes.filter((n) => n.id !== "usage"), edges: list.edges.filter((e) => e.to !== "usage" && e.from !== "usage") });
  assert.equal(three.groups.length, 0, "a few pages stay on their own");
});

test("a component that fits under the one before it goes there, not beside the row's tallest", async () => {
  const sized = (id: string, height: number) => ({ ...node(id), image: { ...image, height } });
  const laid = await layoutFlow({ kind: "flow", nodes: [sized("page", 874), sized("bubble", 120), sized("chip", 60), sized("sheet", 874)], edges: [] });
  const [, bubble, chip, sheet] = laid.nodes;
  assert.equal(chip.x, bubble.x);
  assert.ok(chip.y >= bubble.y + 120 + CAPTION);
  assert.ok(sheet.x > chip.x || sheet.y > chip.y, "what comes next does not go back under");
});
