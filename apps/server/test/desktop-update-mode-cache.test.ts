import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDesktopUpdateModeCache, desktopUpdateSessionScope } from "../src/desktop-update-mode-cache.js";
import type { ServerConfig } from "../src/types.js";

for (const change of [{ orgId: "org_b" }, { token: "account_b" }, { baseUrl: "https://other.example.test" }]) {
  test(`keeps the last mode across restarts and sign-out until ${Object.keys(change)[0]} changes`, async () => {
    const temp = await mkdtemp(join(tmpdir(), "desktop-update-mode-"));
    const config: ServerConfig = {
      host: "127.0.0.1", port: 0, token: "test", hostToken: "test-host", configPath: join(temp, "server.json"),
      approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [],
      readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
    };
    const session = { baseUrl: "https://den.example.test", orgId: "org_a", token: "account_a" };
    const scope = desktopUpdateSessionScope(session);
    try {
      const cache = createDesktopUpdateModeCache(config);
      assert.equal(await cache.read(scope), null);
      await cache.write(scope, "in_app");
      await cache.write(scope, "managed");
      const reopened = createDesktopUpdateModeCache(config);
      assert.equal(await reopened.read(null), "managed");
      assert.equal(await reopened.read(scope), "managed");
      assert.equal(await reopened.read(desktopUpdateSessionScope({ ...session, ...change })), null);
      assert.equal(await reopened.read(null), null);
      assert.equal(await reopened.read(scope), null);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
}
