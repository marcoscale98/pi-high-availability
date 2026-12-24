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
  isMirrored,
  markExhausted,
  listRouteCandidates,
  listRoutedModels,
  migrateConfig,
  replaceRoutedModel,
  resolveModelId,
  selectRouteModel,
  summarizeRoutes,
  type ErrorAction,
  type ExhaustionEntry,
  type HaConfig,
} from "./ha-core.ts";
import type { PickerView } from "./model-picker.ts";
import { type RouteCell, routeRows } from "./route-rows.ts";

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

function currentConfig(): HaConfig {
  return loadConfig() ?? { routes: {}, defaultCooldownMs: 3_600_000 };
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

/** 256-color codes readable on light and dark backgrounds, ordered so the first ones differ the most. */
const MODEL_COLORS = [32, 196, 165, 28, 132, 136, 99, 199, 30, 27, 161, 166, 97, 128, 169, 134];

const SAVE_CHOICE = "✓ Save route";
const MOVE_UP_CHOICE = "↑ Move up";
const MOVE_DOWN_CHOICE = "↓ Move down";
const REMOVE_FALLBACK_CHOICE = "✕ Remove fallback";

/** Color slot of each routed model. Kept across edits so that changing one model does not recolor the others. */
const colorSlots = new Map<string, number>();

/** Format models for the terminal: one color each, `⛔` when the provider is in cooldown. */
function modelFormatter(routes: Record<string, string[]>, colored: boolean): (model: string) => string {
  const models = listRoutedModels(routes);
  for (const model of colorSlots.keys()) if (!models.includes(model)) colorSlots.delete(model);
  for (const model of models) {
    if (colorSlots.has(model)) continue;
    const used = new Set(colorSlots.values());
    let slot = 0;
    while (used.has(slot)) slot++;
    colorSlots.set(model, slot);
  }
  return (model) => {
    const provider = model.slice(0, model.indexOf("/"));
    const marker = isExhausted(state.exhausted, getProviderExhaustionKey(provider)) ? "⛔ " : "";
    if (!colored) return `${marker}${model}`;
    return `${marker}\x1b[38;5;${MODEL_COLORS[colorSlots.get(model)! % MODEL_COLORS.length]}m${model}\x1b[39m`;
  };
}

function formatRoute(source: string, targets: string[]): string {
  return [source, ...targets].join(" → ");
}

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

/** Pick one or more fallbacks in order. Esc drops the last one; undefined goes back to the source. */
async function pickFallbacks(ctx: ExtensionContext, source: string): Promise<string[] | undefined> {
  const targets: string[] = [];
  for (;;) {
    const exclude = [source, ...targets];
    if (listRouteCandidates(ctx.modelRegistry.getAvailable(), exclude).length === 0) return targets;
    const choice = await pickModel(
      ctx,
      `HA: fallback ${targets.length + 1} for ${source}${targets.length > 0 ? `\nRoute: ${formatRoute(source, targets)}` : ""}`,
      pickerViews(ctx, exclude, targets.length > 0 ? [SAVE_CHOICE] : []),
    );
    if (choice === SAVE_CHOICE) return targets;
    if (choice) targets.push(choice);
    else if (!targets.pop()) return undefined;
  }
}

/** Change one fallback of a route being edited. Undefined goes back without changes. */
async function editFallback(
  ctx: ExtensionContext,
  source: string,
  targets: string[],
  index: number,
): Promise<string[] | undefined> {
  const current = targets[index]!;
  const actions = [
    ...(index > 0 ? [MOVE_UP_CHOICE] : []),
    ...(index < targets.length - 1 ? [MOVE_DOWN_CHOICE] : []),
    ...(targets.length > 1 ? [REMOVE_FALLBACK_CHOICE] : []),
  ];
  const views = pickerViews(ctx, [source, ...targets], actions);
  const choice = await pickModel(
    ctx,
    `HA: replace fallback ${index + 1} of ${source}\nCurrent: ${current}`,
    views,
  );
  if (!choice) return undefined;
  const others = targets.toSpliced(index, 1);
  if (choice === REMOVE_FALLBACK_CHOICE) return others;
  if (choice === MOVE_UP_CHOICE) return others.toSpliced(index - 1, 0, current);
  if (choice === MOVE_DOWN_CHOICE) return others.toSpliced(index + 1, 0, current);
  return targets.with(index, choice);
}

/** Show the edit grid and return the selected cell. */
function pickRouteCell(
  ctx: ExtensionContext,
  routes: Record<string, string[]>,
  focus: RouteCell | undefined,
  note: string | undefined,
): Promise<RouteCell | undefined> {
  return ctx.ui.custom<RouteCell | undefined>(async (tui, theme, keybindings, done) => {
    const { RouteGridComponent } = await import("./route-grid.ts");
    const options = { title: "HA: routes", note, rows: routeRows(routes), focus, show: modelFormatter(routes, true) };
    return new RouteGridComponent(tui, theme, keybindings, options, done);
  });
}

/** Add or remove the opposite of a one-to-one route. Undefined when the user keeps things as they are. */
async function toggleMirror(
  ctx: ExtensionContext,
  routes: Record<string, string[]>,
  source: string,
): Promise<Record<string, string[]> | undefined> {
  const target = routes[source]![0]!;
  if (isMirrored(routes, source)) {
    const { [target]: _removed, ...rest } = routes;
    return rest;
  }
  if (routes[target]) {
    const question = [
      `${target} already has its own route. Replace it?`,
      "",
      `- ${formatRoute(target, routes[target])}`,
      `+ ${formatRoute(target, [source])}`,
    ];
    if (!await ctx.ui.confirm("Mirror route", question.join("\n"))) return undefined;
  }
  return { ...routes, [target]: [source] };
}

/**
 * Change or add a fallback. Undefined when the user goes back. A mirrored route stays mirrored
 * with the new model, unless that model already has its own route; the old model keeps its route.
 */
async function changeFallback(
  ctx: ExtensionContext,
  routes: Record<string, string[]>,
  cell: Extract<RouteCell, { kind: "fallback" | "add" }>,
): Promise<Record<string, string[]> | undefined> {
  const { source } = cell;
  const targets = routes[source]!;
  if (cell.kind === "add") {
    const title = `HA: add fallback ${targets.length + 1} for ${source}\nCurrent: ${formatRoute(source, targets)}`;
    const added = await pickModel(ctx, title, pickerViews(ctx, [source, ...targets]));
    return added ? { ...routes, [source]: [...targets, added] } : undefined;
  }

  const edited = await editFallback(ctx, source, targets, cell.index);
  if (!edited) return undefined;
  const next = { ...routes, [source]: edited };
  if (isMirrored(routes, source)) next[edited[0]!] ??= [source];
  return next;
}

/** Delete a row of the grid: one route, or both when mirrored. Undefined when the user declines. */
async function deleteRoute(
  ctx: ExtensionContext,
  routes: Record<string, string[]>,
  source: string,
): Promise<Record<string, string[]> | undefined> {
  const deleted = isMirrored(routes, source) ? [source, routes[source]![0]!] : [source];
  const lines = deleted.map((model) => `- ${formatRoute(model, routes[model]!)}`);
  if (!await ctx.ui.confirm("Delete route", `This will be deleted:\n\n${lines.join("\n")}`)) return undefined;
  return Object.fromEntries(Object.entries(routes).filter(([model]) => !deleted.includes(model)));
}

/** Where the grid should land after an action, and what to say about it. */
interface GridUpdate {
  focus?: RouteCell;
  note: string;
}

/** Actions of the last grid row. Undefined when the user goes back. */
const GENERAL_ACTIONS: Record<
  Extract<RouteCell, { source: "" }>["kind"],
  (ctx: ExtensionContext) => Promise<GridUpdate | undefined>
> = {
  "add-route": (ctx) => createRoute(ctx),
  "replace-model": replaceModel,
  "delete-model": deleteModel,
};

/** Manage routes in the grid until esc. Every change is saved as soon as it is made. */
async function manageRoutes(ctx: ExtensionContext, initial?: GridUpdate): Promise<void> {
  let focus = initial?.focus;
  let note = initial?.note;
  for (;;) {
    const cell = await pickRouteCell(ctx, currentConfig().routes, focus, note);
    if (!cell) return;
    focus = cell;
    note = undefined;

    if (cell.kind === "add-route" || cell.kind === "replace-model" || cell.kind === "delete-model") {
      const update = await GENERAL_ACTIONS[cell.kind](ctx);
      focus = update?.focus ?? focus;
      note = update?.note;
      continue;
    }

    const loaded = currentConfig();
    const next = cell.kind === "mirror" ? await toggleMirror(ctx, loaded.routes, cell.source)
      : cell.kind === "delete" ? await deleteRoute(ctx, loaded.routes, cell.source)
      : await changeFallback(ctx, loaded.routes, cell);
    if (!next) continue;
    saveConfig({ ...loaded, routes: next });
    note = describeSavedChanges(loaded.routes, next);
    if (cell.kind === "delete") {
      // Move to the route that took the deleted one's place, or to the new last one.
      const index = routeRows(loaded.routes).findIndex((row) => row.models[0] === cell.source);
      const rows = routeRows(next);
      focus = rows[Math.min(index, rows.length - 2)]?.cells[0];
    }
  }
}

/** One line per changed route, with what it was before. */
function describeSavedChanges(before: Record<string, string[]>, after: Record<string, string[]>): string {
  const lines: string[] = [];
  for (const source of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const previous = before[source];
    const current = after[source];
    if (previous?.join() === current?.join()) continue;
    if (!current) lines.push(`Deleted: ${formatRoute(source, previous!)}`);
    else if (!previous) lines.push(`Added: ${formatRoute(source, current)}`);
    else lines.push(`Saved: ${formatRoute(source, current)} (was → ${previous.join(" → ")})`);
  }
  return lines.join("\n");
}

/** Validate and save one route, replacing any existing route of the same source. */
function saveRoute(ctx: ExtensionContext, source: string, targets: string[]): void {
  const loaded = currentConfig();
  for (const id of [source, ...targets]) {
    if (!resolveModelId(id, ctx.modelRegistry)) {
      ctx.ui.notify(`[HA] Model '${id}' not found. Copy its exact ID from /model.`, "warning");
    }
  }
  loaded.routes[source] = targets;
  saveConfig(loaded);
  ctx.ui.notify(`[HA] Route set: ${formatRoute(source, targets)}`, "info");
}

/**
 * Pick a source model and its fallbacks, then save the route. Returns where the grid should land:
 * the new route, or the existing one when the source already has it. Undefined when the user goes back.
 */
async function createRoute(ctx: ExtensionContext, escLabel = "back"): Promise<GridUpdate | undefined> {
  if (listRouteCandidates(ctx.modelRegistry.getAvailable()).length < 2) {
    ctx.ui.notify(routeHint(ctx), "warning");
    return undefined;
  }
  const loaded = currentConfig();
  for (;;) {
    const views = pickerViews(ctx).map((view) => ({ ...view, escLabel }));
    const source = await pickModel(ctx, "HA: model to fail over from", views);
    if (!source) return undefined;
    const focus: RouteCell = { kind: "fallback", source, index: 0, column: 1 };
    if (loaded.routes[source]) return { focus, note: `${source} already has a route.` };
    const targets = await pickFallbacks(ctx, source);
    if (!targets) continue;
    const routes = { ...loaded.routes, [source]: targets };
    saveConfig({ ...loaded, routes });
    return { focus, note: describeSavedChanges(loaded.routes, routes) };
  }
}

function pickRoutedModel(ctx: ExtensionContext, title: string, routes: Record<string, string[]>): Promise<string | undefined> {
  return pickModel(ctx, title, [{ label: "models in routes", options: listRoutedModels(routes) }]);
}

/** Swap one model for another across every route, after previewing the changes. */
async function replaceModel(ctx: ExtensionContext): Promise<GridUpdate | undefined> {
  const loaded = currentConfig();
  const { routes } = loaded;
  let oldModel: string | undefined;
  for (;;) {
    oldModel ??= await pickRoutedModel(ctx, "HA: model to replace", routes);
    if (!oldModel) return undefined;
    const newModel = await pickModel(ctx, `HA: replacement for ${oldModel}`, pickerViews(ctx, [oldModel]));
    if (!newModel) {
      oldModel = undefined;
      continue;
    }

    const next = replaceRoutedModel(routes, oldModel, newModel);
    const changes = describeRouteChanges(routes, next);
    if (changes.length === 0) {
      return { note: `Nothing to change: no route falls back to ${oldModel} and ${newModel} already has its own route.` };
    }

    const preview = [`${oldModel} ⇒ ${newModel}`, "", ...changes];
    if (routes[oldModel] && routes[newModel] && next[newModel] === routes[newModel]) {
      preview.push("", `${newModel} keeps its existing route.`);
    }
    if (!await ctx.ui.confirm("Replace model", preview.join("\n"))) continue;
    saveConfig({ ...loaded, routes: next });
    return { note: `Replaced ${oldModel} with ${newModel}:\n${changes.join("\n")}` };
  }
}

/**
 * Remove a model from every chain, after previewing the changes. Its own route is deleted, and so
 * is any route it was the only fallback of.
 */
async function deleteModel(ctx: ExtensionContext): Promise<GridUpdate | undefined> {
  const loaded = currentConfig();
  const { routes } = loaded;
  for (;;) {
    const model = await pickRoutedModel(ctx, "HA: model to delete from routes", routes);
    if (!model) return undefined;

    const next = Object.fromEntries(
      Object.entries(routes)
        .filter(([source]) => source !== model)
        .map(([source, targets]) => [source, targets.filter((target) => target !== model)] as const)
        .filter(([, targets]) => targets.length > 0),
    );
    const changes = describeRouteChanges(routes, next).join("\n");
    if (!await ctx.ui.confirm("Delete model", `Delete ${model} from every route?\n\n${changes}`)) continue;
    saveConfig({ ...loaded, routes: next });
    return { note: `Deleted ${model} from every route:\n${changes}` };
  }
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

      const show = modelFormatter(loaded.routes, ctx.mode === "tui");
      const lines = summarizeRoutes(loaded.routes).map(
        ({ models, mirrored }) => `- ${models.map(show).join(mirrored ? " ↔ " : " → ")}`,
      );
      // Pi shows notifications dimmed: leave dim mode first, or the colors look washed out.
      ctx.ui.notify(`${ctx.mode === "tui" ? "\x1b[22m" : ""}${lines.join("\n")}`, "info");
    },
  });

  pi.registerCommand("ha-route", {
    description: "Manage model failover routes",
    handler: async (args, ctx) => {
      const [source, ...targets] = args.trim().split(/\s+/).filter(Boolean);
      if (source) {
        if (targets.length > 0) saveRoute(ctx, source, targets);
        else ctx.ui.notify(routeHint(ctx), "warning");
        return;
      }

      if (Object.keys(currentConfig().routes).length > 0) return manageRoutes(ctx);
      const created = await createRoute(ctx, "close");
      if (created) await manageRoutes(ctx, created);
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
