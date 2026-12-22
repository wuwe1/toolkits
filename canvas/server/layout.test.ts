import assert from "node:assert/strict";
import { test } from "node:test";
import type { Output } from "./ir.ts";
import { assemble, isBoard, type Manifest, pictures, resolveDocLink } from "./layout.ts";

const swift: Output = {
  ir: 1,
  fragments: [
    {
      id: "Event",
      title: "Event",
      block: {
        kind: "declaration",
        signature: [{ text: "enum Event" }],
        members: [{ signature: [{ text: "case user(" }, { text: "UserAction", ref: "UserAction" }, { text: ")" }] }],
        nested: [{ kind: "declaration", id: "Event.Kind", signature: [{ text: "enum Kind" }], members: [], nested: [] }],
      },
    },
    { id: "UserAction", title: "UserAction", block: { kind: "declaration", signature: [{ text: "enum UserAction" }], members: [], nested: [] } },
  ],
};
const tools: Output = {
  ir: 1,
  fragments: [{ id: "tools", title: "tools", block: { kind: "table", columns: ["name"], rows: [[[{ text: "Event", ref: "swift:Event" }]]] } }],
};

const manifest = (rows: Manifest["pages"][number]["rows"]): Manifest => ({
  title: "T",
  adapters: { swift: { run: "true" }, app: { run: "true" } },
  pages: [{ title: "P", rows }],
});

const run = (m: Manifest) => assemble(m, new Map([["swift", swift], ["app", tools]]));

test("fragments are placed by adapter-qualified id, and references are qualified the same way", () => {
  const { canvas, problems } = run(manifest([["swift:Event", "app:tools"]]));
  assert.deepEqual(problems, []);
  const [event] = canvas.pages[0].rows[0];
  assert.ok(isBoard(event));
  assert.equal(event.fragment.block.kind === "declaration" && event.fragment.block.members[0].signature[1].ref, "swift:UserAction");
});

test("a reference can jump only to what is placed, nested declarations included", () => {
  const { canvas } = run(manifest([["app:tools", "swift:Event"]]));
  assert.ok(canvas.anchors.has("swift:Event.Kind"));
  assert.ok(!canvas.anchors.has("swift:UserAction"));
});

test("what nothing placed leads to is listed on its own page", () => {
  const { canvas } = run(manifest([["swift:Event"]]));
  const leftOver = canvas.pages.at(-1)!;
  assert.equal(leftOver.title, "未排版（1）", "Event refers to UserAction, so only tools is left over");
  const [board] = leftOver.rows[0];
  assert.ok(isBoard(board));
  const list = board.fragment.block;
  assert.deepEqual(list.kind === "list" && list.items, [[{ text: "app:tools" }]]);
});

test("a cell naming nothing is a hole in its place, with what it may have meant", () => {
  const { canvas, problems } = assemble(manifest([["swift:Evnt", "swift:userAction", "app:tools", "nope", "swift:Event", "swift:Event"]]), new Map([["swift", swift], ["app", tools]]));
  const at = (cell: string) => ({ page: "P", row: 1, cell });
  assert.deepEqual(problems, [
    { summary: "适配器 `swift` 没有产出片段 `Evnt`；改格子或片段的名字", at: at("swift:Evnt") },
    { summary: "适配器 `swift` 没有产出片段 `userAction`；改格子或片段的名字", detail: "相近的名字：swift:UserAction", at: at("swift:userAction") },
    { summary: "格子 `nope` 缺适配器名；改成 `swift:`、`app:` 开头", at: at("nope") },
    { summary: "片段 `swift:Event` 放了两次；删掉一个格子", at: at("swift:Event") },
  ]);
  const row = canvas.pages[0].rows[0];
  assert.deepEqual(row.map((cell) => (isBoard(cell) ? cell.id : `hole ${cell.id}`)), ["hole swift:Evnt", "hole swift:userAction", "app:tools", "hole nope", "swift:Event", "swift:Event"]);
  for (const problem of problems) assert.ok(problem.summary.length <= 60, `one line: ${problem.summary}`);
});

test("a cell of an adapter with no output points to the adapter's own problem", () => {
  const { problems } = assemble(manifest([["swift:Event"]]), new Map());
  assert.deepEqual(problems, [{ summary: "适配器 `swift` 还没有成功运行过，缺片段 `Event`；先修好适配器", at: { page: "P", row: 1, cell: "swift:Event" } }]);
});

test("a reference to a fragment no adapter produced is drift", () => {
  const broken: Output = { ir: 1, fragments: [{ id: "x", title: "x", block: { kind: "list", items: [[{ text: "Gone", ref: "swift:Gone" }]] } }] };
  const { problems } = assemble(manifest([]), new Map([["swift", swift], ["app", broken]]));
  assert.deepEqual(problems, [{ summary: "引用的 `swift:Gone` 没有适配器产出；改引用或补上片段", at: { fragment: "app:x" } }]);
});

