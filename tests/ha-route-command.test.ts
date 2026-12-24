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
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "./model-picker.ts" ? { url: pickerStub, shortCircuit: true } : next(specifier, context),
});

const agentDir = mkdtempSync(join(tmpdir(), "ha-route-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

import type { PickerView } from "../extensions/model-picker.ts";

const { default: extension, pickerViews } = await import("../extensions/index.ts");

const models = [
  { provider: "anthropic", id: "claude-opus-5" },
  { provider: "openai-codex", id: "gpt-5.6-sol" },
  { provider: "openai-codex", id: "gpt-5.6-terra" },
];

function harness(choices: (string | undefined)[], available = models, confirmations: boolean[] = []) {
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
  const ctx = {
    scopedModels,
    modelRegistry: {
      getAvailable: () => available,
      find: (provider: string, id: string) =>
        models.find((model) => model.provider === provider && model.id === id),
    },
    ui: {
      async custom(factory: () => Promise<{ title: string; views: PickerView[] }>) {
        const { title, views } = await factory();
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
  const show = async (mode: "tui" | "rpc") => {
    await handlers.get("ha")!("", { ...ctx, mode });
    return notices.at(-1)!;
  };
  return { show, run: () => handlers.get("ha-route")!("", ctx), prompts, notices, confirmationPrompts };
}

const setRoutes = (routes: Record<string, string[]>) => writeFileSync(
  join(agentDir, "ha.json"),
  JSON.stringify({ routes }),
);
const routes = () => JSON.parse(readFileSync(join(agentDir, "ha.json"), "utf8")).routes;

test("/ha-route without arguments saves the picked chain", async () => {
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
  assert.equal(prompts.length, 3);
});

test("save choice ends the chain early", async () => {
  setRoutes({ "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-terra"] });
  const { run } = harness([
    "Create route",
    "openai-codex/gpt-5.6-sol",
    "anthropic/claude-opus-5",
    "✓ Save route",
  ]);

  await run();

  assert.deepEqual(routes()["openai-codex/gpt-5.6-sol"], ["anthropic/claude-opus-5"]);
});

test("an existing route can be selected and edited", async () => {
  setRoutes({ "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-sol"] });
  const { run } = harness([
    "Edit route",
    "anthropic/claude-opus-5",
    "openai-codex/gpt-5.6-sol",
    "openai-codex/gpt-5.6-terra",
    "+ Add fallback",
    "openai-codex/gpt-5.6-sol",
    "✓ Save route",
  ]);

  await run();

  assert.deepEqual(routes()["anthropic/claude-opus-5"], [
    "openai-codex/gpt-5.6-terra",
    "openai-codex/gpt-5.6-sol",
  ]);
});

test("an existing route can be deleted after confirmation", async () => {
  setRoutes({
    "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-sol"],
    "openai-codex/gpt-5.6-sol": ["anthropic/claude-opus-5"],
  });
  const { run, confirmationPrompts } = harness(
    ["Delete route", "anthropic/claude-opus-5"],
    models,
    [true],
  );

  await run();

  assert.deepEqual(routes(), {
    "openai-codex/gpt-5.6-sol": ["anthropic/claude-opus-5"],
  });
  assert.deepEqual(confirmationPrompts, ["Delete route: Delete 'anthropic/claude-opus-5 → openai-codex/gpt-5.6-sol'?"]);
});

test("cancelling route deletion leaves configuration unchanged", async () => {
  setRoutes({ "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-sol"] });
  const before = readFileSync(join(agentDir, "ha.json"), "utf8");
  const { run } = harness(["Delete route", "anthropic/claude-opus-5"], models, [false]);

  await run();

  assert.equal(readFileSync(join(agentDir, "ha.json"), "utf8"), before);
});

test("cancelling edit leaves configuration unchanged", async () => {
  setRoutes({ "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-sol"] });
  const before = readFileSync(join(agentDir, "ha.json"), "utf8");
  const { run } = harness(["Edit route", "anthropic/claude-opus-5", undefined]);

  await run();

  assert.equal(readFileSync(join(agentDir, "ha.json"), "utf8"), before);
});

