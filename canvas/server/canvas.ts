#!/usr/bin/env node
import { type FSWatcher, readFileSync, watch, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type ServerResponse } from "node:http";
import { extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { build as buildViewer } from "vite";
import { Project } from "./project.ts";
import { Thumbnails } from "./thumbnail.ts";
import type { View } from "./view.ts";
import { watchFile } from "./watch.ts";

/** The viewer (app/), built by Vite into dist/. */
const viewerRoot = resolve(import.meta.dirname, "..");
const dist = resolve(viewerRoot, "dist");

const USAGE = `canvas build <canvas.json> [-o canvas.html]    run every adapter once and write one HTML file
canvas serve <canvas.json> [--host 127.0.0.1]... [--port 4600]
                                              serve it, on every host given; rerun an adapter when a
                                              path it watches changes

An adapter is a shell command, run in the manifest's directory, that prints the IR (ir.ts) on stdout.
Pictures it names are PNG files, relative to that directory.`;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};

async function serve(path: string, hosts: string[], port: number) {
  // Both kept across restarts: what the canvas showed last, until each adapter has run again, and a
  // picture's thumbnail, until the picture changes.
  const project = new Project(path, resolve(viewerRoot, "node_modules/.cache/outputs"));
  const thumbnails = new Thumbnails(resolve(viewerRoot, "node_modules/.cache/thumbnails"));
  const warm = () => void thumbnails.warm([...shown].map((src) => resolve(project.root, src))).catch(() => {});
  const clients = new Set<ServerResponse>();
  const tell = (what: "view" | "reload") => {
    for (const client of clients) client.write(`data: ${what}\n\n`);
  };
  // The viewer rebuilds itself when app/ changes; open pages then load the new one.
  const watcher = await buildViewer({ configFile: resolve(viewerRoot, "vite.config.ts"), logLevel: "warn", build: { watch: {} } });
  if ("on" in watcher) {
    // Its first build empties dist/ before filling it; until then there is no page to serve. One
    // that fails says so in the log and leaves what there was.
    await new Promise<void>((built) => {
      let first = true;
      watcher.on("event", (event) => {
        if (event.code !== "END" && event.code !== "ERROR") return;
        if (first) built();
        else if (event.code === "END") tell("reload");
        first = false;
      });
    });
  }
  // Adapters waiting to run, in turn; "" is canvas.json itself.
  const pending = new Set<string>(Object.keys(project.manifest.adapters));
  let running: string | undefined;
  const updating = () => [...new Set([...(running ? [running] : []), ...pending])].filter((name) => name in project.manifest.adapters);
  let { view: current, pictures: shown } = await project.view(true, { thumbnails, updating: updating() });

  async function show() {
    ({ view: current, pictures: shown } = await project.view(true, { thumbnails, updating: updating() }));
    warm();
    tell("view");
  }

  let busy = false;
  async function refresh() {
    if (busy) return;
    busy = true;
    // One adapter at a time, each shown as soon as it is done: a quick one need not wait for a
    // slow one that a change also reruns. One whose files change while it runs waits its turn again.
    while (pending.size) {
      const [name] = pending.has("") ? [""] : pending;
      pending.delete(name);
      if (name === "") {
        try {
          project.reload();
          watchAdapters();
          for (const adapter of Object.keys(project.manifest.adapters)) pending.add(adapter);
        } catch (error) {
          console.error(JSON.stringify({ error: (error as Error).message }));
          continue;
        }
      } else if (name in project.manifest.adapters) {
        running = name;
        await project.run([name]);
        running = undefined;
      }
      await show();
    }
    busy = false;
  }

  const timers = new Map<string, NodeJS.Timeout>();
  const touched = (name: string) => () => {
    clearTimeout(timers.get(name));
    timers.set(name, setTimeout(() => {
      pending.add(name);
      tell("view");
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

  const answer: RequestListener = (request, response) => {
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
      return response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ ...current, updating: updating() }));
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
  };
  for (const host of hosts) createServer(answer).listen(port, host, () => console.log(JSON.stringify({ url: `http://${host}:${port}/` })));
  warm();
  void refresh();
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
  options: { out: { type: "string", short: "o" }, host: { type: "string", multiple: true }, port: { type: "string" } },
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
    await serve(path, values.host ?? ["127.0.0.1"], Number(values.port ?? 4600));
  } else {
    console.log(USAGE);
  }
} catch (error) {
  console.error(JSON.stringify({ error: (error as Error).message }));
  process.exit(1);
}