test("lists the pictures placed fragments show, dark variants and flow screens too", () => {
  const app: Output = {
    ir: 1,
    fragments: [
      { id: "chat", title: "对话", block: { kind: "image", src: "shots/chat.png", dark: "shots/chat-dark.png", width: 402, height: 874 } },
      { id: "unplaced", title: "没放", block: { kind: "image", src: "shots/unplaced.png", width: 402, height: 874 } },
      {
        id: "map",
        title: "导航",
        block: { kind: "flow", nodes: [{ id: "sidebar", title: "侧栏", image: { kind: "image", src: "shots/sidebar.png", dark: "shots/sidebar-dark.png", width: 402, height: 874 } }], edges: [] },
      },
    ],
  };
  const { canvas, problems } = assemble({ title: "T", adapters: { screens: { run: "x" } }, pages: [{ title: "P", rows: [["screens:chat", "screens:map"]] }] }, new Map([["screens", app]]));
  assert.deepEqual(problems, []);
  assert.deepEqual(pictures(canvas), ["shots/chat.png", "shots/chat-dark.png", "shots/sidebar.png", "shots/sidebar-dark.png"]);
});

test("doc links resolve as DocC reads them, and a dangling one is drift", () => {
  const ids = new Set(["swift:Host", "swift:Host.Connection", "swift:Event"]);
  assert.equal(resolveDocLink("swift", "Connection/untrusted(fingerprint:)", ids, "swift:Host"), "swift:Host.Connection");
  assert.equal(resolveDocLink("swift", "call(_:)", ids, "swift:Event"), "swift:Event");
  assert.equal(resolveDocLink("swift", "Host/Connection", ids, "swift:Event"), "swift:Host.Connection");
  assert.equal(resolveDocLink("swift", "Window", ids, "swift:Event"), undefined);

  const swift: Output = { ir: 1, fragments: [{ id: "Event", title: "Event", block: { kind: "declaration", signature: [], doc: "Sent by ``Window``.", members: [], nested: [] } }] };
  const { problems } = assemble({ title: "T", adapters: { swift: { run: "x" } }, pages: [{ title: "P", rows: [["swift:Event"]] }] }, new Map([["swift", swift]]));
  assert.deepEqual(problems, [{ summary: "文档链接 `Window` 找不到对应的声明；改链接或补上声明", at: { fragment: "swift:Event" } }]);
});

test("a fragment reached only through references from a placed one is not left over", () => {
  const { canvas } = run(manifest([["app:tools"]]));
  assert.deepEqual(
    canvas.pages.map((p) => p.title),
    ["P"],
    "tools refers to Event, and Event to UserAction: both open in the detail panel",
  );
});

test("a diagram's box takes its kind from the declaration its ref names; a box without a ref has no kind", () => {
  const app: Output = {
    ir: 1,
    fragments: [
      { id: "state", title: "状态", block: { kind: "diagram", nodes: [{ id: "Idle", title: "Idle" }, { id: "Event", title: "Event", ref: "swift:Event" }], edges: [] } },
    ],
  };
  const { canvas } = assemble({ title: "T", adapters: { swift: { run: "x" }, app: { run: "x" } }, pages: [{ title: "P", rows: [["app:state", "swift:Event"]] }] }, new Map([["swift", swift], ["app", app]]));
  const [board] = canvas.pages[0].rows[0];
  assert.ok(isBoard(board) && board.fragment.block.kind === "diagram");
  assert.deepEqual(board.fragment.block.nodes.map((n) => n.kind), [undefined, "enum"]);
});

test("a cell whose adapter has yet to run waits; what only that adapter could tell is no problem yet", () => {
  const m = manifest([["swift:Event", "app:tools"]]);
  const { canvas, problems } = assemble(m, new Map([["app", tools]]), new Set(["swift"]));
  assert.deepEqual(canvas.pages[0].rows[0][0], { id: "swift:Event", adapter: "swift", waiting: true });
  assert.deepEqual(problems, [], "tools refers to swift:Event, which is on its way");

  const again = assemble(m, new Map([["swift", swift], ["app", tools]]), new Set(["swift"]));
  assert.ok(isBoard(again.canvas.pages[0].rows[0][0]), "one that ran before shows what it gave");
});

test("an area past the third has no color, and says so, and the flow is still there", () => {
  const image = { kind: "image", src: "a.png", width: 402, height: 874 } as const;
  const areas = ["对话", "终端", "Artifacts", "设置"].map((title, i) => ({ id: `${i}`, title }));
  const nodes = areas.map(({ id, title }) => ({ id, title, image, area: id }));
  const map: Output = { ir: 1, fragments: [{ id: "tools", title: "导航", block: { kind: "flow", nodes, edges: [], areas } }] };
  const { canvas, problems } = assemble(manifest([["app:tools"]]), new Map([["swift", swift], ["app", map]]));
  assert.ok(isBoard(canvas.pages[0].rows[0][0]));
  assert.deepEqual(problems.map((p) => [p.summary, p.at]), [["「设置」没有颜色；把区域合并到 3 个以内", { fragment: "app:tools" }]]);
});
