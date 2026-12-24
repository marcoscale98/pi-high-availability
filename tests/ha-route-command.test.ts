import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// The TUI packages are not installed here: a stub stands in for the picker and exposes what it was given.
const pickerStub = `data:text/javascript,export class ModelPickerComponent {
  constructor(tui, theme, keybindings, views, title) { Object.assign(this, { views, title }); }
}`;
const gridStub = `data:text/javascript,export class RouteGridComponent {
  constructor(tui, theme, keybindings, options) { Object.assign(this, options); }
}`;
const stubs: Record<string, string> = { "./model-picker.ts": pickerStub, "./route-grid.ts": gridStub };
registerHooks({
  resolve: (specifier, context, next) =>
    stubs[specifier] ? { url: stubs[specifier], shortCircuit: true } : next(specifier, context),
});

const agentDir = mkdtempSync(join(tmpdir(), "ha-route-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

import type { PickerView } from "../extensions/model-picker.ts";
import { moveRouteFocus, routeRows, type RouteRow } from "../extensions/route-rows.ts";

const { default: extension, pickerViews } = await import("../extensions/index.ts");

const models = [
  { provider: "anthropic", id: "claude-opus-5" },
  { provider: "openai-codex", id: "gpt-5.6-sol" },
  { provider: "openai-codex", id: "gpt-5.6-terra" },
];

/** What selecting a cell of the edit grid returns. */
const fallback = (source: string, index = 0) => ({ kind: "fallback", source, index, column: index + 1 });
const add = (source: string) => ({ kind: "add", source });
const mirror = (source: string) => ({ kind: "mirror", source });
const remove = (source: string) => ({ kind: "delete", source });
const addRoute = { kind: "add-route", source: "" };
const replaceModel = { kind: "replace-model", source: "" };
const deleteModel = { kind: "delete-model", source: "" };
const ACTIONS = "add-route | replace-model | delete-model";
type Choice = string | object | undefined;

function harness(choices: Choice[], available = models, confirmations: boolean[] = []) {
  const scopedModels: { model: (typeof models)[number] }[] = [];
  const handlers = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
  const pi = {
    registerCommand(name: string, spec: { handler: (args: string, ctx: unknown) => Promise<void> }) {
      handlers.set(name, spec.handler);
    },
    on() {},
    appendEntry() {},
  };
  extension(pi as never);

  const prompts: string[] = [];
  const notices: string[] = [];
  const confirmationPrompts: string[] = [];
  let formatModel: ((model: string) => string) | undefined;
  const ctx = {
    scopedModels,
    modelRegistry: {
      getAvailable: () => available,
      find: (provider: string, id: string) =>
        models.find((model) => model.provider === provider && model.id === id),
    },
    ui: {
      async custom(factory: () => Promise<{ title: string; views: PickerView[]; rows?: RouteRow[]; note?: string; show?: (model: string) => string }>) {
        const { title, views, rows, note, show } = await factory();
        if (rows) {
          formatModel = show;
          const lines = rows.map(({ models, mirrored, cells }) =>
            models.join(mirrored ? " ↔ " : " → ") || cells.map((cell) => cell.kind).join(" | "));
          prompts.push([title, ...(note ? [note] : []), ...lines].join("\n"));
          return choices.shift();
        }
        const options = views[0]!.options.map((option) => (typeof option === "string" ? option : option.label));
        prompts.push([title, ...options].join("\n"));
        return choices.shift();
      },
      async confirm(title: string, message: string) {
        confirmationPrompts.push(`${title}: ${message}`);
        return confirmations.shift() ?? false;
      },
      notify(message: string) {
        notices.push(message);
      },
    },
  };
  return {
    run: (args = "") => handlers.get("ha")!(args, ctx),
    formatModel: (model: string) => formatModel!(model),
    prompts, notices, confirmationPrompts,
  };
}

const setRoutes = (routes: Record<string, string[]>) => writeFileSync(
  join(agentDir, "ha.json"),
  JSON.stringify({ routes }),
);
const routes = () => JSON.parse(readFileSync(join(agentDir, "ha.json"), "utf8")).routes;

test("/ha without arguments saves the picked chain", async () => {
  setRoutes({});
  const { run, prompts } = harness([
    "anthropic/claude-opus-5",
    "openai-codex/gpt-5.6-sol",
    "openai-codex/gpt-5.6-terra",
  ]);

  await run();

  assert.deepEqual(routes()["anthropic/claude-opus-5"], [
    "openai-codex/gpt-5.6-sol",
    "openai-codex/gpt-5.6-terra",
  ]);
  // The new route is then shown in the grid, where it can be mirrored right away.
  assert.equal(prompts.length, 4);
  assert.match(prompts[3]!, /^HA: routes\nAdded: anthropic\/claude-opus-5 → /);
});

test("save choice ends the chain early", async () => {
  setRoutes({ "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-terra"] });
  const { run } = harness([
    addRoute,
    "openai-codex/gpt-5.6-sol",
    "anthropic/claude-opus-5",
    "✓ Save route",
  ]);

  await run();

  assert.deepEqual(routes()["openai-codex/gpt-5.6-sol"], ["anthropic/claude-opus-5"]);
});

test("cancelling edit leaves configuration unchanged", async () => {
  setRoutes({ "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-sol"] });
  const before = readFileSync(join(agentDir, "ha.json"), "utf8");
  const { run } = harness([fallback("anthropic/claude-opus-5"), undefined]);

  await run();

  assert.equal(readFileSync(join(agentDir, "ha.json"), "utf8"), before);
});

