import type { ExtensionAPI, ExtensionContext, SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import type { CustomEntry } from "@earendil-works/pi-coding-agent";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  classifyError,
  countActiveExhausted,
  getCurrentGroupEntry,
  getProviderExhaustionKey,
  isExhausted,
  markExhausted,
  migrateConfig,
  resolveGroupEntryModel,
  selectNextModel,
  type ErrorAction,
  type ExhaustionEntry,
  type HaConfig,
  type HaGroupEntry,
} from "./ha-core.ts";

interface HaStateData {
  exhausted?: Record<string, ExhaustionEntry>;
}

const CONFIG_PATH = join(homedir(), ".pi", "agent", "ha.json");
const state = {
  activeGroup: null as string | null,
  exhausted: new Map<string, ExhaustionEntry>(),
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
    state.activeGroup = loaded.defaultGroup ?? null;
    return loaded;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") console.error(`[HA] Failed to load ${CONFIG_PATH}:`, error);
    config = null;
    return null;
  }
}

function groupHint(ctx?: ExtensionContext): string {
  const current = ctx?.model ? `${ctx.model.provider}/${ctx.model.id}` : "<provider/model-id>";
  return [
    "Usage: /ha-group <name> <provider/model-id> [provider/model-id ...]",
    "Run /login once for each provider, then copy exact IDs from /model.",
    `Example: /ha-group default ${current} <fallback-provider/model-id>`,
  ].join("\n");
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
    description: "Show provider failover status",
    handler: async (_args, ctx) => {
      const loaded = loadConfig();
      if (!loaded) {
        ctx.ui.notify(`${groupHint(ctx)}\n\nConfig: ${CONFIG_PATH}`, "warning");
        return;
      }

      const lines = [`Active group: ${state.activeGroup ?? "none"}`];
      for (const [name, group] of Object.entries(loaded.groups)) {
        lines.push(`\n${name === state.activeGroup ? "●" : "○"} ${name}`);
        for (const entry of group.entries) {
          const provider = entry.id.split("/", 1)[0];
          lines.push(`  ${isExhausted(state.exhausted, getProviderExhaustionKey(provider)) ? "⛔" : "-"} ${entry.id}`);
        }
      }
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });

  pi.registerCommand("ha-group", {
    description: "Create or update a provider failover group",
    handler: async (args, ctx) => {
      const [name, ...modelIds] = args.trim().split(/\s+/).filter(Boolean);
      if (!name || modelIds.length === 0) {
        ctx.ui.notify(groupHint(ctx), "warning");
        return;
      }

      const loaded = loadConfig() ?? { groups: {}, defaultCooldownMs: 3_600_000 };
      for (const id of modelIds) {
        if (!id.includes("/")) ctx.ui.notify(`[HA] '${id}' is ambiguous; prefer provider/model-id.`, "warning");
        if (!resolveGroupEntryModel(id, ctx.modelRegistry)) {
          ctx.ui.notify(`[HA] Model '${id}' not found. Copy its exact ID from /model.`, "warning");
        }
      }

      loaded.groups[name] = { name, entries: modelIds.map((id): HaGroupEntry => ({ id })) };
      loaded.defaultGroup = name;
      state.activeGroup = name;
      saveConfig(loaded);
      persistState();
      ctx.ui.notify(`[HA] Group '${name}' set: ${modelIds.join(" → ")}`, "info");
    },
  });

  pi.registerCommand("ha-group-delete", {
    description: "Delete a provider failover group",
    handler: async (args, ctx) => {
      const name = args.trim();
      const loaded = loadConfig();
      if (!name || !loaded?.groups[name]) {
        ctx.ui.notify(name ? `[HA] Group '${name}' not found.` : "Usage: /ha-group-delete <name>", "warning");
        return;
      }
      if (state.activeGroup === name) {
        ctx.ui.notify(`[HA] Cannot delete active group '${name}'.`, "error");
        return;
      }
      if (!await ctx.ui.confirm("Delete group", `Delete '${name}'?`)) return;
      delete loaded.groups[name];
      if (loaded.defaultGroup === name) delete loaded.defaultGroup;
      saveConfig(loaded);
      ctx.ui.notify(`[HA] Group '${name}' deleted.`, "info");
    },
  });

  pi.on("turn_start", () => {
    if (!state.retrying) state.retriesThisTurn = 0;
    state.retrying = false;
  });

  pi.on("turn_end", async (event, ctx) => {
    const loaded = config ?? loadConfig();
    const group = state.activeGroup ? loaded?.groups[state.activeGroup] : undefined;
    if (!group || event.message.role !== "assistant") return;

    const errorType = classifyError(event.message.errorMessage ?? "");
    if (!errorType || !ctx.model) return;

    const handling = loaded?.errorHandling ?? {};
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

    if (action === "retry") {
      const delay = handling.retryTimeoutMs ?? 300_000;
      ctx.ui.notify(`[HA] ${errorType} error; retrying in ${Math.round(delay / 1000)}s.`, "warning");
      setTimeout(retry, delay);
      return;
    }

    const failedProvider = ctx.model.provider;
    const { entry } = getCurrentGroupEntry(group, ctx.model);
    const cooldown = entry?.cooldownMs ?? loaded?.defaultCooldownMs ?? 3_600_000;
    markExhausted(state.exhausted, getProviderExhaustionKey(failedProvider), cooldown);

    let cursor = ctx.model;
    while (true) {
      const next = selectNextModel(
        group,
        cursor,
        ctx.modelRegistry,
        (provider) => isExhausted(state.exhausted, getProviderExhaustionKey(provider)),
      );
      if (!next) break;
      if (await pi.setModel(next)) {
        ctx.ui.notify(`[HA] Failover: ${failedProvider} → ${next.provider}/${next.id}`, "warning");
        persistState();
        retry();
        return;
      }
      markExhausted(state.exhausted, getProviderExhaustionKey(next.provider), cooldown);
      cursor = next;
    }

    persistState();
    ctx.ui.notify("[HA] No fallback provider is currently available.", "error");
  });
}
