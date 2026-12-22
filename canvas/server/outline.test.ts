import assert from "node:assert/strict";
import { test } from "node:test";
import { type OutlineFrame, outline, pathTo } from "../app/src/outline.ts";
import type { View, ViewBoard } from "./view.ts";

const picture = { light: "a.png", width: 402, height: 874 };
const step = { actor: "", caption: "", detail: [] };
const node = (id: string, frame: string) => ({ id, title: id, picture, x: 0, y: 0, frame });

const boards: ViewBoard[] = [
  { id: "deps", title: "组件：哪个目录用到哪个目录声明的类型", source: "", adapter: "", content: { kind: "html", block: "diagram", html: "" } },
  {
    id: "story",
    title: "连接主机",
    source: "",
    adapter: "",
    content: { kind: "storyboard", given: [], frames: [{ ...step, title: "输入地址", picture }, { ...step, title: "确认指纹", picture }] },
  },
  {
    id: "flow",
    title: "导航",
    source: "",
    adapter: "",
    content: {
      kind: "flow",
      width: 0,
      height: 0,
      // Two variants of the terminal page share one group: one row under the flow, with theirs under it.
      nodes: [node("chat", "chat"), node("terminal-empty", "terminal"), node("terminal-offline", "terminal")],
      groups: [{ id: "terminal", title: "终端", x: 0, y: 0, width: 0, height: 0 }],
      edges: [],
      links: [],
      tabs: [],
      areas: [],
    },
  },
];

const view: View = {
  title: "样例",
  stamp: "",
  live: false,
  updating: [],
  problems: [],
  pages: [
    { title: "组件", rows: [[boards[0]], [boards[1], boards[2]]] },
    { title: "未排版（32）", rows: [] },
  ],
  details: {},
};

/** The number the layers panel shows on a row: its direct children, none when it has none. */
const counts = (f: OutlineFrame): unknown => [f.title, f.children.length, f.children.map(counts)];

test("every row counts its direct children, at every level", () => {
  const [page, empty] = outline(view);
  assert.equal(page.frames.length, 3, "a page counts its frames across rows, not the screens inside them");
  assert.deepEqual(page.frames.map(counts), [
    ["组件：哪个目录用到哪个目录声明的类型", 0, []],
    ["连接主机", 2, [["输入地址", 0, []], ["确认指纹", 0, []]]],
    ["导航", 2, [["chat", 0, []], ["终端", 2, [["terminal-empty", 0, []], ["terminal-offline", 0, []]]]]],
  ]);
  assert.equal(empty.frames.length, 0, "a number in a page's title is the title's, not a count");
});

test("the path to a screen names every row to open above it", () => {
  const { frames } = outline(view)[0];
  assert.deepEqual(pathTo(frames, "flow#terminal-offline").map((f) => f.title), ["导航", "终端"]);
  assert.deepEqual(pathTo(frames, "flow"), []);
  assert.deepEqual(pathTo(frames, "gone"), []);
});
