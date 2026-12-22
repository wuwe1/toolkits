import assert from "node:assert/strict";
import test from "node:test";
import { Scene } from "./scene.ts";

const scene = new Scene();
scene.set([
  { anchor: "flow", box: { x: 0, y: 0, width: 1000, height: 1000 } },
  { anchor: "group", box: { x: 100, y: 100, width: 500, height: 300 } },
  { anchor: "a", box: { x: 120, y: 120, width: 100, height: 200 } },
  { anchor: "b", box: { x: 300, y: 120, width: 100, height: 200 } },
  { anchor: "alone", box: { x: 700, y: 100, width: 100, height: 200 } },
]);

test("pointing finds the innermost frame", () => {
  assert.equal(scene.at(130, 130), "a");
  assert.equal(scene.at(250, 130), "group");
  assert.equal(scene.at(900, 900), "flow");
  assert.equal(scene.at(-5, 0), null);
});

test("next and previous go through the frames that hold no other, and round", () => {
  assert.equal(scene.next(null, 1), "a");
  assert.equal(scene.next("a", 1), "b");
  assert.equal(scene.next("b", 1), "alone");
  assert.equal(scene.next("alone", 1), "a");
  assert.equal(scene.next("a", -1), "alone");
});

test("from a frame that holds others, next is its first", () => {
  assert.equal(scene.next("group", 1), "a");
  assert.equal(scene.next("group", -1), "b");
});

test("a frame's holder is the smallest around it", () => {
  assert.equal(scene.holder("a"), "group");
  assert.equal(scene.holder("group"), "flow");
  assert.equal(scene.holder("flow"), null);
});
