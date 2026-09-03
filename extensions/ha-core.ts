export type ErrorAction = "stop" | "retry" | "next_provider";

export interface HaGroupEntry {
  id: string;
  cooldownMs?: number;
}

export interface HaGroup {
  name: string;
  entries: HaGroupEntry[];
}

export interface HaConfig {
  groups: Record<string, HaGroup>;
  defaultGroup?: string;
  defaultCooldownMs?: number;
  errorHandling?: {
    capacityErrorAction?: ErrorAction;
    quotaErrorAction?: ErrorAction;
    retryTimeoutMs?: number;
    maxRetriesPerTurn?: number;
  };
}

export interface ExhaustionEntry {
  exhaustedAt: number;
  cooldownMs: number;
}

export interface ModelRef {
  provider: string;
  id: string;
}

export function migrateConfig(value: unknown): { config: HaConfig; changed: boolean } {
  const legacy = (value && typeof value === "object" ? value : {}) as HaConfig & {
    credentials?: unknown;
    errorHandling?: HaConfig["errorHandling"] & {
      capacityErrorAction?: ErrorAction | "next_key_then_provider";
      quotaErrorAction?: ErrorAction | "next_key_then_provider";
    };
  };
  const { credentials: _credentials, ...config } = legacy;
  const capacityLegacy = config.errorHandling?.capacityErrorAction === "next_key_then_provider";
  const quotaLegacy = config.errorHandling?.quotaErrorAction === "next_key_then_provider";

  if (capacityLegacy || quotaLegacy) {
    config.errorHandling = {
      ...config.errorHandling,
      capacityErrorAction: capacityLegacy ? "next_provider" : config.errorHandling?.capacityErrorAction,
      quotaErrorAction: quotaLegacy ? "next_provider" : config.errorHandling?.quotaErrorAction,
    } as HaConfig["errorHandling"];
  }

  config.groups ??= {};
  return { config, changed: "credentials" in legacy || capacityLegacy || quotaLegacy };
}

export function classifyError(errorMessage: string): "capacity" | "quota" | "auth" | null {
  const message = errorMessage.toLowerCase();
  if (
    message.includes("no capacity") ||
    message.includes("engine overloaded") ||
    message.includes("overloaded_error") ||
    /\b503\b/.test(message) ||
    message.includes("service temporarily unavailable")
  ) return "capacity";

  if (
    /\b429\b/.test(message) ||
    message.includes("quota") ||
    message.includes("rate limit") ||
    message.includes("rate_limit") ||
    message.includes("usage limit") ||
    message.includes("out of extra usage") ||
    message.includes("resource_exhausted") ||
    message.includes("too many requests")
  ) return "quota";

  if (
    /\b401\b/.test(message) ||
    message.includes("no api key") ||
    message.includes("invalid api key") ||
    message.includes("invalid_api_key") ||
    message.includes("authentication_error") ||
    message.includes("unauthorized")
  ) return "auth";

  return null;
}

export function getProviderExhaustionKey(provider: string): string {
  return `provider:${provider}`;
}

export function isExhausted(
  exhausted: Map<string, ExhaustionEntry>,
  key: string,
  now = Date.now(),
): boolean {
  const entry = exhausted.get(key);
  return !!entry && now - entry.exhaustedAt < entry.cooldownMs;
}

export function markExhausted(
  exhausted: Map<string, ExhaustionEntry>,
  key: string,
  cooldownMs: number,
  now = Date.now(),
): void {
  exhausted.set(key, { exhaustedAt: now, cooldownMs });
}

export function countActiveExhausted(
  exhausted: Map<string, ExhaustionEntry>,
  now = Date.now(),
): number {
  let count = 0;
  for (const [key, entry] of exhausted) {
    if (now - entry.exhaustedAt < entry.cooldownMs) count++;
    else exhausted.delete(key);
  }
  return count;
}

export function getCurrentGroupEntry(
  group: HaGroup,
  model?: ModelRef | null,
): { entry: HaGroupEntry | undefined; index: number } {
  if (!model) return { entry: undefined, index: -1 };
  const id = `${model.provider}/${model.id}`;
  const index = group.entries.findIndex((entry) => entry.id === id || entry.id === model.provider);
  return { entry: group.entries[index], index };
}

export function resolveGroupEntryModel<T extends ModelRef>(
  entryId: string,
  registry: { find: (provider: string, modelId: string) => T | undefined; getAll: () => T[] },
): T | undefined {
  const slash = entryId.indexOf("/");
  if (slash < 0) return registry.getAll().find((model) => model.provider === entryId);
  return registry.find(entryId.slice(0, slash), entryId.slice(slash + 1));
}

export function selectNextModel<T extends ModelRef>(
  group: HaGroup,
  current: ModelRef,
  registry: { find: (provider: string, modelId: string) => T | undefined; getAll: () => T[] },
  isProviderExhausted: (provider: string) => boolean,
): T | undefined {
  const { index } = getCurrentGroupEntry(group, current);

  for (let offset = 1; offset <= group.entries.length; offset++) {
    const entry = group.entries[(index + offset) % group.entries.length];
    const model = resolveGroupEntryModel(entry.id, registry);
    if (model && model.provider !== current.provider && !isProviderExhausted(model.provider)) return model;
  }

  return undefined;
}
