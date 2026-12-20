import assert from "node:assert/strict";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { watchFile } from "./watch.ts";

const settle = () => new Promise((done) => setTimeout(done, 300));

test("a file saved by renaming a new one over it is still heard after", async () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-"));
  const file = join(dir, "canvas.json");
  writeFileSync(file, "1");
  let changes = 0;
  const watcher = watchFile(file, () => changes++);
  try {
    await settle();
    writeFileSync(`${file}.tmp`, "2");
    renameSync(`${file}.tmp`, file);
    await settle();
    const renamed = changes;
    assert.ok(renamed > 0, "the rename is heard");

    writeFileSync(file, "3");
    await settle();
    assert.ok(changes > renamed, "a write after the rename is heard");

    const before = changes;
    writeFileSync(join(dir, "other.json"), "x");
    await settle();
    assert.equal(changes, before, "another file in the directory is not");
  } finally {
    watcher.close();
    rmSync(dir, { recursive: true });
  }
});
