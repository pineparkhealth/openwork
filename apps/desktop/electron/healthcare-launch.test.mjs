import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { healthcareHttpAllowed } from "./healthcare-launch.mjs";

test("desktop healthcare network policy only admits its selected loopback origin", () => {
  const local = "http://127.0.0.1:5718";
  assert.equal(healthcareHttpAllowed(`${local}/workspace`, local), true);
  for (const target of [
    "https://example.test",
    "http://127.0.0.1:5719",
    "http://localhost:5718",
    "http://127.0.0.1:5718@example.test",
    "http://user@127.0.0.1:5718",
    "ws://127.0.0.1:5718",
  ]) {
    assert.equal(healthcareHttpAllowed(target, local), false, target);
  }
  assert.equal(healthcareHttpAllowed(local, null), false);
});

test("desktop healthcare launch accepts an environment key without leaving it in child environments", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "openwork-healthcare-launch-"));
  const env = { ...process.env };
  t.after(async () => {
    for (const key of Object.keys(process.env))
      if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await rm(root, { recursive: true, force: true });
  });
  process.env.OPENWORK_HEALTHCARE_LOCAL = "1";
  delete process.env.OPENWORK_HEALTHCARE_OPENAI_API_KEY;
  const {
    configureHealthcareLaunch,
    healthcareOpenAIKey,
    withHealthcareSystemHome,
  } = await import("./healthcare-launch.mjs?enabled");
  const paths = new Map();
  const app = {
    getPath: () => root,
    setPath: (name, value) => paths.set(name, value),
    commandLine: { hasSwitch: () => false, appendSwitch: () => {} },
  };
  assert.equal(await configureHealthcareLaunch(app), true);
  assert.equal(healthcareOpenAIKey(), undefined);
  process.env.OPENWORK_HEALTHCARE_OPENAI_API_KEY = "sk-proj-synthetic-launch";
  assert.equal(await configureHealthcareLaunch(app), true);
  assert.equal(process.env.OPENWORK_HEALTHCARE_OPENAI_API_KEY, undefined);
  assert.equal(healthcareOpenAIKey(), "sk-proj-synthetic-launch");
  assert.equal(
    paths.get("userData"),
    join(root, "OpenWork Healthcare", "electron", "user-data"),
  );
  const isolatedHome = process.env.HOME;
  assert.equal(
    withHealthcareSystemHome(() => process.env.HOME),
    env.HOME,
  );
  assert.equal(process.env.HOME, isolatedHome);
});

test("desktop healthcare key is encrypted at rest and can be restored", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "openwork-healthcare-credential-"));
  const env = { ...process.env };
  t.after(async () => {
    for (const key of Object.keys(process.env))
      if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await rm(root, { recursive: true, force: true });
  });
  process.env.OPENWORK_HEALTHCARE_LOCAL = "1";
  delete process.env.OPENWORK_HEALTHCARE_OPENAI_API_KEY;
  const secureStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) =>
      Buffer.from(`encrypted:${Buffer.from(value).toString("base64")}`),
    decryptString: (value) =>
      Buffer.from(
        value.toString().slice("encrypted:".length),
        "base64",
      ).toString(),
  };
  const first = await import("./healthcare-launch.mjs?credential-save");
  const key = "sk-proj-synthetic-keychain";
  const saved = await first.saveHealthcareCredential({
    key,
    userDataPath: root,
    secureStorage,
  });
  assert.deepEqual(saved, {
    configured: true,
    source: "keychain",
    suffix: "hain",
    error: null,
  });
  const file = join(root, "openai-project-key.enc");
  assert.equal((await readFile(file)).includes(key), false);
  assert.equal((await stat(file)).mode & 0o777, 0o600);

  const restoredModule =
    await import("./healthcare-launch.mjs?credential-restore");
  const restored = await restoredModule.initializeHealthcareCredential({
    userDataPath: root,
    secureStorage,
  });
  assert.deepEqual(restored, {
    configured: true,
    source: "keychain",
    suffix: "hain",
    error: null,
  });
  assert.equal(restoredModule.healthcareOpenAIKey(), key);
  await assert.rejects(
    restoredModule.saveHealthcareCredential({
      key: "not-a-project-key",
      userDataPath: root,
      secureStorage,
    }),
    /beginning with sk-proj-/,
  );
});

test("desktop healthcare key can stay in memory for one session", async (t) => {
  const env = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env))
      if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
  });
  process.env.OPENWORK_HEALTHCARE_LOCAL = "1";
  const healthcare = await import("./healthcare-launch.mjs?session-key");
  const status = healthcare.useHealthcareCredentialForSession(
    "sk-proj-synthetic-session",
  );
  assert.deepEqual(status, {
    configured: true,
    source: "session",
    suffix: "sion",
    error: null,
  });
  assert.equal(healthcare.healthcareOpenAIKey(), "sk-proj-synthetic-session");
});