test("closing the grid leaves configuration unchanged", async () => {
  setRoutes({ "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-sol"] });
  const before = readFileSync(join(agentDir, "ha.json"), "utf8");
  const { run } = harness([undefined]);

  await run();

  assert.equal(readFileSync(join(agentDir, "ha.json"), "utf8"), before);
});

test("a single logged-in model cannot form a route", async () => {
  setRoutes({});
  const before = readFileSync(join(agentDir, "ha.json"), "utf8");
  const { run, prompts, notices } = harness(["anthropic/claude-opus-5"], [models[0]!]);

  await run();

  assert.deepEqual(prompts, []);
  assert.equal(notices.length, 1);
  assert.equal(readFileSync(join(agentDir, "ha.json"), "utf8"), before);
});

test("the scope is the first view and every logged-in model the second", () => {
  const ctx = {
    scopedModels: [{ model: models[1]! }],
    modelRegistry: { getAvailable: () => models },
  };

  assert.deepEqual(pickerViews(ctx as never), [
    { label: "scoped models", options: ["openai-codex/gpt-5.6-sol"] },
    {
      label: "all logged-in models",
      options: ["anthropic/claude-opus-5", "openai-codex/gpt-5.6-sol", "openai-codex/gpt-5.6-terra"],
    },
  ]);
});

test("without a scope the picker has a single view", () => {
  const ctx = { scopedModels: [], modelRegistry: { getAvailable: () => models } };

  assert.deepEqual(pickerViews(ctx as never).map((view) => view.label), ["all logged-in models"]);
});

test("exclusions and extra entries apply to every view", () => {
  const ctx = {
    scopedModels: [{ model: models[1]! }, { model: models[2]! }],
    modelRegistry: { getAvailable: () => models },
  };

  assert.deepEqual(pickerViews(ctx as never, ["openai-codex/gpt-5.6-sol"], ["\u2713 Save route"]), [
    { label: "scoped models", options: ["\u2713 Save route", "openai-codex/gpt-5.6-terra"] },
    {
      label: "all logged-in models",
      options: ["\u2713 Save route", "anthropic/claude-opus-5", "openai-codex/gpt-5.6-terra"],
    },
  ]);
});

test("cancelling the source picker writes nothing", async () => {
  setRoutes({});
  const before = readFileSync(join(agentDir, "ha.json"), "utf8");
  const { run, notices } = harness([undefined]);

  await run();

  assert.equal(readFileSync(join(agentDir, "ha.json"), "utf8"), before);
  assert.deepEqual(notices, []);
});

