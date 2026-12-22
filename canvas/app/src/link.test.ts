import assert from "node:assert/strict";
import test from "node:test";
import { hashOf, placeOfHash } from "./link.ts";

const pages = [{ title: "组件" }, { title: "导航/全部" }, { title: "未排版（32）" }];

test("a link comes back to its page and frame, whatever characters they have", () => {
  for (const place of [
    { page: 0, anchor: null },
    { page: 1, anchor: "map:flow/app#ChatPage — 长对话" },
    { page: 2, anchor: "a%b" },
  ]) {
    assert.deepEqual(placeOfHash(pages, hashOf(pages, place)), place);
  }
});

test("a link from before, with the page's number, still opens it", () => {
  assert.deepEqual(placeOfHash(pages, "#1"), { page: 1, anchor: null });
  assert.deepEqual(placeOfHash(pages, "#9"), { page: 2, anchor: null });
});

test("a link to a page that is gone, or a broken one, opens the first", () => {
  for (const hash of ["", "#", "#没有这页/x", "#%E7%BB", "#-1", "#1.5"]) assert.deepEqual(placeOfHash(pages, hash), { page: 0, anchor: null });
});
