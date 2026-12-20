import assert from "node:assert/strict";
import test from "node:test";
import { onScreen, showsFull } from "./lod.ts";

// A phone screenshot: 268 points wide, 804 pixels, its thumbnail 101.
const width = 268;
const thumbnail = 101;

test("a picture fitted on a phone shows its thumbnail", () => {
  assert.equal(showsFull(onScreen(width, 0.04, 3), thumbnail, false), false);
});

test("a picture zoomed in past its thumbnail's pixels shows the full image", () => {
  assert.equal(showsFull(onScreen(width, 0.13, 3), thumbnail, false), true);
  assert.equal(showsFull(onScreen(width, 1, 2), thumbnail, false), true);
});

test("a full image stays until the picture is a little smaller than its thumbnail", () => {
  const near = onScreen(width, 0.12, 3);
  assert.equal(showsFull(near, thumbnail, false), false);
  assert.equal(showsFull(near, thumbnail, true), true);
  assert.equal(showsFull(onScreen(width, 0.08, 3), thumbnail, true), false);
});
