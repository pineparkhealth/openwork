import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const UPDATE_GRACE_FILENAME = "desktop-update-grace.json";
export const PRE_ROLLOUT_ACTIVATION_CUTOFF = "2026-12-01T00:00:00.000Z";

function eligibleActivation(activation, webOrigin, apiOrigin) {
  const stamp = activation?.activatedAt;
  if (typeof stamp !== "string") return null;
  const time = Date.parse(stamp);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== stamp || time >= Date.parse(PRE_ROLLOUT_ACTIVATION_CUTOFF)) return null;
  try {
    return apiOrigin && new URL(activation.denBaseUrl).origin === webOrigin ? { stamp, webOrigin, apiOrigin } : null;
  } catch {
    return null;
  }
}

export function createUpdateGraceStore(file) {
  /** @type {ReturnType<typeof eligibleActivation>} */
  let granted = null;
  /** @type {Promise<void> | undefined} */
  let consuming;
  return {
    async initialize(activation, webOrigin, apiOrigin) {
      const eligible = eligibleActivation(activation, webOrigin, apiOrigin);
      try {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, JSON.stringify(eligible), { flag: "wx", mode: 0o600 }).catch(error => {
          if (error?.code !== "EEXIST") throw error;
        });
        const decision = JSON.parse(await readFile(file, "utf8"));
        granted = eligible && decision?.stamp === eligible.stamp && decision?.webOrigin === eligible.webOrigin && decision?.apiOrigin === eligible.apiOrigin ? eligible : null;
      } catch {
        granted = null;
      }
    },
    allows(activation, webOrigin, apiOrigin) {
      const eligible = eligibleActivation(activation, webOrigin, apiOrigin);
      return granted !== null && eligible !== null && granted.stamp === eligible.stamp
        && granted.webOrigin === eligible.webOrigin && granted.apiOrigin === eligible.apiOrigin;
    },
    async consume() {
      if (consuming) return consuming;
      if (!granted) return;
      granted = null;
      consuming = writeFile(`${file}.tmp`, "null", { mode: 0o600 }).then(() => rename(`${file}.tmp`, file));
      return consuming;
    },
  };
}
