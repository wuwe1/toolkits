// The swift adapter run as the canvas runs it, on symbol graphs `swift package dump-symbol-graph`
// wrote for Mochi, cut down with fixtures/trim.jq to the symbols these tests read.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parse, type Diagram } from "../../server/ir.ts";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = (...names: string[]) => names.map((n) => resolve(here, "fixtures", `${n}.symbols.json`));
// MochiCore documented; Scenarios, which extends it, read only for the data flow.
const mochi = [...fixtures("MochiCore"), ...fixtures("Scenarios", "Scenarios@MochiCore").flatMap((g) => ["--context", g])];

async function symbols(...args: string[]) {
  const { stdout } = await promisify(execFile)(resolve(here, "run.sh"), ["symbols", ...args], { cwd: here });
  return parse(stdout);
}

async function dataflow(root: string, graphs: string[]) {
  const { fragments } = await symbols("--dataflow", root, ...graphs);
  const fragment = fragments.find((f) => f.id.startsWith("dataflow/"))!;
  assert.equal(fragment.block.kind, "diagram");
  return { fragment, diagram: fragment.block as Diagram };
}

const arrows = (diagram: Diagram) => diagram.edges.map((e) => `${e.from} -> ${e.to}${e.label ? ` ${e.label}` : ""}`);

test("an event's flow through handle(_:) is read from signatures, payloads and stored properties", { timeout: 300_000 }, async () => {
  const { fragment, diagram } = await dataflow("AppState.handle(_:)", mochi);
  assert.equal(fragment.id, "dataflow/AppState.handle");
  assert.deepEqual(arrows(diagram).sort(), [
    // The root: what it takes, the state it mutates, what it returns and throws.
    "Event -> AppState.handle(_:)",
    "AppState.handle(_:) -> AppState mutating",
    "AppState.handle(_:) -> Outcome return",
    "AppState.handle(_:) -> AppToolFailure throws",
    // Event is only a choice among three types, each a case's one payload. ExternalEvent's case
    // holds an id and a HostEvent, so it is not followed further.
    "AppToolCall -> Event .call",
    "UserAction -> Event .user",
    "ExternalEvent -> Event .external",
    // Outcome's stored properties: replyToCaller is a String, so only effects leads on.
    "Outcome -> Effect effects",
    // A function from a type flowing out: Effect's actor(in:), from Scenarios' extension.
    "Effect -> Step.Actor actor(in:)",
    // Step carries the Event it plays; its factories are who sends which type.
    "Step.person -> AppToolCall",
    "Step.person -> UserAction",
    "Step.agent -> AppToolCall",
    "Step.world -> ExternalEvent",
  ].sort());
  // Farthest from the root first; the root's own reads of the state (host(_:)) and
  // AppToolRunner.run(_:), which consumes a call but returns a String, add nothing.
  assert.deepEqual(diagram.nodes.map((n) => n.id), [
    "Step.person", "Step.agent", "Step.world", "AppToolCall", "UserAction", "ExternalEvent", "Event",
    "AppState.handle(_:)", "AppState", "Outcome", "Effect", "AppToolFailure", "Step.Actor",
  ]);
  assert.deepEqual(diagram.clusters, [{ id: "cluster/Step", label: "Step", members: ["Step.person", "Step.agent", "Step.world"] }]);
  const root = diagram.nodes.find((n) => n.id === "AppState.handle(_:)")!;
  assert.deepEqual([root.title, root.kind, root.ref], ["handle(_:)", "mutating func", "AppState"]);
  assert.match(root.summary!, /^The one way to change the state\./);
  // Overloads are one sender; it has the first doc comment among them.
  const person = diagram.nodes.find((n) => n.id === "Step.person")!;
  assert.deepEqual([person.title, person.kind, person.ref], ["person", "static func", undefined], "Step is context: no fragment to open");
});

test("a function that returns what flows into the root is fed by its self", { timeout: 300_000 }, async () => {
  const { diagram } = await dataflow("Store.apply(_:)", fixtures("Keys"));
  assert.deepEqual(arrows(diagram), ["Input -> Store.apply(_:)", "Keystroke -> Input .typed", "Clipboard -> Input .pasted", "Keyboard -> Keystroke press()"]);
  // Not mutating: Store is not drawn as state, and an Int return draws nothing.
  assert.deepEqual(diagram.nodes.map((n) => n.id), ["Keyboard", "Keystroke", "Clipboard", "Input", "Store.apply(_:)"]);
});

test("a root that is not there names the functions its type has", { timeout: 300_000 }, async () => {
  await assert.rejects(symbols("--dataflow", "AppState.handel(_:)", ...mochi), /no function by that path.*AppState\.host\(_:\), AppState\.handle\(_:\)/s);
});

test("a context graph feeds the data flow but documents nothing", { timeout: 300_000 }, async () => {
  const { fragments } = await symbols(...mochi, "--diagram", "AppState", "--dataflow", "AppState.handle(_:)");
  const ids = new Set(fragments.map((f) => f.id));
  for (const type of ["Step", "Step.Actor", "Frame", "Scenario"]) assert.ok(!ids.has(type), `${type} is Scenarios'`);
  const members = (id: string) => {
    const block = fragments.find((f) => f.id === id)!.block;
    return block.kind === "declaration" ? block.members.map((m) => m.signature.map((i) => i.text).join("")) : [];
  };
  assert.deepEqual(members("Event"), ["case call(AppToolCall)", "case user(UserAction)", "case external(ExternalEvent)"], "no code or label from Scenarios");
  assert.deepEqual(members("Effect"), ["case connect(Host.ID)"], "no actor(in:) or code from Scenarios");
  // Every reference lands on a fragment this output has, so the canvas reports no drift.
  const refs = fragments.flatMap((f) =>
    f.block.kind === "diagram" ? f.block.nodes.flatMap((n) => (n.ref ? [n.ref] : []))
    : f.block.kind === "declaration" ? [...f.block.signature, ...f.block.members.flatMap((m) => m.signature)].flatMap((i) => (i.ref ? [i.ref] : []))
    : []);
  assert.deepEqual(refs.filter((r) => !ids.has(r)), []);
});

test("canvas.json may title a data flow by what it shows", { timeout: 300_000 }, async () => {
  const { fragment } = await dataflow("AppState.handle(_:)=一个事件怎样改变 Mochi", mochi);
  assert.deepEqual([fragment.id, fragment.title], ["dataflow/AppState.handle", "一个事件怎样改变 Mochi"]);
});