test("replacing a model updates every fallback and copies its own route after confirmation", async () => {
  setRoutes({
    "openai-codex/gpt-5.6-sol": ["anthropic/claude-opus-5"],
    "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-sol"],
  });
  const { run, confirmationPrompts, prompts } = harness(
    [replaceModel, "openai-codex/gpt-5.6-sol", "openai-codex/gpt-5.6-terra"],
    models,
    [true],
  );

  await run();

  assert.deepEqual(routes(), {
    "openai-codex/gpt-5.6-sol": ["anthropic/claude-opus-5"],
    "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-terra"],
    "openai-codex/gpt-5.6-terra": ["anthropic/claude-opus-5"],
  });
  assert.equal(confirmationPrompts.length, 1);
  assert.match(confirmationPrompts[0]!, /~ anthropic\/claude-opus-5 → openai-codex\/gpt-5\.6-terra/);
  assert.match(confirmationPrompts[0]!, /\+ openai-codex\/gpt-5\.6-terra → anthropic\/claude-opus-5/);
  assert.match(prompts.at(-1)!, /^HA: routes\nReplaced openai-codex\/gpt-5\.6-sol with openai-codex\/gpt-5\.6-terra:/);
});

for (const [step, choices] of [
  ["old model", [replaceModel, undefined]],
  ["new model", [replaceModel, "openai-codex/gpt-5.6-sol", undefined]],
  ["confirmation", [replaceModel, "openai-codex/gpt-5.6-sol", "openai-codex/gpt-5.6-terra"]],
] as [string, (string | undefined)[]][]) {
  test(`cancelling a replacement at the ${step} leaves configuration unchanged`, async () => {
    setRoutes({ "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-sol"] });
    const before = readFileSync(join(agentDir, "ha.json"), "utf8");
    const { run, notices } = harness(choices, models, [false]);

    await run();

    assert.equal(readFileSync(join(agentDir, "ha.json"), "utf8"), before);
    assert.deepEqual(notices, []);
  });
}

test("a replacement that changes nothing is reported without asking for confirmation", async () => {
  setRoutes({
    "openai-codex/gpt-5.6-sol": ["anthropic/claude-opus-5"],
    "openai-codex/gpt-5.6-terra": ["anthropic/claude-opus-5"],
  });
  const { run, confirmationPrompts, prompts } = harness(
    [replaceModel, "openai-codex/gpt-5.6-sol", "openai-codex/gpt-5.6-terra"],
  );

  await run();

  assert.deepEqual(confirmationPrompts, []);
  assert.match(prompts.at(-1)!, /^HA: routes\nNothing to change/);
});

/** Run a confirmed model replacement from a/old to a/new and return the saved routes and the preview. */
async function replaceOldWithNew(initial: Record<string, string[]>) {
  setRoutes(initial);
  const { run, confirmationPrompts } = harness([replaceModel, "a/old", "a/new"], models, [true]);
  await run();
  return { saved: routes(), preview: confirmationPrompts[0] ?? "" };
}

test("a replacement keeps the new model's existing route and says so", async () => {
  const { saved, preview } = await replaceOldWithNew({
    "a/old": ["b/x"],
    "a/new": ["b/y"],
    "b/x": ["b/y", "a/old"],
  });

  assert.deepEqual(saved, { "a/old": ["b/x"], "a/new": ["b/y"], "b/x": ["b/y", "a/new"] });
  assert.match(preview, /a\/new keeps its existing route/);
});

test("a replacement never repeats a model in a chain", async () => {
  const { saved } = await replaceOldWithNew({ "b/x": ["a/old", "b/y", "a/new"] });

  assert.deepEqual(saved, { "b/x": ["a/new", "b/y"] });
});

test("a replacement never makes a model its own fallback", async () => {
  const { saved } = await replaceOldWithNew({ "a/new": ["a/old", "b/x"] });

  assert.deepEqual(saved, { "a/new": ["b/x"] });
});

test("a route left without fallbacks is removed and shown in the preview", async () => {
  const { saved, preview } = await replaceOldWithNew({ "a/old": ["a/new"], "a/new": ["a/old"] });

  assert.deepEqual(saved, { "a/old": ["a/new"] });
  assert.match(preview, /- a\/new → a\/old/);
});

test("a new model that only fell back to the old one inherits the old route", async () => {
  const { saved } = await replaceOldWithNew({ "a/old": ["b/x"], "a/new": ["a/old"] });

  assert.deepEqual(saved, { "a/old": ["b/x"], "a/new": ["b/x"] });
});

