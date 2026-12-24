import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const agentDir = mkdtempSync(join(tmpdir(), "ha-route-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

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
      // The real picker renders a TUI component; the handler only needs its resolved choice.
      async custom() {
        prompts.push("picker");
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
  return { run: () => handlers.get("ha-route")!("", ctx), prompts, notices, confirmationPrompts };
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
    "openai-codex/gpt-5.6-terra",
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
  assert.deepEqual(confirmationPrompts, ["Delete route: Delete 'anthropic/claude-opus-5'?"]);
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
