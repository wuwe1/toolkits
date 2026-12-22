import assert from "node:assert/strict";
import test from "node:test";
import type { ViewPage } from "../../server/view.ts";
import { factsOf } from "./inspect.ts";

const picture = { light: "a.png", width: 402, height: 874 };
const node = (id: string, frame = id, source?: string) => ({ id, title: `「${id}」`, picture, x: 0, y: 0, frame, ...(source ? { source } : {}) });
const page: ViewPage = {
  title: "导航",
  rows: [
    [
      {
        id: "map",
        title: "全部页面",
        source: "Map.swift:1",
        adapter: "map",
        content: {
          kind: "flow",
          width: 0,
          height: 0,
          nodes: [node("chat", "chat", "Chat.swift:9"), node("empty", "terminal"), node("offline", "terminal")],
          groups: [{ id: "terminal", title: "终端", x: 0, y: 0, width: 0, height: 0 }],
          edges: [],
          links: [
            { from: "chat", to: "terminal", label: "打开窗口" },
            { from: "offline", to: "chat", kind: "back" },
          ],
          tabs: [],
          areas: [],
        },
      },
    ],
  ],
};

test("a screen says where its own code is and where it leads", () => {
  const facts = factsOf(page, "map#chat")!;
  assert.equal(facts.source, "Chat.swift:9");
  assert.deepEqual(facts.within, ["全部页面"]);
  assert.deepEqual(facts.out, [{ anchor: "map#terminal", title: "终端", label: "打开窗口", back: false }]);
  assert.deepEqual(facts.into, [{ anchor: "map#offline", title: "「offline」", back: true }]);
});

test("a screen with no source of its own does not claim the board's", () => {
  assert.equal(factsOf(page, "map#empty")!.source, "");
  assert.deepEqual(factsOf(page, "map#empty")!.within, ["全部页面", "终端"]);
});

test("a group gathers the ways of the screens in it", () => {
  const facts = factsOf(page, "map#terminal")!;
  assert.deepEqual(facts.into.map((w) => w.anchor), ["map#chat"]);
  assert.deepEqual(facts.out.map((w) => w.anchor), ["map#chat"]);
});

test("a frame that is gone has nothing to say", () => {
  assert.equal(factsOf(page, "map#gone"), null);
});
