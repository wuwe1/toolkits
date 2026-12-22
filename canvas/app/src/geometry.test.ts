import assert from "node:assert/strict";
import test from "node:test";
import { between, framing, onScreen, opening, type View, zoomed } from "./geometry.ts";

const area = { left: 248, top: 0, right: 1200, bottom: 744 };
const near = (a: number, b: number, off = 0.01) => assert.ok(Math.abs(a - b) < off, `${a} is not ${b}`);

test("a framed box is in the middle of what no panel covers, inside its margin", () => {
  const box = { x: 5000, y: 9000, width: 402, height: 874 };
  const on = onScreen(box, framing(box, area, 64, 1));
  near(on.x + on.width / 2, (area.left + area.right) / 2);
  near(on.y + on.height / 2, (area.top + area.bottom) / 2);
  assert.ok(on.y >= 60 && on.height <= area.bottom - 120);
});

test("a long table opens at a size it can be read at, from its top; a page that shows whole does so", () => {
  const table = { x: 0, y: 0, width: 1100, height: 9000 };
  const on = onScreen(table, opening(table, area, 40, 1));
  near(on.y, 40);
  assert.ok(on.width > 800 && on.x >= area.left && on.x + on.width <= area.right);
  const page = { x: 0, y: 0, width: 16000, height: 10000 };
  assert.deepEqual(opening(page, area, 40, 1), framing(page, area, 40, 1));
});

test("a small box is not blown up past the largest zoom asked for", () => {
  assert.equal(framing({ x: 0, y: 0, width: 10, height: 10 }, area, 64, 1).k, 1);
});

test("zooming holds the point under the pointer still", () => {
  const view: View = { x: 30, y: -80, k: 0.4 };
  const next = zoomed(view, 500, 300, 2.5);
  near((500 - view.x) / view.k, (500 - next.x) / next.k);
  near((300 - view.y) / view.k, (300 - next.y) / next.k);
});

test("the way between two views starts and ends at them, and keeps one point still all along", () => {
  const a: View = { x: 0, y: 0, k: 0.1 };
  const b = zoomed(a, 640, 360, 10);
  for (const [t, want] of [[0, a], [1, b]] as const) for (const key of ["x", "y", "k"] as const) near(between(a, b, t)[key], want[key]);
  for (const t of [0.2, 0.5, 0.8]) {
    const v = between(a, b, t);
    near((640 - v.x) / v.k, 6400, 0.1);
    near((360 - v.y) / v.k, 3600, 0.1);
  }
});

test("a move at one zoom goes straight", () => {
  assert.deepEqual(between({ x: 0, y: 0, k: 1 }, { x: 100, y: 50, k: 1 }, 0.5), { x: 50, y: 25, k: 1 });
});
