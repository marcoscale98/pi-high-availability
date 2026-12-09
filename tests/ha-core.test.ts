import assert from "node:assert/strict";
import test from "node:test";

import { classifyError, listRouteCandidates, migrateConfig, selectRouteModel } from "../extensions/ha-core.ts";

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

test("provider policy refusal is classified as quota", () => {
  assert.equal(
    classifyError("Invalid prompt: your prompt was flagged as potentially violating our usage policy. Please try again with a different prompt: https://platform.openai.com/docs/guides/reasoning#advice-on-prompting"),
    "quota",
  );
});

test("policy refusal phrases are case-insensitive and independently recognised", () => {
  assert.equal(classifyError("FLAGGED AS POTENTIALLY VIOLATING"), "quota");
  assert.equal(classifyError("INVALID PROMPT: see our USAGE POLICY"), "quota");
});

test("unrelated prompt and request errors remain unclassified", () => {
  for (const message of ["prompt is too long", "invalid prompt", "400 bad request"]) {
    assert.equal(classifyError(message), null);
  }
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
