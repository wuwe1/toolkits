/**
 * The intermediate representation: what an adapter prints and the canvas reads. It knows no
 * programming language. Bump `IR_VERSION` for any change an older canvas would misread.
 */
export const IR_VERSION = 1;

export type Output = { ir: number; fragments: Fragment[] };

export type Fragment = { id: string; title: string; source?: Source; block: Block };

export type Source = { file: string; line?: number };

export type Block = Declaration | Table | List | Image | Diagram | Sequence | Storyboard | Flow;

/**
 * A type or function: its signature, what its comment says, its members, the types inside it.
 * `doc` is Markdown; its first paragraph is the summary shown before anything else, and
 * ``Name`` (or ``Outer/Inner``) names another fragment of the same adapter.
 */
export type Declaration = {
  kind: "declaration";
  /** Set on a nested declaration that is also a fragment, so a reference to it can land here. */
  id?: string;
  signature: Inline[];
  doc?: string;
  members: Member[];
  nested: Declaration[];
};

export type Member = { signature: Inline[]; doc?: string; source?: Source };

export type Table = { kind: "table"; columns: string[]; rows: Inline[][][] };

export type List = { kind: "list"; items: Inline[][] };

/** A picture at its size in points. `dark`, when given, is the same picture in dark mode. */
export type Image = { kind: "image"; src: string; dark?: string; width: number; height: number };

/**
 * Boxes and arrows, laid out by the canvas. A node's `ref` names the fragment that tells more
 * about it. `composition`: the box holds the other; `association`: it only points at it.
 * `clusters` group nodes, as a UML composite state holds its substates; an edge may start or
 * end at a cluster.
 */
export type Diagram = { kind: "diagram"; nodes: DiagramNode[]; edges: DiagramEdge[]; clusters?: DiagramCluster[] };

/** A group of nodes and of other clusters; each node or cluster is in at most one. */
export type DiagramCluster = { id: string; label: string; members: string[] };

export type DiagramNode = { id: string; title: string; kind?: string; summary?: string; ref?: string };

export const EDGE_STYLES = ["composition", "association", "flow"] as const;

export type DiagramEdge = { from: string; to: string; label?: string; multiplicity?: string; style: (typeof EDGE_STYLES)[number] };

/**
 * A sequence diagram: who sends what to whom, in order. `call` is a solid arrow, `reply` a
 * dashed one back. `detail` is what was sent, shown on demand; `note` is how things stand after
 * the step, drawn on the receiving side's lifeline.
 */
export type Sequence = { kind: "sequence"; participants: DiagramNode[]; steps: SequenceStep[] };

export const STEP_STYLES = ["call", "reply"] as const;

export type SequenceStep = { from: string; to: string; label: string; detail?: string; note?: string; style: (typeof STEP_STYLES)[number] };

/**
 * A use of the product told step by step: who did what, and the screen it left. `given` is what
 * happened before, told without screens. `detail` is the step as the code sees it, shown on demand.
 */
export type Storyboard = { kind: "storyboard"; given: StoryStep[]; frames: StoryFrame[] };

export type StoryStep = { actor: string; caption: string; detail: string[] };

/** `title` names the screen the step left, as a design tool names a frame. */
export type StoryFrame = StoryStep & { title: string; image: Image };

/**
 * A map of where one screen leads: each screen as a node, each way from one to another as an
 * arrow, labeled with what the person does. Arrows may run back (a back button) and two screens
 * may be joined by several arrows. The canvas lays it out; the order of `nodes` is the order it
 * reads, left to right, so an arrow to an earlier node is drawn as one going back.
 */
export type Flow = { kind: "flow"; nodes: FlowNode[]; edges: FlowEdge[]; tabs?: FlowTab[]; groups?: FlowGroup[]; areas?: FlowArea[] };

/**
 * A part of the app, such as the terminal or settings. An arrow takes the color of the area it
 * leads into. In color order, at most `MAX_AREAS`.
 */
export type FlowArea = { id: string; title: string };

/**
 * Only this many hues stay distinguishable for every pair of arrows, to every reader, color-blind
 * ones included.
 */
export const MAX_AREAS = 3;

/**
 * A screen; `group` puts it beside the other variants of its page. `area` is for a screen in no
 * group; a group's screens are in the group's area.
 */
export type FlowNode = { id: string; title: string; image: Image; group?: string; area?: string };

