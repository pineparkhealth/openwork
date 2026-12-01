import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDesktopUpdateModeCache } from "../src/desktop-update-mode-cache.js";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import type { ServerConfig } from "../src/types.js";

async function fixture() {
  const temp = await mkdtemp(join(tmpdir(), "desktop-update-mode-"));
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "test", hostToken: "test-host", configPath: join(temp, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  return { config, cleanup: () => rm(temp, { recursive: true, force: true }) };
}

test("policy survives restart and token rotation without granting an unverified session in-app updates", async () => {
  const { config, cleanup } = await fixture();
  const scope = { origin: "https://den.example.test", organizationId: "org_a", memberId: "member_a" };
  try {
    const cache = createDesktopUpdateModeCache(config);
    assert.equal(await cache.read(), null);
    await cache.write({ ...scope, mode: "managed" });
    const reopened = createDesktopUpdateModeCache(config);
    await reopened.begin(scope);
    assert.equal(await reopened.read(), "managed");
    await reopened.write({ ...scope, mode: "in_app" });
    await reopened.begin(scope);
    assert.equal(await reopened.read(), null);
    await reopened.write({ ...scope, memberId: "member_b", mode: "managed" });
    await reopened.begin({ ...scope, organizationId: "org_b" });
    assert.equal(await reopened.read(), null);
  } finally {
    await cleanup();
  }
});

test("authenticated desktop config accepts old Den, applies scoped mode, and retains it on sign-out", async () => {
  const { config, cleanup } = await fixture();
  let answer: Record<string, unknown> = {};
  const den = createServer((request, response) => {
    assert.match(request.headers.authorization ?? "", /^Bearer fixture-/);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(answer));
  });
  try {
    await new Promise<void>(resolve => den.listen(0, "127.0.0.1", resolve));
    const address = den.address();
    assert(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    const service = managedDesktopPolicy({ ...config, trustedDenOrigin: origin });
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: null });
    await service.setSession({ baseUrl: origin, orgId: "org_a", token: "fixture-initial" });
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: "in_app" });
    answer = { desktopUpdatePolicy: { mode: "managed", organizationId: "org_a", memberId: "member_a" } };
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: "managed" });
    await service.setSession({ baseUrl: origin, orgId: "org_a", token: "fixture-rotated" });
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: "managed" });
    answer = {};
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: "managed" });
    await service.clearSession();
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: "managed" });
    answer = { desktopUpdatePolicy: { mode: "managed", organizationId: "org_a", memberId: "member_a" } };
    await service.setSession({ baseUrl: origin, orgId: "org_b", token: "fixture-other-org" });
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: null });
  } finally {
    den.closeAllConnections();
    await new Promise<void>(resolve => den.close(() => resolve()));
    await cleanup();
  }
});
