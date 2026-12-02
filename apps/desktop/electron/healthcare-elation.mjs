import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

const CREDENTIAL_FILE_NAME = "elation-client-credential.enc";
const ELATION_ORIGINS = {
  production: "https://app.elationemr.com",
  sandbox: "https://sandbox.elationemr.com",
};

let connection = null;
let connectionError = null;

function credentialPath(userDataPath) {
  return join(userDataPath, CREDENTIAL_FILE_NAME);
}

function requiredString(value, field) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw new Error(`Enter an Elation ${field}.`);
  return normalized;
}

function normalizedEnvironment(value) {
  if (value === "sandbox" || value === "production") return value;
  throw new Error("Choose the Elation sandbox or production environment.");
}

function tokenUrl(environment) {
  return `${ELATION_ORIGINS[environment]}/api/2.0/oauth2/token/`;
}

function parseSavedConnection(raw) {
  const value = JSON.parse(raw);
  return {
    environment: normalizedEnvironment(value?.environment),
    clientId: requiredString(value?.clientId, "client ID"),
    clientSecret: requiredString(value?.clientSecret, "client secret"),
    verifiedAt: requiredString(value?.verifiedAt, "verification time"),
  };
}

export function healthcareElationStatus() {
  return {
    configured: Boolean(connection),
    environment: connection?.environment ?? null,
    clientIdSuffix: connection?.clientId.slice(-4) ?? null,
    verifiedAt: connection?.verifiedAt ?? null,
    error: connectionError,
  };
}

export function healthcareElationCredentials() {
  if (!connection) return null;
  return {
    environment: connection.environment,
    clientId: connection.clientId,
    clientSecret: connection.clientSecret,
  };
}

export async function initializeHealthcareElation({
  userDataPath,
  secureStorage,
}) {
  if (connection) return healthcareElationStatus();
  let encrypted;
  try {
    encrypted = await readFile(credentialPath(userDataPath));
  } catch (error) {
    if (error?.code === "ENOENT") return healthcareElationStatus();
    connectionError = "The saved Elation connection could not be read.";
    return healthcareElationStatus();
  }
  if (!secureStorage.isEncryptionAvailable()) {
    connectionError = "Secure key storage is unavailable on this device.";
    return healthcareElationStatus();
  }
  try {
    connection = parseSavedConnection(secureStorage.decryptString(encrypted));
    connectionError = null;
  } catch {
    connectionError = "The saved Elation connection could not be read.";
  }
  return healthcareElationStatus();
}

export async function connectHealthcareElation({
  environment,
  clientId,
  clientSecret,
  userDataPath,
  secureStorage,
  fetcher,
  now = () => new Date(),
}) {
  const normalized = {
    environment: normalizedEnvironment(environment),
    clientId: requiredString(clientId, "client ID"),
    clientSecret: requiredString(clientSecret, "client secret"),
  };
  if (!secureStorage.isEncryptionAvailable()) {
    throw new Error("Secure key storage is unavailable on this device.");
  }

  const response = await fetcher(tokenUrl(normalized.environment), {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: normalized.clientId,
      client_secret: normalized.clientSecret,
    }).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await response.json().catch(() => null);
  if (
    !response.ok ||
    !payload ||
    typeof payload !== "object" ||
    typeof payload.access_token !== "string" ||
    !payload.access_token.trim()
  ) {
    throw new Error("Elation could not verify these client credentials.");
  }

  const next = { ...normalized, verifiedAt: now().toISOString() };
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
  return healthcareElationStatus();
}