/**
 * One page drawn in several variants (empty, with something in it), side by side in one frame.
 * Arrows and tabs may name the group or one of its screens; either way they meet the frame.
 */
export type FlowGroup = { id: string; title: string; area?: string };

export const FLOW_EDGE_KINDS = ["back"] as const;

/** `back`: the arrow returns to where the person came from, so it says the least and is drawn faint. */
export type FlowEdge = { from: string; to: string; label?: string; kind?: (typeof FLOW_EDGE_KINDS)[number] };

/**
 * A tab bar reachable from every screen, said once instead of as an arrow from each screen to
 * each tab. In tab order; `to` is the screen the tab shows.
 */
export type FlowTab = { label: string; to: string };

/** A run of text. `ref` names another fragment; within one adapter's output the bare id is enough. */
export type Inline = { text: string; ref?: string; style?: "keyword" };

export class InvalidOutput extends Error {}

type Json = unknown;

const fail = (path: string, message: string): never => {
  throw new InvalidOutput(`${path}: ${message}`);
};

const object = (value: Json, path: string) =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, Json>) : fail(path, "expected an object");

const array = (value: Json, path: string) => (Array.isArray(value) ? value : fail(path, "expected an array"));

const string = (value: Json, path: string) => (typeof value === "string" ? value : fail(path, "expected a string"));

const number = (value: Json, path: string) => (typeof value === "number" && Number.isFinite(value) ? value : fail(path, "expected a number"));

const defined = <T extends object>(fields: T): Partial<T> =>
  Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<T>;

const optional = <T>(value: Json, read: (value: Json) => T): T | undefined => (value === undefined ? undefined : read(value));

function source(value: Json, path: string): Source {
  const o = object(value, path);
  return { file: string(o.file, `${path}.file`), line: optional(o.line, (v) => number(v, `${path}.line`)) };
}

/** A plain string is shorthand for one run of text. */
function inlines(value: Json, path: string): Inline[] {
  if (typeof value === "string") return [{ text: value }];
  return array(value, path).map((item, i) => {
    const o = object(item, `${path}[${i}]`);
    const style = optional(o.style, (v): "keyword" => (v === "keyword" ? "keyword" : fail(`${path}[${i}].style`, 'expected "keyword"')));
    return {
      text: string(o.text, `${path}[${i}].text`),
      ...(o.ref === undefined ? {} : { ref: string(o.ref, `${path}[${i}].ref`) }),
      ...(style ? { style } : {}),
    };
  });
}

function declaration(o: Record<string, Json>, path: string): Declaration {
  return {
    kind: "declaration",
    ...(o.id === undefined ? {} : { id: string(o.id, `${path}.id`) }),
    signature: inlines(o.signature, `${path}.signature`),
    doc: optional(o.doc, (v) => string(v, `${path}.doc`)),
    members: array(o.members ?? [], `${path}.members`).map((item, i) => {
      const m = object(item, `${path}.members[${i}]`);
      return {
        signature: inlines(m.signature, `${path}.members[${i}].signature`),
        doc: optional(m.doc, (v) => string(v, `${path}.members[${i}].doc`)),
        source: optional(m.source, (v) => source(v, `${path}.members[${i}].source`)),
      };
    }),
    nested: array(o.nested ?? [], `${path}.nested`).map((item, i) => {
      const n = object(item, `${path}.nested[${i}]`);
      if (n.kind !== "declaration") fail(`${path}.nested[${i}].kind`, 'expected "declaration"');
      return declaration(n, `${path}.nested[${i}]`);
    }),
  };
}

function image(o: Record<string, Json>, path: string): Image {
  return {
    kind: "image",
    src: string(o.src, `${path}.src`),
    ...(o.dark === undefined ? {} : { dark: string(o.dark, `${path}.dark`) }),
    width: number(o.width, `${path}.width`),
    height: number(o.height, `${path}.height`),
  };
}

/**
 * A diagram's clusters: ids apart from the nodes', every member a node or a cluster, none in
 * two clusters, no cluster inside itself, and a node somewhere inside each (Graphviz draws an
 * empty cluster as nothing).
 */
