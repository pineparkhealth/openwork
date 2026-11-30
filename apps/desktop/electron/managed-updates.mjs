import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const MACOS_MANAGED_UPDATE_DOMAIN = "com.differentai.openwork";
export const MACOS_MANAGED_UPDATE_PREFERENCE_KEY = "OpenWorkUpdateMode";
export const MACOS_MANAGED_UPDATE_MODE_MANAGED = "managed";
export const MANAGED_UPDATES_REASON = "managed";
export const MANAGED_UPDATES_MESSAGE = "Updates are managed by your IT team";

const SAFE_USERNAME_PATTERN = /^[A-Za-z0-9._-]+$/;

/** @typedef {{ managed: boolean, mode: "managed" | "self", source: string | null }} ManagedUpdatePolicy */
/** @typedef {(file: string, args: string[], options: { timeout: number }) => Promise<{ stdout: string }>} PlistExec */

function resolveCurrentUsername() {
  try {
    return os.userInfo().username;
  } catch {
    return "";
  }
}

/**
 * Ordered machine-level and MDM preference plists on macOS.
 * Never includes user-writable ~/Library/Preferences so user settings cannot
 * enable or disable IT-managed updates.
 *
 * @param {{
 *   domain?: string,
 *   username?: string | null,
 *   managedPreferencesDir?: string,
 *   machinePreferencesDir?: string,
 * }} [options]
 * @returns {string[]}
 */
export function macosManagedPreferencePaths({
  domain = MACOS_MANAGED_UPDATE_DOMAIN,
  username = resolveCurrentUsername(),
  managedPreferencesDir = "/Library/Managed Preferences",
  machinePreferencesDir = "/Library/Preferences",
} = {}) {
  const filename = `${domain}.plist`;
  const paths = [path.join(managedPreferencesDir, filename)];
  if (typeof username === "string" && SAFE_USERNAME_PATTERN.test(username) && username !== "." && username !== "..") {
    paths.push(path.join(managedPreferencesDir, username, filename));
  }
  paths.push(path.join(machinePreferencesDir, filename));
  return paths;
}

/**
 * @param {string} plistPath
 * @param {PlistExec} execPlist
 * @returns {Promise<string | null>}
 */
async function readPlistRawValue(plistPath, execPlist) {
  try {
    const { stdout } = await execPlist(
      "/usr/bin/plutil",
      ["-extract", MACOS_MANAGED_UPDATE_PREFERENCE_KEY, "raw", "-o", "-", plistPath],
      { timeout: 2_000 },
    );
    const trimmed = String(stdout ?? "").trim();
    return trimmed || null;
  } catch {
    return null;
  }
}

/**
 * Reads the machine-level macOS managed update preference.
 * Runs locally and offline with no network or Den dependency.
 *
 * @param {{
 *   platform?: string,
 *   domain?: string,
 *   username?: string | null,
 *   managedPreferencesDir?: string,
 *   machinePreferencesDir?: string,
 *   fileExists?: (filePath: string) => boolean,
 *   execPlist?: PlistExec,
 * }} [options]
 * @returns {Promise<ManagedUpdatePolicy>}
 */
export async function readMacosManagedUpdatePolicy({
  platform = process.platform,
  domain = MACOS_MANAGED_UPDATE_DOMAIN,
  username,
  managedPreferencesDir,
  machinePreferencesDir,
  fileExists = existsSync,
  execPlist = run,
} = {}) {
  if (platform !== "darwin") {
    return { managed: false, mode: "self", source: null };
  }

  const candidatePaths = macosManagedPreferencePaths({
    domain,
    ...(username !== undefined ? { username } : {}),
    ...(managedPreferencesDir !== undefined ? { managedPreferencesDir } : {}),
    ...(machinePreferencesDir !== undefined ? { machinePreferencesDir } : {}),
  });

  for (const plistPath of candidatePaths) {
    if (!fileExists(plistPath)) continue;
    const rawValue = await readPlistRawValue(plistPath, execPlist);
    if (rawValue === null) continue;
    const normalized = rawValue.toLowerCase();
    if (normalized === MACOS_MANAGED_UPDATE_MODE_MANAGED) {
      return { managed: true, mode: "managed", source: plistPath };
    }
    return { managed: false, mode: "self", source: plistPath };
  }

  return { managed: false, mode: "self", source: null };
}