test("deleting a model removes it from longer chains and deletes routes that depend only on it", async () => {
  setRoutes({
    "a/old": ["b/x"],
    "b/x": ["b/y", "a/old", "c/z"],
    "b/y": ["a/old"],
    "c/z": ["b/x"],
  });
  const { run, confirmationPrompts, prompts } = harness([deleteModel, "a/old"], models, [true]);

  await run();

  assert.deepEqual(routes(), { "b/x": ["b/y", "c/z"], "c/z": ["b/x"] });
  assert.equal(confirmationPrompts.length, 1);
  assert.match(confirmationPrompts[0]!, /- a\/old → b\/x\n~ b\/x → b\/y → c\/z\n- b\/y → a\/old$/);
  assert.match(prompts.at(-1)!, /^HA: routes\nDeleted a\/old from every route:/);
});

for (const [step, choices] of [
  ["model", [deleteModel, undefined]],
  ["confirmation", [deleteModel, "openai-codex/gpt-5.6-sol"]],
] as [string, (string | undefined)[]][]) {
  test(`cancelling a model deletion at the ${step} leaves configuration unchanged`, async () => {
    setRoutes({ "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-sol"] });
    const before = readFileSync(join(agentDir, "ha.json"), "utf8");
    const { run, notices } = harness(choices, models, [false]);

    await run();

    assert.equal(readFileSync(join(agentDir, "ha.json"), "utf8"), before);
    assert.deepEqual(notices, []);
  });
}

/** Run /ha with the given grid and picker choices. */
async function edit(initial: Record<string, string[]>, choices: Choice[], confirmations: boolean[] = []) {
  setRoutes(initial);
  const { run, prompts, confirmationPrompts } = harness([...choices], models, confirmations);
  await run();
  return { saved: routes(), screens: prompts, confirmationPrompts };
}

test("/ha opens the route grid and shows mirrored routes on a single row", async () => {
  const { screens } = await edit({ "a/one": ["b/two"], "c/three": ["b/two", "a/one"], "b/two": ["a/one"] }, []);

  assert.equal(screens[0], `HA: routes\na/one ↔ b/two\nc/three → b/two → a/one\n${ACTIONS}`);
});

test("replacing a highlighted fallback saves at once and shows what it was", async () => {
  const { saved, screens } = await edit({ "a/one": ["b/two", "b/x"] }, [fallback("a/one"), "c/new"]);

  assert.deepEqual(saved, { "a/one": ["c/new", "b/x"] });
  assert.match(screens[1]!, /^HA: replace fallback 1 of a\/one\nCurrent: b\/two\n/);
  assert.equal(screens[2], `HA: routes\nSaved: a/one → c/new → b/x (was → b/two → b/x)\na/one → c/new → b/x\n${ACTIONS}`);
});

test("a fallback can be added", async () => {
  const { saved } = await edit({ "a/one": ["b/two"] }, [add("a/one"), "c/new"]);

  assert.deepEqual(saved, { "a/one": ["b/two", "c/new"] });
});

test("a fallback can be removed only while others remain", async () => {
  const { saved, screens } = await edit({ "a/one": ["b/two", "b/x"] }, [
    fallback("a/one"),
    "✕ Remove fallback",
    fallback("a/one"),
  ]);

  assert.deepEqual(saved, { "a/one": ["b/x"] });
  assert.match(screens[1]!, /✕ Remove fallback/);
  assert.doesNotMatch(screens[3]!, /✕ Remove fallback/);
});

test("fallbacks can be reordered", async () => {
  const { saved, screens } = await edit({ "a/one": ["b/x", "b/y", "b/z"] }, [
    fallback("a/one", 2),
    "↑ Move up",
    fallback("a/one", 0),
    "↓ Move down",
  ]);

  assert.deepEqual(saved, { "a/one": ["b/z", "b/x", "b/y"] });
  assert.doesNotMatch(screens[1]!, /↓ Move down/);
  assert.doesNotMatch(screens[3]!, /↑ Move up/);
});

test("deleting a route asks for confirmation first", async () => {
  const initial = { "a/one": ["b/two", "b/x"], "c/three": ["b/two"] };

  const declined = await edit(initial, [remove("a/one")], [false]);
  assert.deepEqual(declined.saved, initial);
  assert.deepEqual(declined.confirmationPrompts, ["Delete route: This will be deleted:\n\n- a/one → b/two → b/x"]);

  const accepted = await edit(initial, [remove("a/one")], [true]);
  assert.deepEqual(accepted.saved, { "c/three": ["b/two"] });
  assert.match(accepted.screens[1]!, /Deleted: a\/one → b\/two → b\/x/);
});