function diagramClusters(value: Json, path: string, nodes: Set<string>): DiagramCluster[] {
  const clusters = array(value, path).map((item, i): DiagramCluster => {
    const c = object(item, `${path}[${i}]`);
    const p = `${path}[${i}]`;
    return { id: string(c.id, `${p}.id`), label: string(c.label, `${p}.label`), members: array(c.members, `${p}.members`).map((m, j) => string(m, `${p}.members[${j}]`)) };
  });
  const byId = new Map<string, DiagramCluster>();
  clusters.forEach((c, i) => {
    if (nodes.has(c.id) || byId.has(c.id)) fail(`${path}[${i}].id`, `"${c.id}" 已经是一个节点或分组的 id；给分组换一个 id`);
    byId.set(c.id, c);
  });
  const parent = new Map<string, string>();
  clusters.forEach((c, i) =>
    c.members.forEach((m, j) => {
      const q = `${path}[${i}].members[${j}]`;
      if (!nodes.has(m) && !byId.has(m)) fail(q, `"${m}" 不是这张图的节点或分组；改成已有的 id，或先加上它`);
      if (parent.has(m)) fail(q, `"${m}" 已经在分组 "${parent.get(m)}" 里；一个节点或分组只能属于一个分组，删掉其中一处`);
      parent.set(m, c.id);
    }),
  );
  clusters.forEach((c, i) => {
    // Bounded: a cluster hanging under a loop it is not part of would otherwise walk it forever.
    let up = parent.get(c.id);
    for (let step = 0; up && step < clusters.length; step++, up = parent.get(up)) {
      if (up === c.id) fail(`${path}[${i}].members`, `分组 "${c.id}" 经由成员包含了自己；去掉形成环的那个成员`);
    }
  });
  const holdsNode = (c: DiagramCluster): boolean => c.members.some((m) => nodes.has(m) || holdsNode(byId.get(m)!));
  clusters.forEach((c, i) => {
    if (!holdsNode(c)) fail(`${path}[${i}].members`, `分组 "${c.id}" 里没有节点；至少放进一个节点`);
  });
  return clusters;
}

