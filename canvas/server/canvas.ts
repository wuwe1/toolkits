#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { type FSWatcher, readFileSync, statSync, watch, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { build as buildViewer } from "vite";
import { type Output, parse } from "./ir.ts";
import { assemble, boardPictures, isBoard, type Manifest, readManifest } from "./layout.ts";
import { layout } from "./diagram.ts";
import { type FlowLayout, layoutFlow } from "./flow.ts";
import { type PictureURL, type ThumbnailURL, view } from "./page.ts";
import { Thumbnails } from "./thumbnail.ts";
import type { Problem, View } from "./view.ts";
import { watchFile } from "./watch.ts";

/** The viewer (app/), built by Vite into dist/. */
const viewerRoot = resolve(import.meta.dirname, "..");
const dist = resolve(viewerRoot, "dist");

const USAGE = `canvas build <canvas.json> [-o canvas.html]    run every adapter once and write one HTML file
canvas serve <canvas.json> [--host 127.0.0.1] [--port 4600]
                                              serve it; rerun an adapter when a path it watches changes

An adapter is a shell command, run in the manifest's directory, that prints the IR (ir.ts) on stdout.
Pictures it names are PNG files, relative to that directory.`;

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
class Project {
  readonly path: string;
  readonly root: string;
  manifest: Manifest;
  private outputs = new Map<string, Output>();
  private failures = new Map<string, AdapterFailure>();

  constructor(path: string) {
    this.path = path;
    this.root = dirname(resolve(path));
    this.manifest = readManifest(readFileSync(path, "utf8"));
  }

  /** Adapters run one at a time: two that build the same Swift package would wait on its lock anyway. */
  async run(names = Object.keys(this.manifest.adapters)) {
    for (const name of names) {
      try {
        this.outputs.set(name, await runAdapter(name, this.manifest.adapters[name].run, this.root));
        this.failures.delete(name);
      } catch (error) {
        this.failures.set(name, error instanceof AdapterFailure ? error : new AdapterFailure(`适配器 \`${name}\` 没能启动；检查它的命令`, (error as Error).message));
      }
    }
    for (const name of this.outputs.keys()) if (!(name in this.manifest.adapters)) this.outputs.delete(name);
  }

  reload() {
    this.manifest = readManifest(readFileSync(this.path, "utf8"));
  }

  /**
   * A served viewer asks the server for each picture, and for its thumbnail when `thumbnails` can
   * make one; a built page carries the pictures inline.
   */
  async view(live: boolean, thumbnails?: Thumbnails): Promise<{ view: View; pictures: Set<string> }> {
    const { canvas, problems: placing } = assemble(this.manifest, this.outputs);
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
    return { view: view(canvas, { stamp: await stamp(this.root), live, problems, picture, thumbnail, diagrams, flows }), pictures: shown };
  }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};

