import assert from "node:assert/strict";
import test from "node:test";
import { placeLabels } from "./labels.ts";

const at = (x: number, y: number, width = 402) => ({ x, y, width, height: 874 });

test("a name is no wider than its frame shows, and goes when that is too narrow to read", () => {
  const label = { box: at(0, 100), text: 300, rank: 1 };
  assert.equal(placeLabels([label], 1)[0]?.width, 300);
  assert.equal(placeLabels([label], 0.25)[0]?.width, 402 * 0.25);
  assert.equal(placeLabels([label], 0.05)[0], null);
});

test("a short name shows as long as it fits whole, but the variants in a group all wait for room", () => {
  assert.ok(placeLabels([{ box: at(0, 100), text: 24, rank: 1 }], 0.07)[0]);
  assert.equal(placeLabels([{ box: at(0, 100), text: 24, rank: 2 }], 0.07)[0], null);
});

test("where two names would cover each other, the one that matters more stays", () => {
  const [group, board] = placeLabels([{ box: at(0, 110), text: 100, rank: 1 }, { box: at(0, 100), text: 100, rank: 0 }], 0.5);
  assert.equal(group, null);
  assert.ok(board);
});

test("a board's name runs on past a narrow board, up to the next one's", () => {
  const board = { box: at(0, 100, 1000), text: 120, rank: 0 };
  assert.equal(placeLabels([board], 0.05)[0]?.width, 120);
  const [first, second] = placeLabels([board, { box: at(1400, 100, 1000), text: 120, rank: 0 }], 0.05);
  assert.equal(first?.width, 70 - 6);
  assert.equal(second?.width, 120);
});
