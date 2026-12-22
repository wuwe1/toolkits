import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { layout } from "./diagram.ts";
import { type FlowLayout, layoutFlow } from "./flow.ts";
import { type Output, parse } from "./ir.ts";
import { assemble, boardPictures, isBoard, type Manifest, readManifest } from "./layout.ts";
import { type PictureURL, type ThumbnailURL, view } from "./page.ts";
import type { Thumbnails } from "./thumbnail.ts";
import type { Problem, View } from "./view.ts";

/** How an adapter failed: a line to show, and what it printed. */
class AdapterFailure extends Error {
  readonly detail: string;
  constructor(summary: string, detail: string) {
    super(summary);
    this.detail = detail;
  }
}

function runAdapter(name: string, command: string, cwd: string): Promise<Output> {
  return new Promise((done, failed) => {
    const child = spawn("sh", ["-c", command], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => {
      if (code !== 0) return failed(new AdapterFailure(`适配器 \`${name}\` 运行失败（退出码 ${code}）`, stderr.trim().split("\n").slice(-40).join("\n")));
      try {
        done(parse(stdout));
      } catch (error) {
        failed(new AdapterFailure(`适配器 \`${name}\` 的输出不是画布能读的 IR；按详情改适配器`, (error as Error).message));
      }
    });
  });
}

async function stamp(cwd: string): Promise<string> {
  const git = (...args: string[]) => promisify(execFile)("git", args, { cwd }).then((r) => r.stdout.trim(), () => "");
  const [commit, dirty] = await Promise.all([git("rev-parse", "--short", "HEAD"), git("status", "--porcelain")]);
  const time = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return [commit && `${commit}${dirty ? " + 未提交的改动" : ""}`, time].filter(Boolean).join(" · ");
}

/** Holds each adapter's last output, so a change reruns only the adapters that watch it. */
export class Project {
  readonly path: string;
  readonly root: string;
  manifest: Manifest;
  private outputs = new Map<string, Output>();
  private failures = new Map<string, AdapterFailure>();
  /** Of the last output: a view made without running anything is as old as what it shows. */
  private stamp = "";
  private readonly kept: string | undefined;

  /**
   * With `cache`, a directory, every good output is kept there and read back by the next process:
   * adapters that draw screens take minutes, and a server just started has something to show at once.
   */
  constructor(path: string, cache?: string) {
    this.path = resolve(path);
    this.root = dirname(this.path);
    this.manifest = readManifest(readFileSync(path, "utf8"));
    this.kept = cache && join(cache, `${createHash("sha256").update(this.path).digest("hex").slice(0, 16)}.json`);
    this.restore();
  }

  /** What was kept, less what this version cannot read or the manifest no longer names. */
  private restore() {
    if (!this.kept) return;
    let kept: { stamp: string; outputs: Record<string, unknown> };
    try {
      kept = JSON.parse(readFileSync(this.kept, "utf8"));
    } catch {
      return;
    }
    for (const [name, output] of Object.entries(kept.outputs)) {
      if (!(name in this.manifest.adapters)) continue;
      try {
        this.outputs.set(name, parse(JSON.stringify(output)));
      } catch {
        // Written for another version of the IR: the adapter's next run replaces it.
      }
    }
    if (this.outputs.size) this.stamp = kept.stamp;
  }

  private keep() {
    if (!this.kept) return;
    mkdirSync(dirname(this.kept), { recursive: true });
    // Written beside and renamed, so a server stopped halfway leaves the last whole one.
    const partial = `${this.kept}.${process.pid}`;
    writeFileSync(partial, JSON.stringify({ stamp: this.stamp, outputs: Object.fromEntries(this.outputs) }));
    renameSync(partial, this.kept);
  }

  /** Adapters run one at a time: two that build the same Swift package would wait on its lock anyway. */
  async run(names = Object.keys(this.manifest.adapters)) {
    for (const name of names) {
      try {
        this.outputs.set(name, await runAdapter(name, this.manifest.adapters[name].run, this.root));
        this.failures.delete(name);
        this.stamp = await stamp(this.root);
      } catch (error) {
        this.failures.set(name, error instanceof AdapterFailure ? error : new AdapterFailure(`适配器 \`${name}\` 没能启动；检查它的命令`, (error as Error).message));
      }
    }
    for (const name of this.outputs.keys()) if (!(name in this.manifest.adapters)) this.outputs.delete(name);
    for (const name of this.failures.keys()) if (!(name in this.manifest.adapters)) this.failures.delete(name);
    this.keep();
  }

  reload() {
    this.manifest = readManifest(readFileSync(this.path, "utf8"));
  }

  /**
   * A served viewer asks the server for each picture, and for its thumbnail when `thumbnails` can
   * make one; a built page carries the pictures inline. `updating` names the adapters about to run.
   */
  async view(live: boolean, { thumbnails, updating = [] }: { thumbnails?: Thumbnails; updating?: string[] } = {}): Promise<{ view: View; pictures: Set<string> }> {
    const { canvas, problems: placing } = assemble(this.manifest, this.outputs, new Set(updating));
    // A failed adapter's last good output stays on the canvas, marked as not updated.
    const problems: Problem[] = [...this.failures].map(([adapter, failure]) => ({
      summary: `${failure.message}${this.outputs.has(adapter) ? "；画布上是它上次成功的输出" : ""}`,
      ...(failure.detail ? { detail: failure.detail } : {}),
      at: { adapter },
    }));
    problems.push(...placing);
    const boards = canvas.pages.flatMap((page) => page.rows.flat().filter(isBoard));
    const shown = new Set<string>();
    for (const board of boards) {
      for (const src of boardPictures(board)) {
        shown.add(src);
        if (!statSync(resolve(this.root, src), { throwIfNoEntry: false })) {
          problems.push({ summary: `图片 \`${src}\` 不存在；改适配器给的路径`, detail: `路径相对于 ${this.root}`, at: { fragment: board.id } });
        }
      }
    }
    const mtime = (src: string) => Math.round(statSync(resolve(this.root, src), { throwIfNoEntry: false })?.mtimeMs ?? 0);
    const picture: PictureURL = live
      ? (src) => `pictures/${encodeURIComponent(src)}?${mtime(src)}`
      : (src) => `data:image/png;base64,${statSync(resolve(this.root, src), { throwIfNoEntry: false }) ? readFileSync(resolve(this.root, src)).toString("base64") : ""}`;
    const thumbnail: ThumbnailURL | undefined =
      live && thumbnails?.available
        ? (src) => {
            const width = thumbnails.widthOf(resolve(this.root, src));
            return width ? { url: `thumbnails/${encodeURIComponent(src)}?${mtime(src)}`, width } : undefined;
          }
        : undefined;
    const diagrams = new Map<string, string>();
    const flows = new Map<string, FlowLayout>();
    for (const board of boards) {
      const block = board.fragment.block;
      try {
        if (block.kind === "diagram") diagrams.set(board.id, await layout(block));
        if (block.kind === "flow") flows.set(board.id, await layoutFlow(block));
      } catch (error) {
        problems.push({ summary: "没能排出这张图；详情是排版器的报错", detail: (error as Error).message, at: { fragment: board.id } });
      }
    }
    return { view: view(canvas, { stamp: this.stamp, live, updating, problems, picture, thumbnail, diagrams, flows }), pictures: shown };
  }
}