test("cancelling the route action leaves configuration unchanged", async () => {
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
  const { run, confirmationPrompts, notices } = harness(
    ["Replace model", "openai-codex/gpt-5.6-sol", "openai-codex/gpt-5.6-terra"],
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
  assert.equal(notices.length, 1);
});

for (const [step, choices] of [
  ["old model", ["Replace model", undefined]],
  ["new model", ["Replace model", "openai-codex/gpt-5.6-sol", undefined]],
  ["confirmation", ["Replace model", "openai-codex/gpt-5.6-sol", "openai-codex/gpt-5.6-terra"]],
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
  const { run, confirmationPrompts, notices } = harness(
    ["Replace model", "openai-codex/gpt-5.6-sol", "openai-codex/gpt-5.6-terra"],
  );

  await run();

  assert.deepEqual(confirmationPrompts, []);
  assert.equal(notices.length, 1);
});

/** Run a confirmed "Replace model" from a/old to a/new and return the saved routes and the preview. */
async function replaceOldWithNew(initial: Record<string, string[]>) {
  setRoutes(initial);
  const { run, confirmationPrompts } = harness(["Replace model", "a/old", "a/new"], models, [true]);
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
  const { run, confirmationPrompts, notices } = harness(["Delete model", "a/old"], models, [true]);

  await run();

  assert.deepEqual(routes(), { "b/x": ["b/y", "c/z"], "c/z": ["b/x"] });
  assert.equal(confirmationPrompts.length, 1);
  assert.match(confirmationPrompts[0]!, /- a\/old → b\/x\n~ b\/x → b\/y → c\/z\n- b\/y → a\/old$/);
  assert.equal(notices.length, 1);
});

