import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const agentDir = mkdtempSync(join(tmpdir(), "ha-route-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const extension = (await import("../extensions/index.ts")).default;

const models = [
  { provider: "anthropic", id: "claude-opus-5" },
  { provider: "openai-codex", id: "gpt-5.6-sol" },
  { provider: "openai-codex", id: "gpt-5.6-terra" },
];

function harness(choices: (string | undefined)[]) {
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
    modelRegistry: {
      getAvailable: () => models,
      getAll: () => models,
      find: (provider: string, id: string) =>
        models.find((model) => model.provider === provider && model.id === id),
    },
    ui: {
      async select(title: string) {
        prompts.push(title);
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

test("/ha-route without arguments saves the selected chain", async () => {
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
  assert.deepEqual(prompts, [
    "HA: model to fail over from",
    "HA: fallback 1 for anthropic/claude-opus-5",
    "HA: fallback 2 for anthropic/claude-opus-5",
  ]);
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

test("cancelling the source selector writes nothing", async () => {
  const before = readFileSync(join(agentDir, "ha.json"), "utf8");
  const { run, notices } = harness([undefined]);

  await run();

  assert.equal(readFileSync(join(agentDir, "ha.json"), "utf8"), before);
  assert.deepEqual(notices, []);
});
