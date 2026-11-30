import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import {
  MACOS_MANAGED_UPDATE_DOMAIN,
  MACOS_MANAGED_UPDATE_PREFERENCE_KEY,
  macosManagedPreferencePaths,
  readMacosManagedUpdatePolicy,
} from "./managed-updates.mjs";

const execFileAsync = promisify(execFile);

function xmlPlist(entries) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${entries}
</dict>
</plist>
`;
}

async function writePlist(filePath, entries, { binary = false } = {}) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, xmlPlist(entries), "utf8");
  if (binary) {
    await execFileAsync("/usr/bin/plutil", ["-convert", "binary1", filePath]);
  }
}

describe("macosManagedPreferencePaths", () => {
  it("lists machine-level and MDM preference paths in precedence order and excludes user ~/Library/Preferences", () => {
    const paths = macosManagedPreferencePaths({
      domain: MACOS_MANAGED_UPDATE_DOMAIN,
      username: "alice",
    });
    assert.deepEqual(paths, [
      "/Library/Managed Preferences/com.differentai.openwork.plist",
      "/Library/Managed Preferences/alice/com.differentai.openwork.plist",
      "/Library/Preferences/com.differentai.openwork.plist",
    ]);
  });

  it("omits the user-scoped managed path when username contains path traversal or invalid characters", () => {
    for (const username of ["", ".", "..", "../root", "a/b", "alice bob"]) {
      const paths = macosManagedPreferencePaths({
        domain: MACOS_MANAGED_UPDATE_DOMAIN,
        username,
      });
      assert.deepEqual(paths, [
        "/Library/Managed Preferences/com.differentai.openwork.plist",
        "/Library/Preferences/com.differentai.openwork.plist",
      ]);
    }
  });
});

describe("readMacosManagedUpdatePolicy", () => {
  it("returns unmanaged off macOS without inspecting plists", async () => {
    let called = false;
    for (const platform of ["linux", "win32"]) {
      const policy = await readMacosManagedUpdatePolicy({
        platform,
        fileExists: () => {
          called = true;
          return true;
        },
        execPlist: async () => {
          called = true;
          return { stdout: "managed\n" };
        },
      });
      assert.deepEqual(policy, { managed: false, mode: "self", source: null });
    }
    assert.equal(called, false);
  });

  it("reads binary and XML plists via real plutil on macOS, including plists with date/data keys", {
    skip: process.platform !== "darwin",
  }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "openwork-managed-prefs-"));
    try {
      const managedDir = path.join(root, "Managed Preferences");
      const machineDir = path.join(root, "Preferences");
      const domain = "com.differentai.openwork";

      // Absent -> unmanaged
      assert.deepEqual(
        await readMacosManagedUpdatePolicy({
          platform: "darwin",
          domain,
          username: "alice",
          managedPreferencesDir: managedDir,
          machinePreferencesDir: machineDir,
        }),
        { managed: false, mode: "self", source: null },
      );

      // Machine-wide /Library/Preferences binary plist with unrelated date/data keys -> managed
      const machinePlist = path.join(machineDir, `${domain}.plist`);
      await writePlist(
        machinePlist,
        `  <key>${MACOS_MANAGED_UPDATE_PREFERENCE_KEY}</key>
  <string>managed</string>
  <key>DeployedAt</key>
  <date>2026-11-30T12:00:00Z</date>
  <key>OpaqueBlob</key>
  <data>YWJj</data>`,
        { binary: true },
      );
      assert.deepEqual(
        await readMacosManagedUpdatePolicy({
          platform: "darwin",
          domain,
          username: "alice",
          managedPreferencesDir: managedDir,
          machinePreferencesDir: machineDir,
        }),
        { managed: true, mode: "managed", source: machinePlist },
      );

      // User-scoped MDM profile overrides /Library/Preferences
      const userManagedPlist = path.join(managedDir, "alice", `${domain}.plist`);
      await writePlist(
        userManagedPlist,
        `  <key>${MACOS_MANAGED_UPDATE_PREFERENCE_KEY}</key>
  <string>self</string>`,
      );
      assert.deepEqual(
        await readMacosManagedUpdatePolicy({
          platform: "darwin",
          domain,
          username: "alice",
          managedPreferencesDir: managedDir,
          machinePreferencesDir: machineDir,
        }),
        { managed: false, mode: "self", source: userManagedPlist },
      );

      // Device-level MDM profile overrides user-scoped MDM profile (case-insensitive)
      const deviceManagedPlist = path.join(managedDir, `${domain}.plist`);
      await writePlist(
        deviceManagedPlist,
        `  <key>${MACOS_MANAGED_UPDATE_PREFERENCE_KEY}</key>
  <string>MANAGED</string>`,
        { binary: true },
      );
      assert.deepEqual(
        await readMacosManagedUpdatePolicy({
          platform: "darwin",
          domain,
          username: "alice",
          managedPreferencesDir: managedDir,
          machinePreferencesDir: machineDir,
        }),
        { managed: true, mode: "managed", source: deviceManagedPlist },
      );

      // Non-string values (boolean/integer) do not match "managed"
      await writePlist(
        deviceManagedPlist,
        `  <key>${MACOS_MANAGED_UPDATE_PREFERENCE_KEY}</key>
  <true/>`,
      );
      assert.deepEqual(
        await readMacosManagedUpdatePolicy({
          platform: "darwin",
          domain,
          username: "alice",
          managedPreferencesDir: managedDir,
          machinePreferencesDir: machineDir,
        }),
        { managed: false, mode: "self", source: deviceManagedPlist },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
