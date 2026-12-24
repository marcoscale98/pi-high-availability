export type ErrorAction = "stop" | "retry" | "next_provider";

export interface HaConfig {
  routes: Record<string, string[]>;
  defaultCooldownMs?: number;
  errorHandling?: {
    capacityErrorAction?: ErrorAction;
    quotaErrorAction?: ErrorAction;
    policyErrorAction?: ErrorAction;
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
    groups?: unknown;
    defaultGroup?: unknown;
    errorHandling?: HaConfig["errorHandling"] & {
      capacityErrorAction?: ErrorAction | "next_key_then_provider";
      quotaErrorAction?: ErrorAction | "next_key_then_provider";
    };
  };
  const {
    credentials: _credentials,
    groups: _groups,
    defaultGroup: _defaultGroup,
    ...config
  } = legacy;
  const capacityLegacy = config.errorHandling?.capacityErrorAction === "next_key_then_provider";
  const quotaLegacy = config.errorHandling?.quotaErrorAction === "next_key_then_provider";

  if (capacityLegacy || quotaLegacy) {
    config.errorHandling = {
      ...config.errorHandling,
      capacityErrorAction: capacityLegacy ? "next_provider" : config.errorHandling?.capacityErrorAction,
      quotaErrorAction: quotaLegacy ? "next_provider" : config.errorHandling?.quotaErrorAction,
    } as HaConfig["errorHandling"];
  }

  config.routes ??= {};
  return {
    config,
    changed:
      "credentials" in legacy ||
      "groups" in legacy ||
      "defaultGroup" in legacy ||
      capacityLegacy ||
      quotaLegacy,
  };
}

export function classifyError(errorMessage: string): "capacity" | "quota" | "policy" | "auth" | null {
  const message = errorMessage.toLowerCase();
  if (
    message.includes("no capacity") ||
    message.includes("engine overloaded") ||
    message.includes("overloaded_error") ||
    /\b503\b/.test(message) ||
    message.includes("service temporarily unavailable")
  ) return "capacity";

  if (message.includes("flagged as potentially violating our usage policy")) return "policy";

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

export function resolveModelId<T extends ModelRef>(
  modelId: string,
  registry: { find: (provider: string, modelId: string) => T | undefined },
): T | undefined {
  const slash = modelId.indexOf("/");
  if (slash < 0) return undefined;
  return registry.find(modelId.slice(0, slash), modelId.slice(slash + 1));
}

export function listRouteCandidates(models: ModelRef[], exclude: string[] = []): string[] {
  const skip = new Set(exclude);
  const ids = new Set(
    models.map((model) => `${model.provider}/${model.id}`).filter((id) => !skip.has(id)),
  );
  return [...ids].sort();
}

export function selectRouteModel<T extends ModelRef>(
  route: string[],
  registry: { find: (provider: string, modelId: string) => T | undefined },
  isProviderExhausted: (provider: string) => boolean,
): T | undefined {
  for (const modelId of route) {
    const model = resolveModelId(modelId, registry);
    if (model && !isProviderExhausted(model.provider)) return model;
  }
  return undefined;
}

/** Every model mentioned by the routes, as source or fallback, including ones no longer available. */
export function listRoutedModels(routes: Record<string, string[]>): string[] {
  return [...new Set(Object.entries(routes).flatMap(([source, targets]) => [source, ...targets]))].sort();
}

/**
 * Replace a model wherever it is a fallback. Its own route is kept and copied to the new model,
 * unless the new model already has one. Chains never repeat a model or fall back to their source;
 * a chain left empty is removed.
 */
export function replaceRoutedModel(
  routes: Record<string, string[]>,
  oldModel: string,
  newModel: string,
): Record<string, string[]> {
  const next: Record<string, string[]> = {};
  for (const [source, targets] of Object.entries(routes)) {
    if (source === oldModel || !targets.includes(oldModel)) {
      next[source] = targets;
      continue;
    }
    const replaced = targets.map((target) => (target === oldModel ? newModel : target));
    const chain = [...new Set(replaced)].filter((target) => target !== source);
    if (chain.length > 0) next[source] = chain;
  }

  const inherited = (routes[oldModel] ?? []).filter((target) => target !== newModel && target !== oldModel);
  if (!next[newModel] && inherited.length > 0) next[newModel] = inherited;
  return next;
}

/** Whether two routes point only at each other. */
export function isMirrored(routes: Record<string, string[]>, source: string): boolean {
  const targets = routes[source] ?? [];
  const back = routes[targets[0]!] ?? [];
  return targets.length === 1 && targets[0] !== source && back.length === 1 && back[0] === source;
}

/** Changed routes only: `~` updated, `+` added, `-` removed. */
export function describeRouteChanges(before: Record<string, string[]>, after: Record<string, string[]>): string[] {
  const lines: string[] = [];
  for (const source of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const previous = before[source]?.join(" → ");
    const current = after[source]?.join(" → ");
    if (previous === current) continue;
    const marker = previous === undefined ? "+" : current === undefined ? "-" : "~";
    lines.push(`${marker} ${source} → ${current ?? previous}`);
  }
  return lines;
}

/** Routes in display order; two single-fallback routes pointing at each other become one mirrored entry. */
export function summarizeRoutes(routes: Record<string, string[]>): { models: string[]; mirrored: boolean }[] {
  const shown = new Set<string>();
  const summary: { models: string[]; mirrored: boolean }[] = [];
  for (const [source, targets] of Object.entries(routes)) {
    if (shown.has(source)) continue;
    const mirrored = isMirrored(routes, source);
    if (mirrored) shown.add(targets[0]!);
    summary.push({ models: [source, ...targets], mirrored });
  }
  return summary;
}