test("deleting a mirrored row deletes both of its routes, listing them first", async () => {
  const { saved, confirmationPrompts } = await edit(
    { "a/one": ["b/two"], "b/two": ["a/one"], "c/three": ["b/two"] },
    [remove("a/one")],
    [true],
  );

  assert.match(confirmationPrompts[0]!, /- a\/one → b\/two\n- b\/two → a\/one$/);
  assert.deepEqual(saved, { "c/three": ["b/two"] });
});

test("deleting the last route leaves the grid open to add another", async () => {
  const { saved, screens } = await edit({ "a/one": ["b/two"] }, [remove("a/one")], [true]);

  assert.deepEqual(saved, {});
  assert.equal(screens[1], `HA: routes\nDeleted: a/one → b/two\nadd-route`);
});

test("mirroring a route adds the opposite one, and turning it off removes it", async () => {
  const on = await edit({ "a/one": ["b/two"] }, [mirror("a/one")]);
  assert.deepEqual(on.saved, { "a/one": ["b/two"], "b/two": ["a/one"] });
  assert.deepEqual(on.confirmationPrompts, []);
  assert.match(on.screens[1]!, /\na\/one ↔ b\/two\n/);

  const off = await edit(on.saved, [mirror("a/one")]);
  assert.deepEqual(off.saved, { "a/one": ["b/two"] });
});

test("mirroring asks before overwriting the other model's route", async () => {
  const initial = { "a/one": ["b/two"], "b/two": ["c/three"] };

  const declined = await edit(initial, [mirror("a/one")], [false]);
  assert.deepEqual(declined.saved, initial);
  assert.match(declined.confirmationPrompts[0]!, /- b\/two → c\/three\n\+ b\/two → a\/one/);

  const accepted = await edit(initial, [mirror("a/one")], [true]);
  assert.deepEqual(accepted.saved, { "a/one": ["b/two"], "b/two": ["a/one"] });
});

test("replacing one side of a mirrored route keeps it mirrored and the old model covered", async () => {
  const { saved } = await edit({ "a/one": ["b/two"], "b/two": ["a/one"] }, [fallback("a/one"), "c/new"]);

  assert.deepEqual(saved, { "a/one": ["c/new"], "b/two": ["a/one"], "c/new": ["a/one"] });
});

test("replacing one side of a mirrored route never overwrites the new model's route", async () => {
  const { saved } = await edit(
    { "a/one": ["b/two"], "b/two": ["a/one"], "c/new": ["d/x"] },
    [fallback("a/one"), "c/new"],
  );

  assert.deepEqual(saved, { "a/one": ["c/new"], "b/two": ["a/one"], "c/new": ["d/x"] });
});

test("arrows move between fallbacks and controls, and between routes", () => {
  const rows = routeRows({ "a/one": ["b/two"], "b/two": ["a/one"], "c/three": ["b/x", "b/y"], "d/four": ["b/x"] });
  const [pair, chain, single] = rows as [RouteRow, RouteRow, RouteRow];
  const walk = (from: RouteRow["cells"][number], ...steps: ("up" | "down" | "left" | "right")[]) =>
    steps.reduce((cell, step) => moveRouteFocus(rows, cell, step), from);

  // Either side of a mirrored pair is the fallback of the other one.
  assert.deepEqual(pair.cells.slice(0, 2).map((cell) => cell.source), ["b/two", "a/one"]);
  assert.deepEqual(walk(chain.cells[0]!, "right"), fallback("c/three", 1));
  assert.deepEqual(walk(chain.cells[0]!, "right", "right"), add("c/three"));
  assert.deepEqual(walk(chain.cells[0]!, "left"), chain.cells[0]);
  assert.deepEqual(walk(pair.cells[1]!, "down"), fallback("c/three", 0));
  assert.deepEqual(walk(chain.cells[1]!, "down"), fallback("d/four", 0));
  assert.deepEqual(walk(chain.cells[0]!, "right", "right", "right"), remove("c/three"));
  assert.deepEqual(walk(mirror("a/one") as never, "right"), remove("a/one"));
  // "Add route" is the last row, one step up from the first.
  assert.deepEqual(walk(single.cells[0]!, "down"), addRoute);
  assert.deepEqual(walk(pair.cells[1]!, "up"), addRoute);
  assert.deepEqual(walk(addRoute as never, "right", "right"), deleteModel);
  assert.deepEqual(walk(addRoute as never, "up"), fallback("d/four", 0));
  assert.deepEqual(walk(mirror("d/four") as never, "down", "down"), fallback("a/one", 0));
  // Only one-to-one routes can be mirrored.
  assert.deepEqual(rows.map((row) => row.cells.some((cell) => cell.kind === "mirror")), [true, false, true, false]);
});