function block(value: Json, path: string): Block {
  const o = object(value, path);
  switch (o.kind) {
    case "declaration":
      return declaration(o, path);
    case "table": {
      const columns = array(o.columns, `${path}.columns`).map((c, i) => string(c, `${path}.columns[${i}]`));
      const rows = array(o.rows, `${path}.rows`).map((row, r) => {
        const cells = array(row, `${path}.rows[${r}]`);
        if (cells.length !== columns.length) fail(`${path}.rows[${r}]`, `has ${cells.length} cells for ${columns.length} columns`);
        return cells.map((cell, c) => inlines(cell, `${path}.rows[${r}][${c}]`));
      });
      return { kind: "table", columns, rows };
    }
    case "list":
      return { kind: "list", items: array(o.items, `${path}.items`).map((item, i) => inlines(item, `${path}.items[${i}]`)) };
    case "diagram": {
      const text = (v: Json, p: string) => optional(v, (x) => string(x, p));
      const nodes = array(o.nodes, `${path}.nodes`).map((n, i): DiagramNode => {
        const node = object(n, `${path}.nodes[${i}]`);
        const p = `${path}.nodes[${i}]`;
        return {
          id: string(node.id, `${p}.id`), title: string(node.title, `${p}.title`),
          ...defined({ kind: text(node.kind, `${p}.kind`), summary: text(node.summary, `${p}.summary`), ref: text(node.ref, `${p}.ref`) }),
        };
      });
      const ids = new Set(nodes.map((n) => n.id));
      const clusters = o.clusters === undefined ? undefined : diagramClusters(o.clusters, `${path}.clusters`, ids);
      const ends = new Set([...ids, ...(clusters ?? []).map((c) => c.id)]);
      const edges = array(o.edges, `${path}.edges`).map((e, i): DiagramEdge => {
        const edge = object(e, `${path}.edges[${i}]`);
        const p = `${path}.edges[${i}]`;
        const end = (v: Json, q: string) => {
          const id = string(v, q);
          return ends.has(id) ? id : fail(q, `"${id}" is not one of this diagram's nodes${clusters ? " or clusters" : ""}`);
        };
        const style = string(edge.style, `${p}.style`);
        if (!(EDGE_STYLES as readonly string[]).includes(style)) fail(`${p}.style`, `expected one of ${EDGE_STYLES.join(", ")}`);
        return {
          from: end(edge.from, `${p}.from`), to: end(edge.to, `${p}.to`), style: style as DiagramEdge["style"],
          ...defined({ label: text(edge.label, `${p}.label`), multiplicity: text(edge.multiplicity, `${p}.multiplicity`) }),
        };
      });
      return { kind: "diagram", nodes, edges, ...(clusters ? { clusters } : {}) };
    }
    case "sequence": {
      const text = (v: Json, p: string) => optional(v, (x) => string(x, p));
      const participants = array(o.participants, `${path}.participants`).map((n, i): DiagramNode => {
        const node = object(n, `${path}.participants[${i}]`);
        const p = `${path}.participants[${i}]`;
        return {
          id: string(node.id, `${p}.id`), title: string(node.title, `${p}.title`),
          ...defined({ kind: text(node.kind, `${p}.kind`), summary: text(node.summary, `${p}.summary`), ref: text(node.ref, `${p}.ref`) }),
        };
      });
      const ids = new Set(participants.map((n) => n.id));
      const steps = array(o.steps, `${path}.steps`).map((e, i): SequenceStep => {
        const step = object(e, `${path}.steps[${i}]`);
        const p = `${path}.steps[${i}]`;
        const end = (v: Json, q: string) => {
          const id = string(v, q);
          return ids.has(id) ? id : fail(q, `"${id}" is not one of this sequence's participants`);
        };
        const style = string(step.style, `${p}.style`);
        if (!(STEP_STYLES as readonly string[]).includes(style)) fail(`${p}.style`, `expected one of ${STEP_STYLES.join(", ")}`);
        return {
          from: end(step.from, `${p}.from`), to: end(step.to, `${p}.to`), label: string(step.label, `${p}.label`),
          style: style as SequenceStep["style"],
          ...defined({ detail: text(step.detail, `${p}.detail`), note: text(step.note, `${p}.note`) }),
        };
      });
      return { kind: "sequence", participants, steps };
    }
    case "image":
      return image(o, path);
    case "storyboard": {
      const step = (v: Json, p: string): StoryStep => {
        const s = object(v, p);
        return {
          actor: string(s.actor, `${p}.actor`),
          caption: string(s.caption, `${p}.caption`),
          detail: array(s.detail ?? [], `${p}.detail`).map((d, i) => string(d, `${p}.detail[${i}]`)),
        };
      };
      return {
        kind: "storyboard",
        given: array(o.given ?? [], `${path}.given`).map((g, i) => step(g, `${path}.given[${i}]`)),
        frames: array(o.frames, `${path}.frames`).map((f, i) => {
          const p = `${path}.frames[${i}]`;
          const picture = object(object(f, p).image, `${p}.image`);
          if (picture.kind !== "image") fail(`${p}.image.kind`, 'expected "image"');
          return { ...step(f, p), title: string(object(f, p).title, `${p}.title`), image: image(picture, `${p}.image`) };
        }),
      };
    }
    case "flow": {
      const areas = optional(o.areas, (v) => {
        const list = array(v, `${path}.areas`);
        if (list.length > MAX_AREAS) {
          fail(`${path}.areas`, `has ${list.length} areas; only ${MAX_AREAS} hues stay distinguishable for every pair of arrows, so fold the rest into fewer areas`);
        }
        const seen = new Set<string>();
        return list.map((a, i): FlowArea => {
          const p = `${path}.areas[${i}]`;
          const area = object(a, p);
          const id = string(area.id, `${p}.id`);
          if (seen.has(id)) fail(`${p}.id`, `"${id}" names two areas; give each area its own id`);
          seen.add(id);
          return { id, title: string(area.title, `${p}.title`) };
        });
      });
      const areaIDs = new Set((areas ?? []).map((a) => a.id));
      const area = (v: Json, p: string) =>
        optional(v, (x) => {
          const id = string(x, p);
          return areaIDs.has(id) ? id : fail(p, `"${id}" is not one of this flow's areas; add it to "areas" or leave "area" out`);
        });
      const ids = new Set<string>();
      const groups = optional(o.groups, (v) =>
        array(v, `${path}.groups`).map((g, i): FlowGroup => {
          const p = `${path}.groups[${i}]`;
          const group = object(g, p);
          const id = string(group.id, `${p}.id`);
          if (ids.has(id)) fail(`${p}.id`, `"${id}" names two groups; give each page its own id`);
          ids.add(id);
          return { id, title: string(group.title, `${p}.title`), ...defined({ area: area(group.area, `${p}.area`) }) };
        }),
      );
      const groupIDs = new Set(ids);
      const nodes = array(o.nodes, `${path}.nodes`).map((n, i): FlowNode => {
        const p = `${path}.nodes[${i}]`;
        const node = object(n, p);
        const id = string(node.id, `${p}.id`);
        if (ids.has(id)) fail(`${p}.id`, `"${id}" names two nodes or a node and a group; give each screen its own id`);
        ids.add(id);
        const picture = object(node.image, `${p}.image`);
        if (picture.kind !== "image") fail(`${p}.image.kind`, 'expected "image"');
        const group = optional(node.group, (v) => {
          const g = string(v, `${p}.group`);
          return groupIDs.has(g) ? g : fail(`${p}.group`, `"${g}" is not one of this flow's groups; add it to "groups" or leave "group" out`);
        });
        if (group !== undefined && node.area !== undefined) {
          fail(`${p}.area`, `a screen in group "${group}" is in the group's area; set "area" on the group and leave it off the screen`);
        }
        return { id, title: string(node.title, `${p}.title`), image: image(picture, `${p}.image`), ...defined({ group, area: area(node.area, `${p}.area`) }) };
      });
      const end = (v: Json, q: string) => {
        const id = string(v, q);
        return ids.has(id) ? id : fail(q, `"${id}" is not one of this flow's nodes or groups; use one of ${[...ids].map((x) => `"${x}"`).join(", ")} or add a node with that id`);
      };
      const edges = array(o.edges, `${path}.edges`).map((e, i): FlowEdge => {
        const p = `${path}.edges[${i}]`;
        const edge = object(e, p);
        const kind = optional(edge.kind, (v) => {
          const k = string(v, `${p}.kind`);
          return (FLOW_EDGE_KINDS as readonly string[]).includes(k)
            ? (k as FlowEdge["kind"])
            : fail(`${p}.kind`, `expected ${FLOW_EDGE_KINDS.map((x) => `"${x}"`).join(" or ")}; leave "kind" out for an arrow that goes forward`);
        });
        return {
          from: end(edge.from, `${p}.from`), to: end(edge.to, `${p}.to`),
          ...defined({ label: optional(edge.label, (v) => string(v, `${p}.label`)), kind }),
        };
      });
      const tabs = optional(o.tabs, (v) =>
        array(v, `${path}.tabs`).map((t, i): FlowTab => {
          const p = `${path}.tabs[${i}]`;
          const tab = object(t, p);
          return { label: string(tab.label, `${p}.label`), to: end(tab.to, `${p}.to`) };
        }),
      );
      for (const group of groups ?? []) {
        if (!nodes.some((n) => n.group === group.id)) fail(`${path}.groups`, `"${group.id}" holds no screen; give one of its screens "group": "${group.id}" or drop the group`);
      }
      return { kind: "flow", nodes, edges, ...(tabs ? { tabs } : {}), ...(groups ? { groups } : {}), ...(areas ? { areas } : {}) };
    }
    default:
      return fail(`${path}.kind`, 'expected "declaration", "table", "list", "image", "diagram", "sequence", "storyboard" or "flow"');
  }
}

/** Reads an adapter's output, or says where it breaks the format. */
export function parse(text: string): Output {
  let json: Json;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new InvalidOutput(`not JSON: ${(error as Error).message}`);
  }
  const o = object(json, "$");
  const ir = number(o.ir, "$.ir");
  if (ir !== IR_VERSION) fail("$.ir", `this canvas reads IR version ${IR_VERSION}, the adapter wrote ${ir}`);
  const ids = new Set<string>();
  const fragments = array(o.fragments, "$.fragments").map((item, i) => {
    const path = `$.fragments[${i}]`;
    const f = object(item, path);
    const id = string(f.id, `${path}.id`);
    if (!/^[\p{L}\p{N}_.\-/()·]+$/u.test(id)) fail(`${path}.id`, `"${id}" may use only letters (any script), digits and _ . - / ( ) ·`);
    if (ids.has(id)) fail(`${path}.id`, `"${id}" appears twice`);
    ids.add(id);
    return {
      id,
      title: string(f.title, `${path}.title`),
      source: optional(f.source, (v) => source(v, `${path}.source`)),
      block: block(f.block, `${path}.block`),
    };
  });
  return { ir, fragments };
}
