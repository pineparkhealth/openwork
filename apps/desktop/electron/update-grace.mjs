import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const UPDATE_GRACE_FILENAME = "desktop-update-grace.json";
export const PRE_ROLLOUT_ACTIVATION_CUTOFF = "2026-12-01T00:00:00.000Z";

function eligibleActivation(activation, origin) {
  const stamp = activation?.activatedAt;
  if (typeof stamp !== "string") return null;
  const time = Date.parse(stamp);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== stamp || time >= Date.parse(PRE_ROLLOUT_ACTIVATION_CUTOFF)) return null;
  try {
    return new URL(activation.denBaseUrl).origin === origin ? { stamp, origin } : null;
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
    async initialize(activation, origin) {
      const eligible = eligibleActivation(activation, origin);
      try {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, JSON.stringify(eligible), { flag: "wx", mode: 0o600 }).catch(error => {
          if (error?.code !== "EEXIST") throw error;
        });
        const decision = JSON.parse(await readFile(file, "utf8"));
        granted = eligible && decision?.stamp === eligible.stamp && decision?.origin === eligible.origin ? eligible : null;
      } catch {
        granted = null;
      }
    },
    allows(activation, origin) {
      return granted !== null && granted.stamp === activation?.activatedAt
        && granted.origin === eligibleActivation(activation, origin)?.origin;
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