const OPUS = "anthropic/claude-opus-5";
const SOL = "openai-codex/gpt-5.6-sol";
const TERRA = "openai-codex/gpt-5.6-terra";
const GRID = "HA: routes";

// Each list of choices ends with esc on every remaining screen, down to the grid, which closes.
for (const [name, choices, screens] of [
  ["the grid", [], [GRID]],
  ["add route", [addRoute, TERRA, SOL], [
    GRID,
    "HA: model to fail over from",
    `HA: fallback 1 for ${TERRA}`,
    `HA: fallback 2 for ${TERRA}`,
    `HA: fallback 1 for ${TERRA}`,
    "HA: model to fail over from",
    GRID,
  ]],
  ["edit", [fallback(OPUS)], [
    GRID,
    `HA: replace fallback 1 of ${OPUS}`,
    GRID,
  ]],
  ["replace model, after declining", [replaceModel, SOL, TERRA], [
    GRID,
    "HA: model to replace",
    `HA: replacement for ${SOL}`,
    `HA: replacement for ${SOL}`,
    "HA: model to replace",
    GRID,
  ]],
  ["delete route, after declining", [remove(OPUS)], [GRID, GRID]],
  ["delete model, after declining", [deleteModel, SOL], [
    GRID,
    "HA: model to delete from routes",
    "HA: model to delete from routes",
    GRID,
  ]],
] as [string, Choice[], string[]][]) {
  test(`esc goes back one screen at a time from ${name}`, async () => {
    setRoutes({ [OPUS]: [SOL] });
    const { run, prompts } = harness(choices);

    await run();

    assert.deepEqual(prompts.map((prompt) => prompt.split("\n")[0]), screens);
    assert.deepEqual(routes(), { [OPUS]: [SOL] });
  });
}

test("adding a route for a model that already has one points at the existing route", async () => {
  setRoutes({ [OPUS]: [SOL] });
  const { run, prompts } = harness([addRoute, OPUS, add(OPUS), TERRA]);

  await run();

  assert.equal(prompts[2], `HA: routes\n${OPUS} already has a route.\n${OPUS} → ${SOL}\n${ACTIONS}`);
  assert.deepEqual(routes(), { [OPUS]: [SOL, TERRA] });
});

test("/ha with arguments saves the route without opening the grid", async () => {
  setRoutes({ "a/one": ["b/old"] });
  const { run, prompts } = harness([]);
  await run("a/one b/two c/three");
  assert.deepEqual(routes(), { "a/one": ["b/two", "c/three"] });
  assert.deepEqual(prompts, []);
});

test("/ha with no fallback points to the new command without changing routes", async () => {
  setRoutes({ "a/one": ["b/two"] });
  const { run, notices } = harness([]);
  await run("a/one");
  assert.match(notices[0]!, /Usage: \/ha </);
  assert.deepEqual(routes(), { "a/one": ["b/two"] });
});

test("/ha gives every model its own consistent color in the grid", async () => {
  setRoutes({ "a/one": ["b/two"], "c/three": ["b/two"], "d/four": ["a/one"] });

  const { run, formatModel } = harness([]);
  await run();
  const output = ["a/one", "b/two", "c/three", "b/two", "d/four", "a/one"].map(formatModel).join(" ");

  const colors = new Map<string, Set<string>>();
  for (const [, color, model] of output.matchAll(/\x1b\[38;5;(\d+)m([^\x1b]+)\x1b\[39m/g)) {
    colors.set(model!, (colors.get(model!) ?? new Set()).add(color!));
  }
  assert.deepEqual([...colors.keys()].sort(), ["a/one", "b/two", "c/three", "d/four"]);
  assert.ok([...colors.values()].every((used) => used.size === 1));
  assert.equal(new Set([...colors.values()].flatMap((used) => [...used])).size, 4);
});