async function serve(path: string, host: string, port: number) {
  const project = new Project(path);
  // Kept across restarts: a picture's thumbnail is made again only once the picture changes.
  const thumbnails = new Thumbnails(resolve(viewerRoot, "node_modules/.cache/thumbnails"));
  const warm = () => void thumbnails.warm([...shown].map((src) => resolve(project.root, src))).catch(() => {});
  const clients = new Set<ServerResponse>();
  const tell = (what: "view" | "reload") => {
    for (const client of clients) client.write(`data: ${what}\n\n`);
  };
  // The viewer rebuilds itself when app/ changes; open pages then load the new one.
  let built = false;
  const watcher = await buildViewer({ configFile: resolve(viewerRoot, "vite.config.ts"), logLevel: "warn", build: { watch: {} } });
  if ("on" in watcher) {
    watcher.on("event", (event) => {
      if (event.code !== "END") return;
      if (built) tell("reload");
      built = true;
    });
  }
  await project.run();
  let { view: current, pictures: shown } = await project.view(true, thumbnails);
  warm();
  const pending = new Set<string>();
  let busy = false;

  async function refresh() {
    if (busy) return;
    busy = true;
    while (pending.size) {
      const names = [...pending];
      pending.clear();
      if (names.includes("")) {
        try {
          project.reload();
          watchAdapters();
          names.push(...Object.keys(project.manifest.adapters));
        } catch (error) {
          console.error(JSON.stringify({ error: (error as Error).message }));
        }
      }
      // One adapter at a time, each shown as soon as it is done: a quick one need not wait for a
      // slow one that a change also reruns.
      for (const name of new Set(names.filter((n) => n in project.manifest.adapters))) {
        await project.run([name]);
        ({ view: current, pictures: shown } = await project.view(true, thumbnails));
        warm();
        tell("view");
      }
    }
    busy = false;
  }

  const timers = new Map<string, NodeJS.Timeout>();
  const touched = (name: string) => () => {
    clearTimeout(timers.get(name));
    timers.set(name, setTimeout(() => {
      pending.add(name);
      void refresh();
    }, 400));
  };
  watchFile(resolve(path), touched(""));
  // Again whenever canvas.json changes: an adapter added there, or a path added to one, is watched
  // from then on, not only after a restart.
  let adapterWatchers: FSWatcher[] = [];
  function watchAdapters() {
    for (const watcher of adapterWatchers) watcher.close();
    adapterWatchers = Object.entries(project.manifest.adapters).flatMap(([name, adapter]) =>
      (adapter.watch ?? []).map((watched) => watch(resolve(project.root, watched), { recursive: true }, touched(name))),
    );
  }
  watchAdapters();

  createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://canvas");
    if (url.pathname.startsWith("/pictures/")) {
      const src = decodeURIComponent(url.pathname.slice("/pictures/".length));
      if (!shown.has(src)) return response.writeHead(404).end();
      try {
        const bytes = readFileSync(resolve(project.root, src));
        return response.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=31536000, immutable" }).end(bytes);
      } catch {
        return response.writeHead(404).end();
      }
    }
    if (url.pathname.startsWith("/thumbnails/")) {
      const src = decodeURIComponent(url.pathname.slice("/thumbnails/".length));
      if (!shown.has(src)) return response.writeHead(404).end();
      const source = resolve(project.root, src);
      // A thumbnail that could not be made, or was replaced as an adapter rewrote its picture, goes
      // out as the picture itself.
      void thumbnails
        .get(source)
        .then((file) => readFileSync(file ?? source))
        .catch(() => readFileSync(source))
        .then(
          (bytes) => response.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=31536000, immutable" }).end(bytes),
          () => response.writeHead(404).end(),
        );
      return;
    }
    if (url.pathname === "/view.json") {
      return response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(current));
    }
    if (url.pathname === "/events") {
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      clients.add(response);
      request.on("close", () => clients.delete(response));
      return;
    }
    const file = resolve(dist, `.${url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)}`);
    if (!file.startsWith(dist + "/")) return response.writeHead(404).end();
    try {
      const bytes = readFileSync(file);
      return response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }).end(bytes);
    } catch {
      return response.writeHead(404).end();
    }
  }).listen(port, host, () => console.log(JSON.stringify({ url: `http://${host}:${port}/` })));
}

/** One HTML file with the viewer, its styles and fonts, the view and every picture inside. */
async function single(view: View): Promise<string> {
  await buildViewer({ configFile: resolve(viewerRoot, "vite.config.ts"), logLevel: "warn", build: { assetsInlineLimit: Number.MAX_SAFE_INTEGER } });
  const asset = (name: string) => readFileSync(resolve(dist, name), "utf8");
  const json = JSON.stringify(view).replaceAll("<", "\\u003c");
  return asset("index.html")
    .replace(/<script type="module" crossorigin src="\.\/([^"]+)"><\/script>/, (_, js: string) => `<script>window.CANVAS_VIEW = ${json}</script><script type="module">${asset(js)}</script>`)
    .replace(/<link rel="stylesheet" crossorigin href="\.\/([^"]+)">/, (_, css: string) => `<style>${asset(css)}</style>`);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string", short: "o" }, host: { type: "string" }, port: { type: "string" } },
});
const [command, path] = positionals;

try {
  if (command === "build" && path) {
    const project = new Project(path);
    await project.run();
    const { view } = await project.view(false);
    const out = values.out ?? "canvas.html";
    writeFileSync(out, await single(view));
    console.log(JSON.stringify({ wrote: resolve(out), problems: view.problems }));
    if (view.problems.length) process.exit(1);
  } else if (command === "serve" && path) {
    await serve(path, values.host ?? "127.0.0.1", Number(values.port ?? 4600));
  } else {
    console.log(USAGE);
  }
} catch (error) {
  console.error(JSON.stringify({ error: (error as Error).message }));
  process.exit(1);
}
