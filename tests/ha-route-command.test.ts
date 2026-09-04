import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const agentDir = mkdtempSync(join(tmpdir(), "ha-route-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const { default: extension, offerableModels } = await import("../extensions/index.ts");

const models = [
  { provider: "anthropic", id: "claude-opus-5" },
  { provider: "openai-codex", id: "gpt-5.6-sol" },
  { provider: "openai-codex", id: "gpt-5.6-terra" },
];

function harness(choices: (string | undefined)[], available = models) {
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
  const ctx = {
    scopedModels,
    modelRegistry: {
      getAvailable: () => available,
      hasConfiguredAuth: () => true,
      find: (provider: string, id: string) =>
        models.find((model) => model.provider === provider && model.id === id),
    },
    ui: {
      // The real picker renders a TUI component; the handler only needs its resolved choice.
      async custom() {
        prompts.push("picker");
        return choices.shift();
      },
      notify(message: string) {
        notices.push(message);
      },
    },
  };
  return { run: () => handlers.get("ha-route")!("", ctx), prompts, notices };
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

test("models without configured auth are never offered", async () => {
  const before = readFileSync(join(agentDir, "ha.json"), "utf8");
  const { run, prompts, notices } = harness(["anthropic/claude-opus-5"], [models[0]!]);

  await run();

  assert.deepEqual(prompts, []);
  assert.equal(notices.length, 1);
  assert.equal(readFileSync(join(agentDir, "ha.json"), "utf8"), before);
});

test("the session model scope wins over the full available catalogue", () => {
  const ctx = {
    scopedModels: [{ model: models[1]! }, { model: models[2]! }],
    modelRegistry: { getAvailable: () => models, hasConfiguredAuth: () => true },
  };

  assert.deepEqual(offerableModels(ctx as never), [models[1], models[2]]);
});

test("without a model scope, only models with configured auth are offered", () => {
  const ctx = {
    scopedModels: [],
    modelRegistry: {
      getAvailable: () => models,
      hasConfiguredAuth: (model: (typeof models)[number]) => model.provider === "anthropic",
    },
  };

  assert.deepEqual(offerableModels(ctx as never), [models[0]]);
});

test("cancelling the source picker writes nothing", async () => {
  const before = readFileSync(join(agentDir, "ha.json"), "utf8");
  const { run, notices } = harness([undefined]);

  await run();

  assert.equal(readFileSync(join(agentDir, "ha.json"), "utf8"), before);
  assert.deepEqual(notices, []);
});