for (const [step, choices] of [
  ["model", ["Delete model", undefined]],
  ["confirmation", ["Delete model", "openai-codex/gpt-5.6-sol"]],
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

for (const action of ["Edit route", "Delete route"]) {
  test(`${action} lists each route with its whole chain`, async () => {
    setRoutes({
      "openai-codex/gpt-5.6-sol": ["anthropic/claude-opus-5"],
      "anthropic/claude-opus-5": ["openai-codex/gpt-5.6-sol", "openai-codex/gpt-5.6-terra"],
    });
    const { run, prompts } = harness([action, undefined]);

    await run();

    assert.deepEqual(prompts[1]!.split("\n").slice(1), [
      "anthropic/claude-opus-5  → openai-codex/gpt-5.6-sol → openai-codex/gpt-5.6-terra",
      "openai-codex/gpt-5.6-sol → anthropic/claude-opus-5",
    ]);
  });
}

/** Run "Edit route" on the opus route with the given edit choices. */
async function editOpusRoute(targets: string[], choices: (string | undefined)[]) {
  setRoutes({ "anthropic/claude-opus-5": targets });
  const { run, prompts } = harness(["Edit route", "anthropic/claude-opus-5", ...choices]);
  await run();
  return { saved: routes()["anthropic/claude-opus-5"], screens: prompts.slice(2) };
}

test("editing shows the current chain, the model being replaced, and the result before saving", async () => {
  const { saved, screens } = await editOpusRoute(["openai-codex/gpt-5.6-sol", "b/x"], [
    "openai-codex/gpt-5.6-sol",
    "openai-codex/gpt-5.6-terra",
    "✓ Save route",
  ]);

  assert.deepEqual(saved, ["openai-codex/gpt-5.6-terra", "b/x"]);
  assert.equal(screens.length, 3);
  assert.match(screens[0]!, /Current: anthropic\/claude-opus-5 → openai-codex\/gpt-5\.6-sol → b\/x/);
  assert.match(screens[0]!, /1\. openai-codex\/gpt-5\.6-sol\n2\. b\/x/);
  assert.doesNotMatch(screens[0]!, /Save route/);
  assert.match(screens[1]!, /Current: openai-codex\/gpt-5\.6-sol/);
  assert.match(screens[2]!, /Current: anthropic\/claude-opus-5 → openai-codex\/gpt-5\.6-sol → b\/x/);
  assert.match(screens[2]!, /New: +anthropic\/claude-opus-5 → openai-codex\/gpt-5\.6-terra → b\/x/);
});

test("a fallback can be removed only while others remain", async () => {
  const { saved, screens } = await editOpusRoute(["openai-codex/gpt-5.6-sol", "b/x"], [
    "openai-codex/gpt-5.6-sol",
    "✕ Remove fallback",
    "b/x",
    undefined,
    "✓ Save route",
  ]);

  assert.deepEqual(saved, ["b/x"]);
  assert.match(screens[1]!, /✕ Remove fallback/);
  assert.doesNotMatch(screens[3]!, /✕ Remove fallback/);
});

test("fallbacks can be reordered", async () => {
  const { saved, screens } = await editOpusRoute(["b/x", "b/y", "b/z"], [
    "b/z",
    "↑ Move up",
    "b/x",
    "↓ Move down",
    "✓ Save route",
  ]);

  assert.deepEqual(saved, ["b/z", "b/x", "b/y"]);
  assert.doesNotMatch(screens[1]!, /↓ Move down/);
  assert.doesNotMatch(screens[3]!, /↑ Move up/);
});

test("leaving the editor discards the changes", async () => {
  const { saved } = await editOpusRoute(["b/x"], ["b/x", "openai-codex/gpt-5.6-terra", undefined]);

  assert.deepEqual(saved, ["b/x"]);
});

const OPUS = "anthropic/claude-opus-5";
const SOL = "openai-codex/gpt-5.6-sol";
const TERRA = "openai-codex/gpt-5.6-terra";
const MENU = "HA: route action";

// Each list of choices ends with esc on every remaining screen, down to the menu, which closes.
for (const [name, choices, screens] of [
  ["the menu", [], [MENU]],
  ["create", ["Create route", TERRA, SOL], [
    MENU,
    "HA: model to fail over from",
    `HA: fallback 1 for ${TERRA}`,
    `HA: fallback 2 for ${TERRA}`,
    `HA: fallback 1 for ${TERRA}`,
    "HA: model to fail over from",
    MENU,
  ]],
  ["edit", ["Edit route", OPUS, SOL], [
    MENU,
    "HA: route to edit",
    "HA: edit route",
    `HA: replace fallback 1 of ${OPUS}`,
    "HA: edit route",
    "HA: route to edit",
    MENU,
  ]],
  ["replace model, after declining", ["Replace model", SOL, TERRA], [
    MENU,
    "HA: model to replace",
    `HA: replacement for ${SOL}`,
    `HA: replacement for ${SOL}`,
    "HA: model to replace",
    MENU,
  ]],
  ["delete route, after declining", ["Delete route", OPUS], [MENU, "HA: route to delete", "HA: route to delete", MENU]],
  ["delete model, after declining", ["Delete model", SOL], [
    MENU,
    "HA: model to delete from routes",
    "HA: model to delete from routes",
    MENU,
  ]],
] as [string, string[], string[]][]) {
  test(`esc goes back one screen at a time from ${name}`, async () => {
    setRoutes({ [OPUS]: [SOL] });
    const { run, prompts } = harness(choices);

    await run();

    assert.deepEqual(prompts.map((prompt) => prompt.split("\n")[0]), screens);
    assert.deepEqual(routes(), { [OPUS]: [SOL] });
  });
}

test("creating a route for a model that already has one edits the existing route", async () => {
  setRoutes({ [OPUS]: [SOL] });
  const { run, prompts } = harness(["Create route", OPUS, "+ Add fallback", TERRA, "✓ Save route"]);

  await run();

  assert.match(prompts[2]!, /^HA: edit route\nThis model already has a route\.\nCurrent: anthropic\/claude-opus-5 → openai-codex\/gpt-5\.6-sol/);
  assert.deepEqual(routes(), { [OPUS]: [SOL, TERRA] });
});

test("/ha summarizes two mirrored routes on one line", async () => {
  setRoutes({
    "a/one": ["b/two"],
    "c/three": ["b/two"],
    "b/two": ["a/one"],
    "d/four": ["e/five", "a/one"],
    "e/five": ["d/four"],
  });

  assert.equal(await harness([]).show("rpc"), [
    "- a/one ↔ b/two",
    "- c/three → b/two",
    "- d/four → e/five → a/one",
    "- e/five → d/four",
  ].join("\n"));
});

test("/ha gives every model its own color in the terminal, the same on every line", async () => {
  setRoutes({ "a/one": ["b/two"], "c/three": ["b/two"], "d/four": ["a/one"] });

  const output = await harness([]).show("tui");

  const colors = new Map<string, Set<string>>();
  for (const [, color, model] of output.matchAll(/\x1b\[38;5;(\d+)m([^\x1b]+)\x1b\[39m/g)) {
    colors.set(model!, (colors.get(model!) ?? new Set()).add(color!));
  }
  assert.deepEqual([...colors.keys()].sort(), ["a/one", "b/two", "c/three", "d/four"]);
  assert.ok([...colors.values()].every((used) => used.size === 1));
  assert.equal(new Set([...colors.values()].flatMap((used) => [...used])).size, 4);
});
