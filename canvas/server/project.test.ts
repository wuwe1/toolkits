import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { Project } from "./project.ts";

/** A project whose adapter `a` prints `a.json`, and a cache beside it. */
function project(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "project-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const manifest = join(dir, "canvas.json");
  const cache = join(dir, "cache");
  writeFileSync(manifest, JSON.stringify({ title: "T", adapters: { a: { run: "cat a.json" } }, pages: [{ title: "P", rows: [["a:list"]] }] }));
  const prints = (text: string) =>
    writeFileSync(join(dir, "a.json"), JSON.stringify({ ir: 1, fragments: [{ id: "list", title: "list", block: { kind: "list", items: [text] } }] }));
  return { dir, cache, prints, open: () => new Project(manifest, cache) };
}

const shown = async (p: Project, updating: string[] = []) => {
  const { view } = await p.view(true, { updating });
  const { content } = view.pages[0].rows[0][0];
  return { content: content.kind === "html" ? content.html : content.kind, stamp: view.stamp, problems: view.problems.map((p) => p.summary) };
};

test("a project opened again shows what it last did, and when that was made, before anything runs", async (t) => {
  const { open, prints } = project(t);
  const first = open();
  assert.deepEqual(await shown(first, ["a"]), { content: "waiting", stamp: "", problems: [] });
  prints("one");
  await first.run();
  const made = await shown(first);
  assert.match(made.content, /one/);

  prints("two");
  const second = open();
  assert.deepEqual(await shown(second, ["a"]), made);
  await second.run();
  assert.match((await shown(second)).content, /two/);
});

test("a failed run leaves the last good output, for the next process too", async (t) => {
  const { dir, open, prints } = project(t);
  const p = open();
  prints("good");
  await p.run();
  writeFileSync(join(dir, "a.json"), "{}");
  await p.run();
  const { content, problems } = await shown(p);
  assert.match(content, /good/);
  assert.deepEqual(problems, ["适配器 `a` 的输出不是画布能读的 IR；按详情改适配器；画布上是它上次成功的输出"]);
  assert.match((await shown(open())).content, /good/);
});

test("kept output this version cannot read is passed over", async (t) => {
  const { cache, open, prints } = project(t);
  const p = open();
  prints("one");
  await p.run();
  const [name] = readdirSync(cache);
  const kept = join(cache, name);
  writeFileSync(kept, readFileSync(kept, "utf8").replace('"ir":1', '"ir":0'));
  assert.deepEqual(await shown(open(), ["a"]), { content: "waiting", stamp: "", problems: [] });
  writeFileSync(kept, "{");
  assert.deepEqual(await shown(open(), ["a"]), { content: "waiting", stamp: "", problems: [] });
});
