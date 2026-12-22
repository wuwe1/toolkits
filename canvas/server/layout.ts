import { type Block, type Declaration, type DiagramNode, type Fragment, type Inline, MAX_AREAS, type Output } from "./ir.ts";
import type { Problem } from "./view.ts";

/** The project's file that says which fragments go where. It holds no content of its own. */
export type Manifest = {
  title: string;
  adapters: Record<string, { run: string; watch?: string[] }>;
  pages: { title: string; rows: Cell[][] }[];
};

/** A fragment id, qualified by the adapter that produces it: `swift:Event`. */
export type Cell = string;

export type Board = { id: string; adapter: string; fragment: Fragment };

/** A cell the canvas has no fragment for, kept in its place so the reader sees the hole. */
export type Hole = { id: string; adapter: string; hole: Problem };

/** A cell whose adapter has given nothing yet and is about to run. */
export type Waiting = { id: string; adapter: string; waiting: true };

export const isBoard = (cell: Board | Hole | Waiting): cell is Board => "fragment" in cell;

export type Canvas = {
  title: string;
  pages: { title: string; rows: (Board | Hole | Waiting)[][] }[];
  /** Ids a reference can jump to on the canvas: every placed fragment and every declaration nested in one. */
  anchors: Set<string>;
  /** Every declaration any adapter produced, placed or not: what the detail panel can open. */
  details: Map<string, Board>;
  /** Every id a reference may name, for resolving ``links`` in docs. */
  ids: Set<string>;
};

