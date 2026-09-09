import type { ExtensionAPI, ExtensionContext, SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import type { CustomEntry } from "@earendil-works/pi-coding-agent";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  classifyError,
  getProviderExhaustionKey,
  isExhausted,
  markExhausted,
  listRouteCandidates,
  migrateConfig,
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
const CREATE_CHOICE = "Create route";
const EDIT_CHOICE = "Edit route";
const DELETE_CHOICE = "Delete route";

type PickedRoute = string[] | { deleteSource: string };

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

/** Interactive `/ha-route`: create, edit, or delete a route, then pick fallbacks in order. */
async function pickRoute(ctx: ExtensionContext, routes: Record<string, string[]>): Promise<PickedRoute | undefined> {
  const existing = Object.keys(routes).sort();
  let source: string | undefined;

  if (existing.length > 0) {
    const action = await pickModel(ctx, "HA: route action", [{
      label: "actions",
      options: [CREATE_CHOICE, EDIT_CHOICE, DELETE_CHOICE],
    }]);
    if (!action) return undefined;
    if (action === DELETE_CHOICE) {
      const deleteSource = await pickModel(ctx, "HA: route to delete", [{ label: "existing routes", options: existing }]);
      return deleteSource ? { deleteSource } : undefined;
    }
    if (action === EDIT_CHOICE) {
      source = await pickModel(ctx, "HA: route to edit", [{ label: "existing routes", options: existing }]);
      if (!source) return undefined;
    }
  }

  const loggedIn = listRouteCandidates(ctx.modelRegistry.getAvailable());
  if (!source && loggedIn.length < 2) {
    ctx.ui.notify(routeHint(ctx), "warning");
    return undefined;
  }
  source ??= await pickModel(ctx, "HA: model to fail over from", pickerViews(ctx));
  if (!source) return undefined;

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
  return targets.length > 0 ? [source, ...targets] : undefined;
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
    description: "Set fallbacks for a model",
    handler: async (args, ctx) => {
      const words = args.trim().split(/\s+/).filter(Boolean);
      let loaded = words.length === 0 ? loadConfig() : null;
      const picked = words.length === 0 ? await pickRoute(ctx, loaded?.routes ?? {}) : words;
      if (!picked) return;

      if (!Array.isArray(picked)) {
        if (!loadConfig()?.routes[picked.deleteSource]) return;
        if (!await ctx.ui.confirm("Delete route", `Delete '${picked.deleteSource}'?`)) return;
        const latest = loadConfig();
        if (!latest?.routes[picked.deleteSource]) return;
        delete latest.routes[picked.deleteSource];
        saveConfig(latest);
        ctx.ui.notify(`[HA] Route '${picked.deleteSource}' deleted.`, "info");
        return;
      }

      const [source, ...targets] = picked;
      if (!source || targets.length === 0) {
        ctx.ui.notify(routeHint(ctx), "warning");
        return;
      }

      loaded = loadConfig() ?? { routes: {}, defaultCooldownMs: 3_600_000 };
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

  pi.registerCommand("ha-route-delete", {
    description: "Delete a model failover route",
    handler: async (args, ctx) => {
      const source = args.trim();
      const loaded = loadConfig();
      if (!source || !loaded?.routes[source]) {
        ctx.ui.notify(source ? `[HA] Route '${source}' not found.` : "Usage: /ha-route-delete <source-provider/model-id>", "warning");
        return;
      }
      if (!await ctx.ui.confirm("Delete route", `Delete '${source}'?`)) return;
      delete loaded.routes[source];
      saveConfig(loaded);
      ctx.ui.notify(`[HA] Route '${source}' deleted.`, "info");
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
      : handling.quotaErrorAction ?? "next_provider";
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
      ctx.ui.notify(`[HA] ${errorType} error; retrying in ${Math.round(delay / 1000)}s.`, "warning");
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
        ctx.ui.notify(`[HA] Failover: ${failedProvider} → ${next.provider}/${next.id}`, "warning");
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
