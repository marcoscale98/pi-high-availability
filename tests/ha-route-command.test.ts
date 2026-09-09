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
