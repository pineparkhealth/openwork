import { ApiError } from "./errors.js";
import { healthcareModelAllowed } from "./healthcare-inference.js";

const externalRoutes = /^\/(?:den-session|cloud-[^/]+|desktop-cloud-sync|anonymous-inference|claude-code|mcp(?:-apps|-oauth)?|opencode-import)(?:\/|$)/;
const hostIntegrations = /^\/(?:experimental\/(?:connect|extensions|file-send)|diagnostics\/agent-context|sandbox-status\/prepare)(?:\/|$)/;
const nativeManagement = /^\/(?:api\/)?(?:experimental\/)?(?:integration|credential|config|auth)(?:\/|$)/;
const executionRoutes = /\/(?:command|shell|pty|persistent-pty|terminal)(?:\/|$)/;
const modelRoute = /^\/opencode2\/api\/(?:experimental\/)?session\/[^/]+\/model\/?$/;

function denied(): never {
  throw new ApiError(403, "healthcare_profile_denied", "This action is blocked by the local healthcare profile.");
}

export function assertHealthcareRoute(method: string, rawPath: string): void {
  const path = decodeURIComponent(rawPath).replace(/^(?:\/workspace\/[^/]+){1,2}(?=\/)/, "");
  const read = method === "GET" || method === "HEAD";
  if (/^\/opencode(?:\/|$)/.test(path) || externalRoutes.test(path) || hostIntegrations.test(path)) denied();
  if (!read && /\/(?:providers|disabled-providers|sandbox-settings|engine-v2-preview)(?:\/|$)/.test(path)) denied();
  if (!path.startsWith("/opencode2/")) return;
  const enginePath = path.slice("/opencode2".length);
  if (executionRoutes.test(enginePath) || /^(?:\/api)?(?:\/experimental)?\/mcp(?:\/|$)/.test(enginePath)
    || (!read && nativeManagement.test(enginePath))) denied();
}

export async function assertHealthcareModelSelection(request: Request, mountPath: string): Promise<void> {
  if (request.method === "GET" || request.method === "HEAD" || !modelRoute.test(decodeURIComponent(mountPath))) return;
  const body: unknown = await request.clone().json().catch(() => null);
  if (!body || typeof body !== "object" || !("model" in body) || !healthcareModelAllowed(body.model)) denied();
}
