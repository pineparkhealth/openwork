import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SLACK_AUTH_TEST_URL = "https://slack.com/api/auth.test";
const CREDENTIAL_FILE_NAME = "slack-bot-credential.enc";

let connection = null;
let connectionError = null;

function credentialPath(userDataPath) {
  return join(userDataPath, CREDENTIAL_FILE_NAME);
}

function assertBotToken(token) {
  if (!token || !/^xoxb-[A-Za-z0-9-]+$/.test(token)) {
    throw new Error("Enter a Slack bot token beginning with xoxb-.");
  }
}

function requiredString(value, field) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw new Error(`Slack did not return ${field}.`);
  return normalized;
}

function connectionFromPayload(token, payload, verifiedAt) {
  return {
    token,
    workspaceId: requiredString(payload.team_id, "a workspace ID"),
    workspaceName: requiredString(payload.team, "a workspace name"),
    botUserId: requiredString(payload.user_id, "a bot user ID"),
    botUserName: requiredString(payload.user, "a bot user name"),
    verifiedAt,
  };
}

function parseSavedConnection(raw) {
  const value = JSON.parse(raw);
  const token = requiredString(value?.token, "a saved bot token");
  assertBotToken(token);
  return {
    token,
    workspaceId: requiredString(value?.workspaceId, "a saved workspace ID"),
    workspaceName: requiredString(
      value?.workspaceName,
      "a saved workspace name",
    ),
    botUserId: requiredString(value?.botUserId, "a saved bot user ID"),
    botUserName: requiredString(value?.botUserName, "a saved bot user name"),
    verifiedAt: requiredString(value?.verifiedAt, "a verification time"),
  };
}

export function healthcareSlackStatus() {
  return {
    configured: Boolean(connection),
    workspaceId: connection?.workspaceId ?? null,
    workspaceName: connection?.workspaceName ?? null,
    botUserId: connection?.botUserId ?? null,
    botUserName: connection?.botUserName ?? null,
    tokenSuffix: connection?.token.slice(-4) ?? null,
    verifiedAt: connection?.verifiedAt ?? null,
    error: connectionError,
  };
}

export function healthcareSlackBotToken() {
  return connection?.token ?? null;
}

export async function initializeHealthcareSlack({
  userDataPath,
  secureStorage,
}) {
  if (connection) return healthcareSlackStatus();
  let encrypted;
  try {
    encrypted = await readFile(credentialPath(userDataPath));
  } catch (error) {
    if (error?.code === "ENOENT") return healthcareSlackStatus();
    connectionError = "The saved Slack connection could not be read.";
    return healthcareSlackStatus();
  }
  if (!secureStorage.isEncryptionAvailable()) {
    connectionError = "Secure key storage is unavailable on this device.";
    return healthcareSlackStatus();
  }
  try {
    connection = parseSavedConnection(secureStorage.decryptString(encrypted));
    connectionError = null;
  } catch {
    connectionError = "The saved Slack connection could not be read.";
  }
  return healthcareSlackStatus();
}

export async function connectHealthcareSlack({
  token,
  userDataPath,
  secureStorage,
  fetcher,
  now = () => new Date(),
}) {
  const normalized = String(token ?? "").trim();
  assertBotToken(normalized);
  if (!secureStorage.isEncryptionAvailable()) {
    throw new Error("Secure key storage is unavailable on this device.");
  }

  const response = await fetcher(SLACK_AUTH_TEST_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${normalized}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error("Slack could not verify this bot token.");
  }
  const payload = await response.json();
  if (payload?.ok !== true) {
    const detail =
      typeof payload?.error === "string" && payload.error.trim()
        ? ` (${payload.error.trim()})`
        : "";
    throw new Error(`Slack could not verify this bot token${detail}.`);
  }

  const next = connectionFromPayload(
    normalized,
    payload,
    now().toISOString(),
  );
  const encrypted = secureStorage.encryptString(JSON.stringify(next));
  const destination = credentialPath(userDataPath);
  const temporary = `${destination}.${process.pid}.tmp`;
  await mkdir(userDataPath, { recursive: true });
  try {
    await writeFile(temporary, encrypted, { mode: 0o600 });
    await rename(temporary, destination);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }

  connection = next;
  connectionError = null;
  return healthcareSlackStatus();
}

