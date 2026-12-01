export const UPDATE_POLICY_PENDING_MESSAGE = "Updates will be available after your organization is connected";

/**
 * Device settings are authoritative even when they explicitly enable updates.
 * @returns {{ managed: boolean, pending: boolean, policySource: "device" | "den" | null }}
 */
export function resolveUpdatePolicy(device, denMode, distribution) {
  if (device?.managed === true) return { managed: true, pending: false, policySource: "device" };
  if (device?.mode === "in_app" && device.source) return { managed: false, pending: false, policySource: "device" };
  if (denMode === "managed" || denMode === "in_app") return { managed: denMode === "managed", pending: false, policySource: "den" };
  return { managed: false, pending: distribution === "enterprise", policySource: null };
}

export function createUpdatePolicyReader({ readDevice, readDen, distribution }) {
  return async () => {
    const device = await Promise.resolve().then(readDevice).catch(() => null);
    if (device?.managed || (device?.mode === "in_app" && device.source)) return resolveUpdatePolicy(device, null, distribution);
    const mode = await Promise.resolve().then(readDen).catch(() => null);
    return resolveUpdatePolicy(device, mode, distribution);
  };
}