/** ``Name`` and ``Outer/Inner`` in Markdown docs; a member path (``Type/member(_:)``) means its type. */
export function docLinks(markdown: string): string[] {
  return [...markdown.matchAll(/``([^`]+)``/g)].map((m) => m[1]);
}

/**
 * Where ``name`` in a doc points, read as DocC does: first inside the documented type and its
 * parents, then from the top. A member (its name lowercase) means the type that has it.
 */
export function resolveDocLink(adapter: string, name: string, ids: Set<string>, scope = ""): string | undefined {
  const parts = name.split("/");
  const keep = parts.length - [...parts].reverse().findIndex((p) => !/^[a-z_]/.test(p) && !p.includes("("));
  const typeParts = keep > parts.length ? [] : parts.slice(0, keep);
  const outer = scope.slice(scope.indexOf(":") + 1).split(".").filter(Boolean);
  for (let depth = outer.length; depth >= 0; depth--) {
    const path = [...outer.slice(0, depth), ...typeParts];
    if (path.length && ids.has(qualify(adapter, path.join(".")))) return qualify(adapter, path.join("."));
  }
  return undefined;
}

/** Every picture a fragment shows, as its adapter named them, dark variants included. */
export function boardPictures({ fragment: { block } }: Board): string[] {
  const images = block.kind === "image" ? [block] : block.kind === "storyboard" ? block.frames.map((f) => f.image) : block.kind === "flow" ? block.nodes.map((n) => n.image) : [];
  return images.flatMap((image) => [image.src, ...(image.dark ? [image.dark] : [])]);
}

/** Every picture the placed fragments show. */
export function pictures(canvas: Canvas): string[] {
  return canvas.pages.flatMap((page) => page.rows.flatMap((row) => row.filter(isBoard).flatMap(boardPictures)));
}

export function readManifest(text: string): Manifest {
  const manifest = JSON.parse(text) as Manifest;
  if (typeof manifest.title !== "string") throw new Error("canvas.json: title must be a string");
  if (typeof manifest.adapters !== "object" || manifest.adapters === null) throw new Error("canvas.json: adapters must name at least one adapter");
  for (const [name, adapter] of Object.entries(manifest.adapters)) {
    if (!/^[\w-]+$/.test(name)) throw new Error(`canvas.json: adapter name "${name}" may use only letters, digits, _ and -`);
    if (typeof adapter.run !== "string") throw new Error(`canvas.json: adapters.${name}.run must be a shell command`);
  }
  if (!Array.isArray(manifest.pages)) throw new Error("canvas.json: pages must be a list");
  return manifest;
}

const qualify = (adapter: string, id: string) => (id.includes(":") ? id : `${adapter}:${id}`);

function qualifyInlines(adapter: string, inlines: Inline[]): Inline[] {
  return inlines.map((inline) => (inline.ref ? { ...inline, ref: qualify(adapter, inline.ref) } : inline));
}

function qualifyDeclaration(adapter: string, d: Declaration): Declaration {
  return {
    ...d,
    ...(d.id ? { id: qualify(adapter, d.id) } : {}),
    signature: qualifyInlines(adapter, d.signature),
    members: d.members.map((m) => ({ ...m, signature: qualifyInlines(adapter, m.signature) })),
    nested: d.nested.map((n) => qualifyDeclaration(adapter, n)),
  };
}

function qualifyBlock(adapter: string, block: Block): Block {
  switch (block.kind) {
    case "declaration":
      return qualifyDeclaration(adapter, block);
    case "table":
      return { ...block, rows: block.rows.map((row) => row.map((cell) => qualifyInlines(adapter, cell))) };
    case "list":
      return { ...block, items: block.items.map((item) => qualifyInlines(adapter, item)) };
    case "image":
    case "storyboard":
    case "flow":
      return block;
    case "diagram":
      return { ...block, nodes: block.nodes.map((n) => (n.ref ? { ...n, ref: qualify(adapter, n.ref) } : n)) };
    case "sequence":
      return { ...block, participants: block.participants.map((n) => (n.ref ? { ...n, ref: qualify(adapter, n.ref) } : n)) };
  }
}

function* refs(block: Block): Generator<string> {
  const from = function* (inlines: Inline[]) {
    for (const inline of inlines) if (inline.ref) yield inline.ref;
  };
  switch (block.kind) {
    case "declaration":
      yield* from(block.signature);
      for (const member of block.members) yield* from(member.signature);
      for (const nested of block.nested) yield* refs(nested);
      return;
    case "table":
      for (const row of block.rows) for (const cell of row) yield* from(cell);
      return;
    case "list":
      for (const item of block.items) yield* from(item);
      return;
    case "image":
    case "storyboard":
    case "flow":
      return;
    case "diagram":
      for (const node of block.nodes) if (node.ref) yield node.ref;
      return;
    case "sequence":
      for (const node of block.participants) if (node.ref) yield node.ref;
      return;
  }
}

function* docs(block: Block): Generator<string> {
  if (block.kind !== "declaration") return;
  if (block.doc) yield block.doc;
  for (const member of block.members) if (member.doc) yield member.doc;
  for (const nested of block.nested) yield* docs(nested);
}

function nestedIds(block: Block): string[] {
  return block.kind === "declaration" ? block.nested.flatMap((n) => [...(n.id ? [n.id] : []), ...nestedIds(n)]) : [];
}

/** Names close to `id` (case aside, or one nested in the other), as a line for a problem's detail; none, undefined. */
function suggest(id: string, known: Iterable<string>): string | undefined {
  const name = id.slice(id.indexOf(":") + 1).toLowerCase();
  const close = [...known].filter((k) => {
    const other = k.slice(k.indexOf(":") + 1).toLowerCase();
    return other === name || other.endsWith(`.${name}`) || name.endsWith(`.${other}`);
  });
  return close.length ? `相近的名字：${close.slice(0, 3).join("、")}` : undefined;
}

const withDetail = (problem: Problem, detail: string | undefined): Problem => (detail ? { ...problem, detail } : problem);

/**
 * Places each adapter's fragments where the manifest says. Every problem is collected, so one
 * build reports everything that drifted: a cell naming a fragment no adapter produced (left as
 * a hole in its place), or a reference to a fragment that does not exist. What only an adapter in
 * `updating` could tell is no problem yet.
 */
export function assemble(manifest: Manifest, outputs: Map<string, Output>, updating: ReadonlySet<string> = new Set()): { canvas: Canvas; problems: Problem[] } {
  const problems: Problem[] = [];
  const awaited = (adapter: string) => updating.has(adapter) && !outputs.has(adapter);
  const fragments = new Map<string, { adapter: string; fragment: Fragment }>();
  for (const [adapter, output] of outputs) {
    for (const fragment of output.fragments) {
      const id = qualify(adapter, fragment.id);
      fragments.set(id, { adapter, fragment: { ...fragment, id, block: qualifyBlock(adapter, fragment.block) } });
    }
  }
  const allIds = new Set([...fragments.keys(), ...[...fragments.values()].flatMap(({ fragment }) => nestedIds(fragment.block))]);

  // A diagram's box says what its declaration says, unless the diagram says otherwise.
  const declared = new Map<string, Declaration>();
  const collect = (block: Declaration, id?: string) => {
    if (id ?? block.id) declared.set((id ?? block.id)!, block);
    for (const nested of block.nested) collect(nested);
  };
  for (const [id, { fragment }] of fragments) if (fragment.block.kind === "declaration") collect(fragment.block, id);
  const described = (node: DiagramNode): DiagramNode => {
    const declaration = node.ref ? declared.get(node.ref) : undefined;
    if (!declaration) return node;
    const keyword = declaration.signature.map((i) => i.text).join("").trim().split(/\s+/)[0];
    return { ...node, kind: node.kind ?? keyword, summary: node.summary ?? declaration.doc?.split(/\n\s*\n/)[0] };
  };
  for (const { fragment } of fragments.values()) {
    if (fragment.block.kind === "diagram") fragment.block = { ...fragment.block, nodes: fragment.block.nodes.map(described) };
    if (fragment.block.kind === "sequence") fragment.block = { ...fragment.block, participants: fragment.block.participants.map(described) };
  }

  const placed = new Set<string>();
  const pages = manifest.pages.map((page, p) => ({
    title: page.title,
    rows: page.rows.map((row, r) =>
      row.map((cell): Board | Hole | Waiting => {
        const id = cell;
        const at = { page: page.title, row: r + 1, cell: id };
        const adapter = id.split(":")[0];
        const hole = (problem: Problem): Hole => {
          problems.push(problem);
          return { id, adapter, hole: problem };
        };
        if (!id.includes(":") || !(adapter in manifest.adapters)) {
          return hole({ summary: `格子 \`${id}\` 缺适配器名；改成 ${Object.keys(manifest.adapters).map((a) => `\`${a}:\``).join("、")} 开头`, at });
        }
        const found = fragments.get(id);
        const name = id.slice(adapter.length + 1);
        if (!found && awaited(adapter)) return { id, adapter, waiting: true };
        // An adapter that has never succeeded has its own problem; this one only points to it.
        if (!found && !outputs.has(adapter)) return hole({ summary: `适配器 \`${adapter}\` 还没有成功运行过，缺片段 \`${name}\`；先修好适配器`, at });
        if (!found) return hole(withDetail({ summary: `适配器 \`${adapter}\` 没有产出片段 \`${name}\`；改格子或片段的名字`, at }, suggest(id, fragments.keys())));
        if (placed.has(id)) problems.push({ summary: `片段 \`${id}\` 放了两次；删掉一个格子`, at });
        placed.add(id);
        return { id, adapter: found.adapter, fragment: found.fragment };
      }),
    ),
    index: p,
  }));

  const anchors = new Set<string>();
  for (const id of placed) {
    anchors.add(id);
    for (const nested of nestedIds(fragments.get(id)!.fragment.block)) anchors.add(nested);
  }
  for (const [id, { fragment }] of fragments) {
    if (fragment.block.kind === "flow") {
      const plain = (fragment.block.areas ?? []).slice(MAX_AREAS);
      if (plain.length) {
        problems.push({
          summary: `${plain.map((a) => `「${a.title}」`).join("")}没有颜色；把区域合并到 ${MAX_AREAS} 个以内`,
          detail: `颜色多于 ${MAX_AREAS} 种，箭头就有人分不清（色盲的人先分不清）`,
          at: { fragment: id },
        });
      }
    }
    for (const ref of refs(fragment.block)) {
      if (!allIds.has(ref) && !awaited(ref.split(":")[0])) problems.push({ summary: `引用的 \`${ref}\` 没有适配器产出；改引用或补上片段`, at: { fragment: id } });
    }
    for (const doc of docs(fragment.block)) {
      for (const link of docLinks(doc)) {
        if (!resolveDocLink(id.split(":")[0], link, allIds, id)) {
          problems.push(withDetail({ summary: `文档链接 \`${link}\` 找不到对应的声明；改链接或补上声明`, at: { fragment: id } }, suggest(link, allIds)));
        }
      }
    }
  }

  // Shown: placed, or reachable from a placed fragment through references and doc links, one
  // after another. The detail panel opens those; what nothing leads to is left over.
  const shown = new Set(anchors);
  const queue = [...placed];
  while (queue.length) {
    const id = queue.pop()!;
    const found = fragments.get(id);
    if (!found) continue;
    const links = [...docs(found.fragment.block)].flatMap((doc) => docLinks(doc).map((link) => resolveDocLink(found.adapter, link, allIds, id)));
    for (const next of [...refs(found.fragment.block), ...links]) {
      if (!next || shown.has(next)) continue;
      shown.add(next);
      queue.push(next);
    }
  }
  const unplaced = [...fragments.keys()].filter((id) => !shown.has(id));
  if (unplaced.length) {
    const byAdapter = Object.groupBy(unplaced, (id) => id.split(":")[0]);
    pages.push({
      title: `未排版（${unplaced.length}）`,
      index: pages.length,
      rows: [
        Object.entries(byAdapter).map(([adapter, ids]) => ({
          id: `canvas:unplaced/${adapter}`,
          adapter: "canvas",
          fragment: {
            id: `canvas:unplaced/${adapter}`,
            title: `${adapter} 产出、清单里没放的片段`,
            block: { kind: "list", items: ids!.map((id) => [{ text: id }]) },
          },
        })),
      ],
    });
  }
  const details = new Map<string, Board>();
  for (const [id, { adapter, fragment }] of fragments) if (fragment.block.kind === "declaration") details.set(id, { id, adapter, fragment });
  return { canvas: { title: manifest.title, pages: pages.map(({ title, rows }) => ({ title, rows })), anchors, details, ids: allIds }, problems };
}
