import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyError,
  listRouteCandidates,
  listRoutedModels,
  migrateConfig,
  selectRouteModel,
} from "../extensions/ha-core.ts";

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

test("route selects the configured fallback model", () => {
  const models = [
    { provider: "anthropic", id: "claude-sonnet-5" },
    { provider: "openai-codex", id: "gpt-5.6-terra" },
  ];
  const registry = {
    find: (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id),
  };

  const next = selectRouteModel(
    ["openai-codex/gpt-5.6-terra"],
    registry,
    () => false,
  );

  assert.deepEqual(next, { provider: "openai-codex", id: "gpt-5.6-terra" });
});

test("Anthropic extra-usage exhaustion is classified as quota", () => {
  assert.equal(
    classifyError("You're out of extra usage. Add more at claude.ai/settings/usage and keep going."),
    "quota",
  );
});

test("route candidates are sorted, unique, and exclude already-picked models", () => {
  const models = [
    { provider: "openai-codex", id: "gpt-5.6-sol" },
    { provider: "anthropic", id: "claude-opus-5" },
    { provider: "openai-codex", id: "gpt-5.6-sol" },
    { provider: "anthropic", id: "claude-haiku-4-5" },
  ];

  assert.deepEqual(listRouteCandidates(models, ["anthropic/claude-opus-5"]), [
    "anthropic/claude-haiku-4-5",
    "openai-codex/gpt-5.6-sol",
  ]);
});

test("OpenAI usage-policy refusal is classified as policy", () => {
  assert.equal(
    classifyError("Invalid prompt: your prompt was flagged as potentially violating our usage policy. Please try again with a different prompt: https://platform.openai.com/docs/guides/reasoning#advice-on-prompting"),
    "policy",
  );
  assert.equal(classifyError("Your Prompt Was FLAGGED as potentially violating our USAGE POLICY"), "policy");
});

test("routed models include sources and fallbacks once", () => {
  assert.deepEqual(listRoutedModels({ "b/x": ["a/old"], "a/old": ["b/x", "c/z"] }), ["a/old", "b/x", "c/z"]);
});
