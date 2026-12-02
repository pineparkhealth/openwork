import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

function secureStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) =>
      Buffer.from(`encrypted:${Buffer.from(value).toString("base64")}`),
    decryptString: (value) =>
      Buffer.from(
        value.toString().slice("encrypted:".length),
        "base64",
      ).toString(),
  };
}

test("Slack bot credentials are verified and encrypted at rest", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "openwork-healthcare-slack-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const requests = [];
  const slack = await import("./healthcare-slack.mjs?connect");
  const token = "xoxb-1234-synthetic-token";
  const status = await slack.connectHealthcareSlack({
    token,
    userDataPath: root,
    secureStorage: secureStorage(),
    now: () => new Date("2026-12-01T20:00:00.000Z"),
    fetcher: async (url, init) => {
      requests.push({ url, init });
      return new Response(
        JSON.stringify({
          ok: true,
          team_id: "T123",
          team: "Pine Park Health",
          user_id: "U456",
          user: "pine-park-gateway",
        }),
      );
    },
  });

  assert.deepEqual(status, {
    configured: true,
    workspaceId: "T123",
    workspaceName: "Pine Park Health",
    botUserId: "U456",
    botUserName: "pine-park-gateway",
    tokenSuffix: "oken",
    verifiedAt: "2026-12-01T20:00:00.000Z",
    error: null,
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://slack.com/api/auth.test");
  assert.equal(requests[0].init.headers.Authorization, `Bearer ${token}`);
  assert.equal(slack.healthcareSlackBotToken(), token);
  const file = join(root, "slack-bot-credential.enc");
  assert.equal((await readFile(file)).includes(token), false);
  assert.equal((await stat(file)).mode & 0o777, 0o600);

  const restored = await import("./healthcare-slack.mjs?restore");
  assert.deepEqual(
    await restored.initializeHealthcareSlack({
      userDataPath: root,
      secureStorage: secureStorage(),
    }),
    status,
  );
});

test("Slack connection rejects malformed and unverified bot tokens", async () => {
  const slack = await import("./healthcare-slack.mjs?reject");
  const options = {
    userDataPath: tmpdir(),
    secureStorage: secureStorage(),
  };
  await assert.rejects(
    slack.connectHealthcareSlack({
      ...options,
      token: "not-a-slack-token",
      fetcher: async () => new Response(),
    }),
    /beginning with xoxb-/,
  );
  await assert.rejects(
    slack.connectHealthcareSlack({
      ...options,
      token: "xoxb-1234-invalid",
      fetcher: async () =>
        new Response(JSON.stringify({ ok: false, error: "invalid_auth" })),
    }),
    /invalid_auth/,
  );
});

