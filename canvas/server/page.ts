import { type Declaration, type Image, type Inline, MAX_AREAS, type Member, type Sequence, type Source } from "./ir.ts";
import { type Board, type Canvas, isBoard, resolveDocLink } from "./layout.ts";
import { arrowhead, type FlowLayout, frameOf, roundedPath } from "./flow.ts";
import type { Picture, Problem, View, ViewBoard, ViewContent } from "./view.ts";

export const escape = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const where = (source?: Source) => (source ? `${source.file}${source.line ? `:${source.line}` : ""}` : "");

/** What a rendered fragment may link to, and the adapter whose names its docs use. */
type Context = { canvas: Canvas; adapter: string; scope: string };

const linkable = (ref: string, { canvas }: Context) => canvas.anchors.has(ref) || canvas.details.has(ref);

function inlines(runs: Inline[], context: Context): string {
  return runs
    .map((run) => {
      const text = escape(run.text);
      if (run.ref && linkable(run.ref, context)) return `<a data-ref="${escape(run.ref)}">${text}</a>`;
      return run.style === "keyword" ? `<b>${text}</b>` : text;
    })
    .join("");
}

/** The Markdown docs use: paragraphs, `- ` lists, `code`, **bold**, *emphasis*, ``links``. */
export function markdown(text: string, context: Context): string {
  const inline = (line: string) =>
    escape(line)
      .replace(/``([^`]+)``/g, (_, name: string) => {
        const ref = resolveDocLink(context.adapter, name, context.canvas.ids, context.scope);
        const shown = escape(name.split("/").pop()!);
        return ref && linkable(ref, context) ? `<a data-ref="${escape(ref)}"><code>${shown}</code></a>` : `<code>${shown}</code>`;
      })
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>");
  return text
    .split(/\n\s*\n/)
    .map((paragraph) => {
      const lines = paragraph.split("\n");
      if (lines.every((l) => /^\s*- /.test(l))) return `<ul class="md">${lines.map((l) => `<li>${inline(l.replace(/^\s*- /, ""))}</li>`).join("")}</ul>`;
      return `<p>${inline(lines.join(" "))}</p>`;
    })
    .join("");
}

const summary = (doc: string) => doc.split(/\n\s*\n/)[0];

function member(m: Member, file: string | undefined, context: Context): string {
  const at = m.source ? where(m.source.file === file ? { file: "", line: m.source.line } : m.source).replace(/^:/, "") : "";
  return `<li${at ? ` title="${escape(at)}"` : ""}><code>${inlines(m.signature, context)}</code>${m.doc ? markdown(summary(m.doc), context) : ""}${at ? `<span class="at">${escape(at)}</span>` : ""}</li>`;
}

/**
 * A declaration, most important first: its signature and doc, then the members someone
 * documented. Undocumented members and nested types wait behind a disclosure: a comment is how
 * the code says what matters.
 */
function declaration(d: Declaration, file: string | undefined, context: Context, depth: number): string {
  const documented = d.members.filter((m) => m.doc);
  const rest = d.members.filter((m) => !m.doc);
  const list = (ms: Member[]) => (ms.length ? `<ul>${ms.map((m) => member(m, file, context)).join("")}</ul>` : "");
  const nested = d.nested
    .map((n) => {
      const head = `<code>${inlines(n.signature, context)}</code>${n.doc ? markdown(summary(n.doc), context) : ""}`;
      const inner = { ...context, scope: n.id ?? context.scope };
      return `<details class="nested"${n.id ? ` data-anchor="${escape(n.id)}"` : ""}><summary>${head}</summary>${declaration({ ...n, doc: n.doc && n.doc.slice(summary(n.doc).length).trim() }, file, inner, depth + 1)}</details>`;
    })
    .join("");
  const heading = depth ? "" : `<h2><code>${inlines(d.signature, context)}</code></h2>`;
  return [
    `<section class="declaration">`,
    heading,
    d.doc ? `<div class="doc">${markdown(d.doc, context)}</div>` : "",
    list(documented),
    rest.length ? `<details class="rest"><summary>${documented.length ? "其余" : ""} ${rest.length} 个成员</summary>${list(rest)}</details>` : "",
    nested,
    `</section>`,
  ].join("");
}

/** Where the viewer loads a picture from: the server's address for it, or the bytes inline. */
export type PictureURL = (src: string) => string;

/** Where the viewer loads a picture's thumbnail from, and its width in pixels; none for a picture without one. */
export type ThumbnailURL = (src: string) => { url: string; width: number } | undefined;

/** Everything the view needs that comes from outside the canvas: pictures, diagrams and flows laid out. */
export type Resources = { picture: PictureURL; thumbnail?: ThumbnailURL; diagrams: Map<string, string>; flows: Map<string, FlowLayout> };

/** How long an arrowhead is; the line stops where it starts. */
const HEAD = 10;

function picture(image: Image, resources: Resources): Picture {
  const light = resources.thumbnail?.(image.src);
  const dark = image.dark ? resources.thumbnail?.(image.dark) : undefined;
  return {
    light: resources.picture(image.src),
    ...(image.dark ? { dark: resources.picture(image.dark) } : {}),
    width: image.width,
    height: image.height,
    ...(light ? { thumbnail: { light: light.url, ...(dark ? { dark: dark.url } : {}), width: light.width } } : {}),
  };
}

function content(b: Board, context: Context, resources: Resources): ViewContent {
  const block = b.fragment.block;
  switch (block.kind) {
    case "declaration":
      return { kind: "html", block: block.kind, html: declaration(block, b.fragment.source?.file, context, 0) };
    case "table": {
      const head = block.columns.map((c) => `<th>${escape(c)}</th>`).join("");
      const body = block.rows.map((row) => `<tr>${row.map((cell) => `<td>${inlines(cell, context)}</td>`).join("")}</tr>`).join("");
      return { kind: "html", block: block.kind, html: `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>` };
    }
    case "list":
      return { kind: "html", block: block.kind, html: `<ol>${block.items.map((item) => `<li>${inlines(item, context)}</li>`).join("")}</ol>` };
    case "image":
      return { kind: "image", picture: picture(block, resources) };
    case "diagram":
      return { kind: "html", block: block.kind, html: resources.diagrams.get(b.id) ?? `<p class="missing">没能排出这张图</p>` };
    case "sequence":
      return { kind: "html", block: block.kind, html: sequence(block) };
    case "storyboard":
      return {
        kind: "storyboard",
        given: block.given,
        frames: block.frames.map(({ image, ...step }) => ({ ...step, picture: picture(image, resources) })),
      };
    case "flow": {
      const laid = resources.flows.get(b.id);
      if (!laid) return { kind: "html", block: "diagram", html: `<p class="missing">没能排出这张图</p>` };
      const at = new Map(laid.nodes.map((n) => [n.id, n]));
      const frame = frameOf(block);
      const titles = new Map((block.groups ?? []).map((g) => [g.id, g.title]));
      return {
        kind: "flow",
        width: laid.width,
        height: laid.height,
        nodes: block.nodes.map((n) => ({ id: n.id, title: n.title, picture: picture(n.image, resources), x: at.get(n.id)!.x, y: at.get(n.id)!.y, frame: frame(n.id) })),
        groups: laid.groups.map((g) => ({ ...g, title: titles.get(g.id)! })),
        edges: laid.edges.map(({ points, ...edge }) => ({ ...edge, path: roundedPath(points, 12, HEAD), head: arrowhead(points, HEAD) })),
        tabs: (block.tabs ?? []).map((t) => ({ ...t, to: frame(t.to) })),
        areas: (block.areas ?? []).slice(0, MAX_AREAS),
      };
    }
  }
}

/** Width of one participant's lane. */
const LANE = 240;

/**
 * A sequence diagram in plain HTML: a lane per participant with its lifeline, then one row per
 * step, an arrow from one lifeline to another; a step's note sits on the receiving lifeline.
 */
function sequence(content: Sequence): string {
  const lane = new Map(content.participants.map((p, i) => [p.id, i]));
  const center = (id: string) => (lane.get(id)! + 0.5) * LANE;
  const heads = content.participants
    .map((p) => {
      const inner = `${p.kind ? `<span class="kind">${escape(p.kind)}</span>` : ""}<b>${escape(p.title)}</b>${p.summary ? `<span class="summary">${escape(firstSentence(p.summary))}</span>` : ""}`;
      return `<div class="head">${p.ref ? `<a data-ref="${escape(p.ref)}">${inner}</a>` : inner}</div>`;
    })
    .join("");
  const whole = content.participants.length * LANE;
  const rows = content.steps.flatMap((step, i) => {
    const left = Math.min(center(step.from), center(step.to));
    const width = Math.abs(center(step.to) - center(step.from));
    const toward = center(step.to) > center(step.from) ? "right" : "left";
    // A label runs on from its arrow's left end to the diagram's edge before it wraps: kept to
    // the arrow, a call between neighbours took four lines.
    const row = [
      `<li class="step ${step.style} ${toward}" style="margin-left:${left}px;width:${width}px;--room:${whole - left}px">`,
      `<span class="label"><span class="n">${i + 1}</span>${escape(step.label)}</span>`,
      step.detail ? `<span class="detail">${escape(step.detail)}</span>` : "",
      `<span class="arrow"></span></li>`,
    ].join("");
    const note = step.note ? `<li class="note" style="margin-left:${center(step.to)}px">${escape(step.note)}</li>` : "";
    return [row, note];
  });
  const lifelines = content.participants.map((p) => `<span class="lifeline" style="left:${center(p.id)}px"></span>`).join("");
  return `<div class="sequence" style="width:${whole}px">${lifelines}<div class="heads" style="grid-template-columns:repeat(${content.participants.length}, ${LANE}px)">${heads}</div><ol class="steps">${rows.join("")}</ol></div>`;
}

const firstSentence = (text: string) => text.split(/(?<=[.。])\s+|(?<=。)/)[0];

/** The canvas as the viewer gets it. */
export function view(canvas: Canvas, options: { stamp: string; live: boolean; updating: string[]; problems: Problem[] } & Resources): View {
  const context = (b: Board) => ({ canvas, adapter: b.adapter, scope: b.id });
  return {
    title: canvas.title,
    stamp: options.stamp,
    live: options.live,
    updating: options.updating,
    problems: options.problems,
    pages: canvas.pages.map((page) => ({
      title: page.title,
      rows: page.rows.map((row) =>
        row.map((b): ViewBoard =>
          isBoard(b)
            ? { id: b.id, title: b.fragment.title, source: where(b.fragment.source), adapter: b.adapter, content: content(b, context(b), options) }
            : { id: b.id, title: b.id, source: "", adapter: b.adapter, content: "waiting" in b ? { kind: "waiting" } : { kind: "missing", problem: b.hole } },
        ),
      ),
    })),
    details: Object.fromEntries(
      [...canvas.details.values()].map((b) => [
        b.id,
        {
          title: b.fragment.title,
          source: where(b.fragment.source),
          html: b.fragment.block.kind === "declaration" ? declaration(b.fragment.block, b.fragment.source?.file, context(b), 0) : "",
        },
      ]),
    ),
  };
}
