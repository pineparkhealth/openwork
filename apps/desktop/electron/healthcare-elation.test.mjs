import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const moduleUrl = pathToFileURL(
  path.resolve("apps/desktop/electron/healthcare-elation.mjs"),
).href;

function secureStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`encrypted:${value}`),
    decryptString: (value) => value.toString().replace(/^encrypted:/, ""),
  };
}

test("Elation client credentials are verified and encrypted at rest", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "openwork-elation-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const elation = await import(`${moduleUrl}?case=${Date.now()}`);
  const calls = [];
  const status = await elation.connectHealthcareElation({
    environment: "sandbox",
    clientId: "client-id-1234",
    clientSecret: "client-secret",
    userDataPath: directory,
    secureStorage: secureStorage(),
    fetcher: async (url, init) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({ access_token: "short-lived-token", expires_in: 3600 }),
        { status: 200 },
      );
    },
    now: () => new Date("2026-12-01T12:00:00.000Z"),
  });

  assert.deepEqual(status, {
    configured: true,
    environment: "sandbox",
    clientIdSuffix: "1234",
    verifiedAt: "2026-12-01T12:00:00.000Z",
    error: null,
  });
  assert.deepEqual(elation.healthcareElationCredentials(), {
    environment: "sandbox",
    clientId: "client-id-1234",
    clientSecret: "client-secret",
  });
  assert.equal(
    calls[0].url,
    "https://sandbox.elationemr.com/api/2.0/oauth2/token/",
  );
  assert.match(calls[0].init.body, /grant_type=client_credentials/);
  assert.doesNotMatch(
    await readFile(path.join(directory, "elation-client-credential.enc"), "utf8"),
    /^\{/,
  );

  const restored = await import(`${moduleUrl}?case=${Date.now()}-restored`);
  await restored.initializeHealthcareElation({
    userDataPath: directory,
    secureStorage: secureStorage(),
  });
  assert.equal(restored.healthcareElationStatus().configured, true);
  assert.equal(restored.healthcareElationStatus().clientIdSuffix, "1234");
});

test("Elation connection rejects invalid environments and credentials", async () => {
  const elation = await import(`${moduleUrl}?case=${Date.now()}-invalid`);
  const args = {
    environment: "sandbox",
    clientId: "client-id",
    clientSecret: "client-secret",
    userDataPath: os.tmpdir(),
    secureStorage: secureStorage(),
    fetcher: async () => new Response(JSON.stringify({ error: "invalid_client" }), { status: 401 }),
  };
  await assert.rejects(
    elation.connectHealthcareElation({ ...args, environment: "other" }),
    /sandbox or production/,
  );
  await assert.rejects(
    elation.connectHealthcareElation(args),
    /could not verify/,
  );
});
