import { createHash } from "node:crypto";
import type { CloudProviderDenSession } from "./cloud-provider-sync.js";
import type { ServerConfig } from "./types.js";
import { createWorkspaceKvStore, isRecord } from "./workspace-kv-store.js";

type Mode = "managed" | "in_app";
type Entry = { scope: string; mode: Mode } | null;
const store = createWorkspaceKvStore<Entry>({
  tableName: "runtime_desktop_update_mode", valueColumn: "mode_json",
  parse(json) {
    const value: unknown = JSON.parse(json);
    return isRecord(value) && typeof value.scope === "string" && (value.mode === "managed" || value.mode === "in_app")
      ? { scope: value.scope, mode: value.mode } : null;
  },
  serialize: JSON.stringify,
});
const KEY = "__desktop__";

export function desktopUpdateSessionScope(session: CloudProviderDenSession): string {
  return createHash("sha256").update(JSON.stringify([session.baseUrl, session.orgId, session.token])).digest("hex");
}

export function createDesktopUpdateModeCache(config: ServerConfig) {
  let pending: Promise<unknown> = Promise.resolve();
  function queue<T>(action: () => Promise<T>): Promise<T> {
    const next = pending.then(action, action);
    pending = next;
    return next;
  }
  return {
    read: (scope: string | null) => queue(async () => {
      const entry = await store.get(config, KEY);
      if (entry && scope && scope !== entry.scope) {
        await store.set(config, KEY, null);
        return null;
      }
      return entry?.mode ?? null;
    }),
    write: (scope: string, mode: Mode) => queue(async () => {
      const entry = await store.get(config, KEY);
      if (entry?.scope !== scope || entry.mode !== mode) await store.set(config, KEY, { scope, mode });
    }),
  };
}
