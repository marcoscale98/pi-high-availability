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
  assert.deepEqual(retried, ["continue"]);
});

test("policy refusal follows the route and respects the per-turn retry limit", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-ha-agent-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  writeFileSync(join(agentDir, "ha.json"), JSON.stringify({
    routes: { "openai/gpt-6.2-sol": ["anthropic/claude-opus-5-5"] },
    errorHandling: { quotaErrorAction: "next_provider", capacityErrorAction: "stop", maxRetriesPerTurn: 1 },
  }));

  const events = new Map<string, Function>();
  const selected: unknown[] = [];
  const retried: unknown[] = [];
  const notifications: string[] = [];
  const models = [
    { provider: "openai", id: "gpt-6.2-sol" },
    { provider: "anthropic", id: "claude-opus-5-5" },
  ];
  const pi = {
    on(name: string, handler: Function) { events.set(name, handler); },
    registerCommand() {},
    appendEntry() {},
    async setModel(model: unknown) { selected.push(model); return true; },
    sendUserMessage(content: unknown) { retried.push(content); },
  };
  const { default: extension } = await import(`../extensions/index.ts?policy=${Date.now()}`);
  extension(pi as never);

  const ctx = {
    model: models[0],
    modelRegistry: {
      find: (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id),
      getAll: () => models,
    },
    sessionManager: { getEntries: () => [], getBranch: () => [] },
    ui: { notify(message: string) { notifications.push(message); } },
  };
  const refusal = { message: { role: "assistant", errorMessage: "Invalid prompt: your prompt was flagged as potentially violating our usage policy. Please try again with a different prompt: https://platform.openai.com/docs/guides/reasoning#advice-on-prompting" } };

  await events.get("session_start")?.({}, ctx);
  await events.get("turn_start")?.({}, ctx);
  await events.get("turn_end")?.(refusal, ctx);
  assert.deepEqual(selected, [models[1]]);
  assert.deepEqual(retried, ["continue"]);

  await events.get("turn_start")?.({}, ctx);
  await events.get("turn_end")?.(refusal, ctx);
  assert.deepEqual(selected, [models[1]]);
  assert.deepEqual(retried, ["continue"]);
  assert.ok(notifications.some((message) => message.includes("1 retries reached")));
});

test("a retry-after response controls the provider cooldown", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-ha-agent-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const configPath = join(agentDir, "ha.json");
  writeFileSync(configPath, JSON.stringify({
    defaultCooldownMs: 900_000,
    routes: {
      "anthropic/claude-sonnet-5": ["openai-codex/gpt-5.6-terra"],
    },
  }));

  const events = new Map<string, Function>();
  const entries: unknown[] = [];
  const models = [
    { provider: "anthropic", id: "claude-sonnet-5" },
    { provider: "openai-codex", id: "gpt-5.6-terra" },
  ];
  const pi = {
    on(name: string, handler: Function) { events.set(name, handler); },
    registerCommand() {},
    appendEntry(_type: string, data: unknown) { entries.push(data); },
    async setModel() { return true; },
    sendUserMessage() {},
  };
  const { default: extension } = await import(`../extensions/index.ts?retry-after=${Date.now()}`);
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
  await events.get("after_provider_response")?.({ status: 429, headers: { "retry-after": "120" } }, ctx);
  await events.get("turn_end")?.({ message: { role: "assistant", errorMessage: "429 rate limit" } }, ctx);

  assert.equal(
    (entries.at(-1) as { exhausted: Record<string, { cooldownMs: number }> }).exhausted["provider:anthropic"].cooldownMs,
    120_000,
  );
});

test("the configured cooldown applies without retry-after", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-ha-agent-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  writeFileSync(join(agentDir, "ha.json"), JSON.stringify({
    defaultCooldownMs: 900_000,
    routes: { "anthropic/claude-sonnet-5": ["openai-codex/gpt-5.6-terra"] },
  }));

  const events = new Map<string, Function>();
  const entries: unknown[] = [];
  const models = [
    { provider: "anthropic", id: "claude-sonnet-5" },
    { provider: "openai-codex", id: "gpt-5.6-terra" },
  ];
  const pi = {
    on(name: string, handler: Function) { events.set(name, handler); },
    registerCommand() {},
    appendEntry(_type: string, data: unknown) { entries.push(data); },
    async setModel() { return true; },
    sendUserMessage() {},
  };
  const { default: extension } = await import(`../extensions/index.ts?fallback=${Date.now()}`);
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

  assert.equal(
    (entries.at(-1) as { exhausted: Record<string, { cooldownMs: number }> }).exhausted["provider:anthropic"].cooldownMs,
    900_000,
  );
});

test("a retry-after response controls a capacity failover cooldown", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-ha-agent-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  writeFileSync(join(agentDir, "ha.json"), JSON.stringify({
    defaultCooldownMs: 900_000,
    routes: { "anthropic/claude-sonnet-5": ["openai-codex/gpt-5.6-terra"] },
  }));

  const events = new Map<string, Function>();
  const entries: unknown[] = [];
  const models = [
    { provider: "anthropic", id: "claude-sonnet-5" },
    { provider: "openai-codex", id: "gpt-5.6-terra" },
  ];
  const pi = {
    on(name: string, handler: Function) { events.set(name, handler); },
    registerCommand() {},
    appendEntry(_type: string, data: unknown) { entries.push(data); },
    async setModel() { return true; },
    sendUserMessage() {},
  };
  const { default: extension } = await import(`../extensions/index.ts?capacity=${Date.now()}`);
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
  await events.get("after_provider_response")?.({ status: 503, headers: { "retry-after": "120" } }, ctx);
  await events.get("turn_end")?.({ message: { role: "assistant", errorMessage: "503 service temporarily unavailable" } }, ctx);

  assert.equal(
    (entries.at(-1) as { exhausted: Record<string, { cooldownMs: number }> }).exhausted["provider:anthropic"].cooldownMs,
    120_000,
  );
});
