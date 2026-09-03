import assert from "node:assert/strict";
import test from "node:test";

import { classifyError, migrateConfig, selectNextModel } from "../extensions/ha-core.ts";

test("legacy credential vault is removed from configuration", () => {
  const legacy = {
    groups: {
      default: {
        name: "default",
        entries: [{ id: "anthropic/claude-sonnet-4-5" }],
      },
    },
    credentials: {
      anthropic: {
        primary: { type: "oauth", access: "secret" },
        "backup-1": { type: "oauth", access: "secret" },
      },
    },
    errorHandling: {
      quotaErrorAction: "next_key_then_provider",
    },
  };

  const { config, changed } = migrateConfig(legacy);

  assert.equal(changed, true);
  assert.equal("credentials" in config, false);
  assert.equal(config.errorHandling?.quotaErrorAction, "next_provider");
});

test("provider failover skips the current provider and selects the next available one", () => {
  const models = [
    { provider: "anthropic", id: "claude-opus-4-6" },
    { provider: "openai-codex", id: "gpt-5.4" },
  ];
  const registry = {
    find: (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id),
    getAll: () => models,
  };

  const next = selectNextModel(
    {
      name: "default",
      entries: [
        { id: "anthropic/claude-sonnet-4-5" },
        { id: "anthropic/claude-opus-4-6" },
        { id: "openai-codex/gpt-5.4" },
      ],
    },
    { provider: "anthropic", id: "claude-sonnet-4-5" },
    registry,
    () => false,
  );

  assert.deepEqual(next, { provider: "openai-codex", id: "gpt-5.4" });
});

test("Anthropic extra-usage exhaustion is classified as quota", () => {
  assert.equal(
    classifyError("You're out of extra usage. Add more at claude.ai/settings/usage and keep going."),
    "quota",
  );
});
