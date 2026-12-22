import assert from "node:assert/strict";
import test from "node:test";
import { COMMANDS, commandOf, shortcut } from "./commands.ts";

const press = (key: string, more: Partial<Parameters<typeof commandOf>[0]> = {}) => ({ key, code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...more });

test("the keys a hand from a design tool tries first", () => {
  assert.equal(commandOf(press("!", { code: "Digit1", shiftKey: true }), false), "fit");
  assert.equal(commandOf(press("@", { code: "Digit2", shiftKey: true }), false), "focus");
  assert.equal(commandOf(press("+", { shiftKey: true }), false), "in");
  assert.equal(commandOf(press("=", { metaKey: true }), false), "in");
  assert.equal(commandOf(press("0", { metaKey: true }), false), "actual");
  assert.equal(commandOf(press("n"), false), "next");
  assert.equal(commandOf(press("N", { shiftKey: true }), false), "previous");
  assert.equal(commandOf(press("?", { shiftKey: true }), false), "help");
  assert.equal(commandOf(press("k", { ctrlKey: true }), false), "search");
});

test("typing in a field is typing, but ⌘ still commands", () => {
  assert.equal(commandOf(press("n"), true), null);
  assert.equal(commandOf(press("?", { shiftKey: true }), true), null);
  assert.equal(commandOf(press("k", { metaKey: true }), true), "search");
});

test("what the browser does with ⌘ stays the browser's", () => {
  for (const key of ["r", "t", "w", "c", "n", "1"]) assert.equal(commandOf(press(key, { metaKey: true }), false), null, key);
});

test("no two commands share a key", () => {
  const seen = new Map<string, string>();
  for (const [id, { on }] of Object.entries(COMMANDS)) {
    for (const k of on as readonly { code?: string; key?: readonly string[]; mod?: boolean; shift?: boolean }[]) {
      for (const key of k.code ? [k.code] : k.key!) {
        for (const shift of k.shift === undefined ? [true, false] : [k.shift]) {
          const press = `${k.mod ? "mod+" : ""}${shift ? "shift+" : ""}${key}`;
          assert.ok(!seen.has(press), `${press} is both ${seen.get(press)} and ${id}`);
          seen.set(press, id);
        }
      }
    }
  }
});

test("a shortcut reads as its platform writes it", () => {
  assert.equal(shortcut("search", true), "⌘K");
  assert.equal(shortcut("search", false), "Ctrl+K");
  assert.equal(shortcut("fit", false), "Shift+1");
});
