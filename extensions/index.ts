import type { ExtensionAPI, ExtensionContext, SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import type { CustomEntry } from "@earendil-works/pi-coding-agent";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  classifyError,
  describeRouteChanges,
  getProviderExhaustionKey,
  isExhausted,
  markExhausted,
  listRouteCandidates,
  listRoutedModels,
  migrateConfig,
  replaceRoutedModel,
  resolveModelId,
  selectRouteModel,
  type ErrorAction,
  type ExhaustionEntry,
  type HaConfig,
} from "./ha-core.ts";
import type { PickerView } from "./model-picker.ts";

interface HaStateData {
  exhausted?: Record<string, ExhaustionEntry>;
}

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
const CONFIG_PATH = join(AGENT_DIR, "ha.json");
const state = {
  exhausted: new Map<string, ExhaustionEntry>(),
  retryAfterMs: new Map<string, number>(),
  retriesThisTurn: 0,
  retrying: false,
};
let config: HaConfig | null = null;
let lastPersisted = "";

function saveConfig(next: HaConfig): void {
  mkdirSync(dirname(CONFIG_PATH), { recursive: true });
  const temporary = `${CONFIG_PATH}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(temporary, CONFIG_PATH);
  config = next;
}

function loadConfig(): HaConfig | null {
  try {
    const { config: loaded, changed } = migrateConfig(JSON.parse(readFileSync(CONFIG_PATH, "utf8")));
    try { chmodSync(CONFIG_PATH, 0o600); } catch {}
    if (changed) saveConfig(loaded);
    config = loaded;
    return loaded;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") console.error(`[HA] Failed to load ${CONFIG_PATH}:`, error);
    config = null;
    return null;
  }
}

function parseRetryAfterMs(headers: Record<string, string>): number | undefined {
  const value = Object.entries(headers).find(([name]) => name.toLowerCase() === "retry-after")?.[1];
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const retryAt = Date.parse(value);
  return Number.isNaN(retryAt) ? undefined : Math.max(0, retryAt - Date.now());
}

function routeHint(ctx?: ExtensionContext): string {
  const current = ctx?.model ? `${ctx.model.provider}/${ctx.model.id}` : "<source-provider/model-id>";
  return [
    "Run /ha-route with no arguments to pick the models from a list.",
    "Usage: /ha-route <source-provider/model-id> <fallback-provider/model-id> [...]",
    `Example: /ha-route ${current} <fallback-provider/model-id>`,
  ].join("\n");
}

const SAVE_CHOICE = "✓ Save route";
const CREATE_ROUTE_CHOICE = "Create route";
const EDIT_ROUTE_CHOICE = "Edit route";
const DELETE_ROUTE_CHOICE = "Delete route";
const REPLACE_MODEL_CHOICE = "Replace model";
const DELETE_MODEL_CHOICE = "Delete model";

/**
 * Show the filterable model picker. The TUI component is imported inside the factory so this
 * module stays loadable (and testable) without the interactive UI packages.
 */
function pickModel(ctx: ExtensionContext, title: string, views: PickerView[]): Promise<string | undefined> {
  return ctx.ui.custom<string | undefined>(async (tui, theme, keybindings, done) => {
    const { ModelPickerComponent } = await import("./model-picker.ts");
    return new ModelPickerComponent(tui, theme, keybindings, views, title, done);
  });
}

/**
 * Picker views, switchable with tab: the session model scope first when one is configured
 * (same set as `/scoped-models`), then every model of a logged-in provider.
 */
export function pickerViews(ctx: ExtensionContext, exclude: string[] = [], extra: string[] = []): PickerView[] {
  const scoped = listRouteCandidates(ctx.scopedModels.map((scoped) => scoped.model), exclude);
  const views = scoped.length > 0 ? [{ label: "scoped models", options: scoped }] : [];
  views.push({ label: "all logged-in models", options: listRouteCandidates(ctx.modelRegistry.getAvailable(), exclude) });
  return views.map((view) => ({ ...view, options: [...extra, ...view.options] }));
}

/** Pick one or more fallbacks for a selected source model. */
async function pickFallbacks(ctx: ExtensionContext, source: string): Promise<string[] | undefined> {
  const targets: string[] = [];
  for (;;) {
    const exclude = [source, ...targets];
    if (listRouteCandidates(ctx.modelRegistry.getAvailable(), exclude).length === 0) break;
    const choice = await pickModel(
      ctx,
      `HA: fallback ${targets.length + 1} for ${source}`,
      pickerViews(ctx, exclude, targets.length > 0 ? [SAVE_CHOICE] : []),
    );
    if (!choice) return undefined;
    if (choice === SAVE_CHOICE) break;
    targets.push(choice);
  }
  return targets.length > 0 ? targets : undefined;
}

/** Interactive `/ha-route`: pick the source model, then one or more fallbacks in order. */
async function pickRoute(ctx: ExtensionContext): Promise<string[] | undefined> {
  const loggedIn = listRouteCandidates(ctx.modelRegistry.getAvailable());
  if (loggedIn.length < 2) {
    ctx.ui.notify(routeHint(ctx), "warning");
    return undefined;
  }

  const source = await pickModel(ctx, "HA: model to fail over from", pickerViews(ctx));
  if (!source) return undefined;

  const targets = await pickFallbacks(ctx, source);
  return targets ? [source, ...targets] : undefined;
}

async function pickConfiguredRoute(ctx: ExtensionContext, routes: Record<string, string[]>): Promise<string | undefined> {
  return pickModel(ctx, "HA: route", [{ label: "configured routes", options: Object.keys(routes).sort() }]);
}

function pickRoutedModel(ctx: ExtensionContext, title: string, routes: Record<string, string[]>): Promise<string | undefined> {
  return pickModel(ctx, title, [{ label: "models in routes", options: listRoutedModels(routes) }]);
}

/** Swap one model for another across every route, after previewing the changes. */
async function replaceModel(ctx: ExtensionContext, loaded: HaConfig): Promise<void> {
  const { routes } = loaded;
  const oldModel = await pickRoutedModel(ctx, "HA: model to replace", routes);
  if (!oldModel) return;
  const newModel = await pickModel(ctx, `HA: replacement for ${oldModel}`, pickerViews(ctx, [oldModel]));
  if (!newModel) return;

  const next = replaceRoutedModel(routes, oldModel, newModel);
  const changes = describeRouteChanges(routes, next);
  if (changes.length === 0) {
    ctx.ui.notify(`[HA] Nothing to change: no route falls back to ${oldModel} and ${newModel} already has its own route.`, "info");
    return;
  }

  const preview = [`${oldModel} ⇒ ${newModel}`, "", ...changes];
  if (routes[oldModel] && routes[newModel] && next[newModel] === routes[newModel]) {
    preview.push("", `${newModel} keeps its existing route.`);
  }
  if (!await ctx.ui.confirm("Replace model", preview.join("\n"))) return;
  saveConfig({ ...loaded, routes: next });
  ctx.ui.notify(`[HA] Replaced ${oldModel} with ${newModel}:\n${changes.join("\n")}`, "info");
}

/**
 * Remove a model from every chain, after previewing the changes. Its own route is deleted, and so
 * is any route it was the only fallback of.
 */
async function deleteModel(ctx: ExtensionContext, loaded: HaConfig): Promise<void> {
  const { routes } = loaded;
  const model = await pickRoutedModel(ctx, "HA: model to delete from routes", routes);
  if (!model) return;

  const next = Object.fromEntries(
    Object.entries(routes)
      .filter(([source]) => source !== model)
      .map(([source, targets]) => [source, targets.filter((target) => target !== model)] as const)
      .filter(([, targets]) => targets.length > 0),
  );
  const changes = describeRouteChanges(routes, next).join("\n");
  if (!await ctx.ui.confirm("Delete model", `Delete ${model} from every route?\n\n${changes}`)) return;
  saveConfig({ ...loaded, routes: next });
  ctx.ui.notify(`[HA] Deleted ${model} from every route:\n${changes}`, "info");
}

export default function extension(pi: ExtensionAPI): void {
  const persistState = () => {
    const data: HaStateData = { exhausted: Object.fromEntries(state.exhausted) };
    const serialized = JSON.stringify(data);
    if (serialized !== lastPersisted) {
      lastPersisted = serialized;
      pi.appendEntry("ha-state", data);
    }
  };

  pi.on("session_start", (_event, ctx) => {
    loadConfig();
    const entry = ctx.sessionManager.getEntries().findLast(
      (candidate) => candidate.type === "custom" && candidate.customType === "ha-state",
    ) as CustomEntry<HaStateData> | undefined;
    state.exhausted = new Map(
      Object.entries(entry?.data.exhausted ?? {}).filter(([key]) => key.startsWith("provider:")),
    );
    lastPersisted = JSON.stringify({ exhausted: Object.fromEntries(state.exhausted) });
  });

  pi.registerCommand("ha", {
    description: "Show model failover routes",
    handler: async (_args, ctx) => {
      const loaded = loadConfig();
      if (!loaded) {
        ctx.ui.notify(`${routeHint(ctx)}\n\nConfig: ${CONFIG_PATH}`, "warning");
        return;
      }

      const routes = Object.entries(loaded.routes);
      if (routes.length === 0) {
        ctx.ui.notify(routeHint(ctx), "warning");
        return;
      }

      const lines = routes.map(([source, targets]) => {
        const provider = source.slice(0, source.indexOf("/"));
        const marker = isExhausted(state.exhausted, getProviderExhaustionKey(provider)) ? "⛔" : "-";
        return `${marker} ${source} → ${targets.join(" → ")}`;
      });
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });

  pi.registerCommand("ha-route", {
    description: "Create, edit, or delete model failover routes, or replace or delete a model across all of them",
    handler: async (args, ctx) => {
      const words = args.trim().split(/\s+/).filter(Boolean);
      let picked: string[] | undefined;
      if (words.length > 0) {
        picked = words;
      } else {
        const existing = loadConfig();
        const routes = existing?.routes ?? {};
        if (Object.keys(routes).length === 0) {
          picked = await pickRoute(ctx);
        } else {
          const action = await pickModel(ctx, "HA: route action", [{
            label: "actions",
            options: [CREATE_ROUTE_CHOICE, EDIT_ROUTE_CHOICE, REPLACE_MODEL_CHOICE, DELETE_ROUTE_CHOICE, DELETE_MODEL_CHOICE],
          }]);
          if (!action) return;
          if (action === REPLACE_MODEL_CHOICE) return replaceModel(ctx, existing!);
          if (action === DELETE_MODEL_CHOICE) return deleteModel(ctx, existing!);
          if (action === CREATE_ROUTE_CHOICE) {
            picked = await pickRoute(ctx);
          } else {
            const source = await pickConfiguredRoute(ctx, routes);
            if (!source) return;
            if (action === DELETE_ROUTE_CHOICE) {
              if (!await ctx.ui.confirm("Delete route", `Delete '${source}'?`)) return;
              delete routes[source];
              saveConfig(existing!);
              ctx.ui.notify(`[HA] Route '${source}' deleted.`, "info");
              return;
            }
            const targets = await pickFallbacks(ctx, source);
            picked = targets ? [source, ...targets] : undefined;
          }
        }
      }
      if (!picked) return;

      const [source, ...targets] = picked;
      if (!source || targets.length === 0) {
        ctx.ui.notify(routeHint(ctx), "warning");
        return;
      }

      const loaded = loadConfig() ?? { routes: {}, defaultCooldownMs: 3_600_000 };
      for (const id of [source, ...targets]) {
        if (!resolveModelId(id, ctx.modelRegistry)) {
          ctx.ui.notify(`[HA] Model '${id}' not found. Copy its exact ID from /model.`, "warning");
        }
      }
      loaded.routes[source] = targets;
      saveConfig(loaded);
      ctx.ui.notify(`[HA] Route set: ${source} → ${targets.join(" → ")}`, "info");
    },
  });

  pi.on("turn_start", () => {
    if (!state.retrying) state.retriesThisTurn = 0;
    state.retrying = false;
  });

  pi.on("after_provider_response", (event, ctx) => {
    if (event.status < 400 || !ctx.model) return;
    const retryAfterMs = parseRetryAfterMs(event.headers);
    if (retryAfterMs !== undefined) {
      state.retryAfterMs.set(getProviderExhaustionKey(ctx.model.provider), retryAfterMs);
    }
  });

  pi.on("turn_end", async (event, ctx) => {
    const loaded = config ?? loadConfig();
    if (!loaded || event.message.role !== "assistant" || !ctx.model) return;

    const failedProvider = ctx.model.provider;
    const failedProviderKey = getProviderExhaustionKey(failedProvider);
    const retryAfterMs = state.retryAfterMs.get(failedProviderKey);
    state.retryAfterMs.delete(failedProviderKey);
    const errorType = classifyError(event.message.errorMessage ?? "");
    if (!errorType) return;

    const source = `${ctx.model.provider}/${ctx.model.id}`;
    const route = loaded.routes[source];
    if (!route?.length) {
      ctx.ui.notify(`[HA] No fallback route configured for ${source}.`, "warning");
      return;
    }

    const handling = loaded.errorHandling ?? {};
    const action: ErrorAction = errorType === "capacity"
      ? handling.capacityErrorAction ?? "next_provider"
      : errorType === "policy"
        ? handling.policyErrorAction ?? "next_provider"
        : handling.quotaErrorAction ?? "next_provider";
    const label = errorType === "policy" ? "usage-policy refusal" : `${errorType} error`;
    if (action === "stop") return;

    const maxRetries = handling.maxRetriesPerTurn ?? 3;
    if (state.retriesThisTurn >= maxRetries) {
      ctx.ui.notify(`[HA] Circuit breaker: ${maxRetries} retries reached.`, "error");
      state.retriesThisTurn = 0;
      return;
    }
    state.retriesThisTurn++;

    const retry = () => {
      const lastUser = ctx.sessionManager.getBranch().findLast(
        (entry): entry is SessionMessageEntry => entry.type === "message" && entry.message.role === "user",
      );
      if (!lastUser || lastUser.message.role !== "user") return;
      state.retrying = true;
      pi.sendUserMessage(lastUser.message.content, { deliverAs: "steer" });
    };

    const continueAfterFailover = () => {
      state.retrying = true;
      pi.sendUserMessage("continue", { deliverAs: "steer" });
    };

    if (action === "retry") {
      const delay = handling.retryTimeoutMs ?? 300_000;
      ctx.ui.notify(`[HA] ${label}; retrying in ${Math.round(delay / 1000)}s.`, "warning");
      setTimeout(retry, delay);
      return;
    }

    const cooldown = retryAfterMs ?? loaded.defaultCooldownMs ?? 3_600_000;
    markExhausted(state.exhausted, failedProviderKey, cooldown);

    while (true) {
      const next = selectRouteModel(
        route,
        ctx.modelRegistry,
        (provider) => isExhausted(state.exhausted, getProviderExhaustionKey(provider)),
      );
      if (!next) break;
      if (await pi.setModel(next)) {
        ctx.ui.notify(`[HA] ${errorType === "policy" ? "Usage-policy refusal failover" : "Failover"}: ${failedProvider} → ${next.provider}/${next.id}`, "warning");
        persistState();
        continueAfterFailover();
        return;
      }
      markExhausted(state.exhausted, getProviderExhaustionKey(next.provider), cooldown);
    }

    persistState();
    ctx.ui.notify(`[HA] No fallback for ${source} is currently available.`, "error");
  });
}
