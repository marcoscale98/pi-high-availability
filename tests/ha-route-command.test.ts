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

function harness(
  choices: (string | undefined)[],
  available = models,
  initialRoutes: Record<string, string[]> = {},
  confirmation = true,
  hooks: { onPrompt?: (count: number) => void; onConfirm?: () => void } = {},
) {
  writeFileSync(join(agentDir, "ha.json"), JSON.stringify({ routes: initialRoutes }));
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
  const confirmations: string[] = [];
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
        hooks.onPrompt?.(prompts.length);
        return choices.shift();
      },
      async confirm(title: string, message: string) {
        confirmations.push(`${title}: ${message}`);
        hooks.onConfirm?.();
        return confirmation;
      },
      notify(message: string) {
        notices.push(message);
      },
    },
  };
  return { run: () => handlers.get("ha-route")!("", ctx), prompts, notices, confirmations };
}

const routes = () => JSON.parse(readFileSync(join(agentDir, "ha.json"), "utf8")).routes;

test("/ha-route without arguments saves the picked chain", async () => {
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
  const { run } = harness([
    "openai-codex/gpt-5.6-sol",
    "anthropic/claude-opus-5",
    "✓ Save route",
  ]);

  await run();

  assert.deepEqual(routes()["openai-codex/gpt-5.6-sol"], ["anthropic/claude-opus-5"]);
});

test("existing routes can be edited interactively", async () => {
  const source = "anthropic/claude-opus-5";
  const oldFallback = "openai-codex/gpt-5.6-sol";
  const newFallback = "openai-codex/gpt-5.6-terra";
  const { run, prompts } = harness(
    ["Edit route", source, newFallback, "✓ Save route"],
    models,
    { [source]: [oldFallback] },
  );

  await run();

  assert.deepEqual(routes()[source], [newFallback]);
  assert.equal(routes()["Edit route"], undefined);
  assert.equal(prompts.length, 4);
});

test("interactive editing preserves routes added during picking", async () => {
  const source = "anthropic/claude-opus-5";
  const otherSource = "openai-codex/gpt-5.6-sol";
  const oldFallback = "openai-codex/gpt-5.6-terra";
  const newFallback = "openai-codex/gpt-5.6-sol";
  const { run } = harness(
    ["Edit route", source, newFallback, "✓ Save route"],
    models,
    { [source]: [oldFallback] },
    true,
    {
      onPrompt: (count) => {
        if (count === 3) writeFileSync(join(agentDir, "ha.json"), JSON.stringify({
          routes: { [source]: [oldFallback], [otherSource]: [source] },
        }));
      },
    },
  );

  await run();

  assert.deepEqual(routes(), { [source]: [newFallback], [otherSource]: [source] });
});

test("an existing route can branch into interactive creation", async () => {
  const existingSource = "anthropic/claude-opus-5";
  const newSource = "openai-codex/gpt-5.6-sol";
  const fallback = "openai-codex/gpt-5.6-terra";
  const { run } = harness(
    ["Create route", newSource, fallback, "✓ Save route"],
    models,
    { [existingSource]: [fallback] },
  );

  await run();

  assert.deepEqual(routes()[newSource], [fallback]);
  assert.deepEqual(routes()[existingSource], [fallback]);
});

test("cancelling the interactive edit-route picker leaves the route unchanged", async () => {
  const source = "anthropic/claude-opus-5";
  const fallback = "openai-codex/gpt-5.6-sol";
  const { run, prompts, notices } = harness(
    ["Edit route", undefined],
    models,
    { [source]: [fallback] },
  );

  await run();

  assert.deepEqual(routes()[source], [fallback]);
  assert.equal(prompts.length, 2);
  assert.deepEqual(notices, []);
});

test("cancelling the interactive delete-route picker leaves the route unchanged", async () => {
  const source = "anthropic/claude-opus-5";
  const fallback = "openai-codex/gpt-5.6-sol";
  const { run, prompts, notices, confirmations } = harness(
    ["Delete route", undefined],
    models,
    { [source]: [fallback] },
  );

  await run();

  assert.deepEqual(routes()[source], [fallback]);
  assert.equal(prompts.length, 2);
  assert.deepEqual(confirmations, []);
  assert.deepEqual(notices, []);
});

test("existing routes can be deleted after confirmation", async () => {
  const source = "anthropic/claude-opus-5";
  const { run, prompts, notices, confirmations } = harness(
    ["Delete route", source],
    models,
    { [source]: ["openai-codex/gpt-5.6-sol"] },
  );

  await run();

  assert.equal(routes()[source], undefined);
  assert.equal(prompts.length, 2);
  assert.deepEqual(confirmations, [`Delete route: Delete '${source}'?`]);
  assert.deepEqual(notices, [`[HA] Route '${source}' deleted.`]);
});

test("interactive deletion preserves routes added during confirmation", async () => {
  const source = "anthropic/claude-opus-5";
  const otherSource = "openai-codex/gpt-5.6-sol";
  const fallback = "openai-codex/gpt-5.6-terra";
  const { run } = harness(
    ["Delete route", source],
    models,
    { [source]: [fallback] },
    true,
    {
      onConfirm: () => writeFileSync(join(agentDir, "ha.json"), JSON.stringify({
        routes: { [source]: [fallback], [otherSource]: [source] },
      })),
    },
  );

  await run();

  assert.deepEqual(routes(), { [otherSource]: [source] });
});

test("cancelling interactive deletion leaves the route unchanged", async () => {
  const source = "anthropic/claude-opus-5";
  const fallback = "openai-codex/gpt-5.6-sol";
  const { run, notices } = harness(
    ["Delete route", source],
    models,
    { [source]: [fallback] },
    false,
  );

  await run();

  assert.deepEqual(routes()[source], [fallback]);
  assert.deepEqual(notices, []);
});

test("cancelling the interactive action picker leaves routes unchanged", async () => {
  const source = "anthropic/claude-opus-5";
  const fallback = "openai-codex/gpt-5.6-sol";
  const { run, prompts, notices } = harness([undefined], models, { [source]: [fallback] });

  await run();

  assert.deepEqual(routes()[source], [fallback]);
  assert.equal(prompts.length, 1);
  assert.deepEqual(notices, []);
});

test("a single logged-in model cannot form a route", async () => {
  const { run, prompts, notices } = harness(["anthropic/claude-opus-5"], [models[0]!]);
  const before = readFileSync(join(agentDir, "ha.json"), "utf8");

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
  const { run, notices } = harness([undefined]);
  const before = readFileSync(join(agentDir, "ha.json"), "utf8");

  await run();

  assert.equal(readFileSync(join(agentDir, "ha.json"), "utf8"), before);
  assert.deepEqual(notices, []);
});
