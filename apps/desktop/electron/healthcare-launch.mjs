import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const healthcareLocal = process.env.OPENWORK_HEALTHCARE_LOCAL === "1";
const credentialFileName = "openai-project-key.enc";
let projectKey;
let credentialSource = null;
let credentialError = null;
let systemHomePath;

function assertProjectKey(key) {
  if (!key || !/^sk-proj-[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error("Enter an OpenAI project key beginning with sk-proj-.");
  }
}

function credentialPath(userDataPath) {
  return join(userDataPath, credentialFileName);
}

export function healthcareCredentialStatus() {
  return {
    configured: Boolean(projectKey),
    source: credentialSource,
    suffix: projectKey ? projectKey.slice(-4) : null,
    error: credentialError,
  };
}

export function withHealthcareSystemHome(operation) {
  if (!healthcareLocal || !systemHomePath) return operation();
  const isolatedHome = process.env.HOME;
  process.env.HOME = systemHomePath;
  try {
    return operation();
  } finally {
    if (isolatedHome === undefined) delete process.env.HOME;
    else process.env.HOME = isolatedHome;
  }
}

export async function initializeHealthcareCredential({
  userDataPath,
  secureStorage,
}) {
  if (!healthcareLocal || projectKey) return healthcareCredentialStatus();
  let encrypted;
  try {
    encrypted = await readFile(credentialPath(userDataPath));
  } catch (error) {
    if (error?.code === "ENOENT") return healthcareCredentialStatus();
    credentialError = "The saved OpenAI key could not be read. Enter it again.";
    return healthcareCredentialStatus();
  }
  if (!secureStorage.isEncryptionAvailable()) {
    credentialError = "Secure key storage is unavailable on this device.";
    return healthcareCredentialStatus();
  }
  try {
    const key = secureStorage.decryptString(encrypted).trim();
    assertProjectKey(key);
    projectKey = key;
    credentialSource = "keychain";
    credentialError = null;
  } catch {
    credentialError = "The saved OpenAI key could not be read. Enter it again.";
  }
  return healthcareCredentialStatus();
}

export async function saveHealthcareCredential({
  key,
  userDataPath,
  secureStorage,
}) {
  if (!healthcareLocal)
    throw new Error("The Pine Park Health profile is not active.");
  const normalized = String(key ?? "").trim();
  assertProjectKey(normalized);
  if (!secureStorage.isEncryptionAvailable()) {
    throw new Error("Secure key storage is unavailable on this device.");
  }
  const encrypted = secureStorage.encryptString(normalized);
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
  projectKey = normalized;
  credentialSource = "keychain";
  credentialError = null;
  return healthcareCredentialStatus();
}

export function useHealthcareCredentialForSession(key) {
  if (!healthcareLocal)
    throw new Error("The Pine Park Health profile is not active.");
  const normalized = String(key ?? "").trim();
  assertProjectKey(normalized);
  projectKey = normalized;
  credentialSource = "session";
  credentialError = null;
  return healthcareCredentialStatus();
}

/** @param {import("electron").App} app */
export async function configureHealthcareLaunch(app) {
  const selection = process.env.OPENWORK_HEALTHCARE_LOCAL;
  if (selection !== undefined && selection !== "0" && selection !== "1") {
    throw new Error(
      "Set OPENWORK_HEALTHCARE_LOCAL to 1 to enable the local healthcare profile.",
    );
  }
  if (!healthcareLocal) {
    if (process.env.OPENWORK_HEALTHCARE_OPENAI_API_KEY) {
      throw new Error(
        "Set OPENWORK_HEALTHCARE_LOCAL to 1 to use the healthcare project key.",
      );
    }
    return false;
  }
  systemHomePath ??= process.env.HOME?.trim() || app.getPath("home");
  const key = process.env.OPENWORK_HEALTHCARE_OPENAI_API_KEY?.trim();
  delete process.env.OPENWORK_HEALTHCARE_OPENAI_API_KEY;
  if (key) {
    assertProjectKey(key);
    projectKey = key;
    credentialSource = "environment";
  }
  const args = process.argv.slice(process.defaultApp ? 2 : 1);
  if (
    args[0] === "login" ||
    args.includes("--blank-slate") ||
    app.commandLine.hasSwitch("remote-debugging-port") ||
    app.commandLine.hasSwitch("remote-debugging-pipe")
  ) {
    throw new Error(
      "The local healthcare profile disables device login, blank-slate mode and remote debugging.",
    );
  }
  if (
    app.isPackaged &&
    (process.env.OPENWORK_ELECTRON_START_URL || process.env.ELECTRON_START_URL)
  ) {
    throw new Error(
      "The healthcare profile requires the bundled workspace interface.",
    );
  }
  const { prepareIsolatedDesktopState } =
    await import("./blank-slate-profile.mjs");
  const state = prepareIsolatedDesktopState(
    join(app.getPath("appData"), "OpenWork Healthcare"),
  );
  app.setPath("home", state.homePath);
  app.setPath("userData", state.userDataPath);
  app.commandLine.appendSwitch("disable-background-networking");
  return true;
}

export function healthcareOpenAIKey() {
  return projectKey;
}

export function healthcareHttpAllowed(rawUrl, ...approvedLocalUrls) {
  try {
    const url = new URL(rawUrl);
    if (
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      url.username ||
      url.password
    )
      return false;
    return approvedLocalUrls.some(
      (value) => value && new URL(value).origin === url.origin,
    );
  } catch {
    return false;
  }
}

/**
 * @param {import("electron").Session} session
 * @param {() => Promise<string | null>} currentLocalUrl
 * @param {string | null | undefined} developmentUi
 */
export function guardHealthcareSession(
  session,
  currentLocalUrl,
  developmentUi,
) {
  session.webRequest.onBeforeRequest((details, complete) => {
    if (!/^(?:https?|wss?):/.test(details.url)) return complete({});
    void currentLocalUrl().then(
      (localUrl) =>
        complete({
          cancel: !healthcareHttpAllowed(details.url, localUrl, developmentUi),
        }),
      () => complete({ cancel: true }),
    );
  });
  session.setSpellCheckerEnabled(false);
}
