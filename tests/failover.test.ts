import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("legacy credentials are removed and quota failure follows the model route without touching auth", async () => {
  process.env.HOME = mkdtempSync(join(tmpdir(), "pi-ha-home-"));
  const agentDir = mkdtempSync(join(tmpdir(), "pi-ha-agent-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  mkdirSync(agentDir, { recursive: true });
  const authPath = join(agentDir, "auth.json");
  const configPath = join(agentDir, "ha.json");
  writeFileSync(authPath, '{"anthropic":{"type":"oauth","access":"keep-me"}}');
  writeFileSync(configPath, JSON.stringify({
    routes: {
      "anthropic/claude-sonnet-5": ["openai-codex/gpt-5.6-terra"],
    },
    credentials: { anthropic: { primary: { access: "remove-me" } } },
  }));

  const events = new Map<string, Function>();
  const commands: string[] = [];
  const selected: unknown[] = [];
  const retried: unknown[] = [];
  const models = [
    { provider: "anthropic", id: "claude-sonnet-5" },
    { provider: "openai-codex", id: "gpt-5.6-terra" },
  ];
  const pi = {
    on(name: string, handler: Function) { events.set(name, handler); },
    registerCommand(name: string) { commands.push(name); },
    appendEntry() {},
    async setModel(model: unknown) { selected.push(model); return true; },
    sendUserMessage(content: unknown) { retried.push(content); },
  };
  const { default: extension } = await import(`../extensions/index.ts?home=${Date.now()}`);
  extension(pi as never);

  const ctx = {
    model: models[0],
    modelRegistry: {
      find: (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id),
      getAll: () => models,
    },
    sessionManager: {
      getEntries: () => [],
      getBranch: () => [{ type: "message", message: { role: "user", content: "try again" } }],
    },
    ui: { notify() {} },
  };

  await events.get("session_start")?.({}, ctx);
  await events.get("turn_end")?.({ message: { role: "assistant", errorMessage: "429 rate limit" } }, ctx);

  assert.deepEqual(commands, ["ha", "ha-route", "ha-route-delete"]);
  assert.equal("credentials" in JSON.parse(readFileSync(configPath, "utf8")), false);
  assert.equal(readFileSync(authPath, "utf8"), '{"anthropic":{"type":"oauth","access":"keep-me"}}');
  assert.deepEqual(selected, [models[1]]);
  assert.deepEqual(retried, ["try again"]);
});
