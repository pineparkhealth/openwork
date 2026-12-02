import { randomBytes, timingSafeEqual } from "node:crypto";
import { LOCAL_HEALTHCARE_MODEL, LOCAL_HEALTHCARE_MODEL_LABEL } from "@openwork/types/desktop-ipc";
import { Agent, fetch as directFetch } from "undici";
import { serve } from "./serve-node.js";
import type { OpencodeV2ProviderSpec } from "./managed-opencode-v2.js";

export const HEALTHCARE_PROVIDER = LOCAL_HEALTHCARE_MODEL.providerID;
export const HEALTHCARE_MODEL = LOCAL_HEALTHCARE_MODEL.modelID;
const endpoint = "https://api.openai.com/v1/chat/completions";
const maxRequestBytes = 16 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function assertHealthcareProjectKey(key: string): void {
  if (!key || !/^sk-proj-[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error("Healthcare profile requires a project OpenAI key in OPENWORK_HEALTHCARE_OPENAI_API_KEY.");
  }
}

export function healthcareModelAllowed(value: unknown): boolean {
  return isRecord(value) && value.providerID === HEALTHCARE_PROVIDER && value.id === HEALTHCARE_MODEL;
}

async function readPayload(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxRequestBytes) return null;
      chunks.push(chunk.value);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } catch {
    return null;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export function healthcareInferenceHandler(key: string, localToken: string, send: typeof directFetch) {
  const expected = Buffer.from(`Bearer ${localToken}`);
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/v1/chat/completions" || url.search || request.headers.has("origin")) {
      return new Response(null, { status: 404 });
    }
    const given = Buffer.from(request.headers.get("authorization") ?? "");
    if (given.length !== expected.length || !timingSafeEqual(expected, given)) {
      return new Response(null, { status: 401 });
    }
    const payload = await readPayload(request);
    if (!isRecord(payload) || payload.model !== HEALTHCARE_MODEL || !Array.isArray(payload.messages)
      || "web_search_options" in payload
      || ("tools" in payload && (!Array.isArray(payload.tools) || payload.tools.some(tool => !isRecord(tool) || tool.type !== "function")))) {
      return Response.json({ error: { message: "This inference request is blocked by the healthcare profile." } }, { status: 400 });
    }
    try {
      const upstream = await send(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(300_000)]),
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ ...payload, store: false }),
      });
      if (upstream.ok) {
        const reader = upstream.body?.getReader();
        const stream = reader ? new ReadableStream<Uint8Array>({
          async pull(controller) {
            const chunk = await reader.read();
            if (chunk.done) controller.close();
            else controller.enqueue(chunk.value);
          },
          cancel: (reason) => reader.cancel(reason),
        }) : null;
        return new Response(stream, {
          status: upstream.status,
          headers: { "content-type": upstream.headers.get("content-type") ?? "application/json", "cache-control": "no-store" },
        });
      }
      void upstream.body?.cancel().catch(() => undefined);
      const status = upstream.status >= 400 ? upstream.status : 502;
      return Response.json({ error: { message: "OpenAI could not complete the request. Check the project key, model access, and limits." } }, { status });
    } catch {
      return Response.json({ error: { message: "Could not connect directly to OpenAI." } }, { status: 502 });
    }
  };
}

export async function startHealthcareInference(key: string) {
  const token = randomBytes(32).toString("base64url");
  const dispatcher = new Agent({ connect: { rejectUnauthorized: true } });
  const server = await serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: healthcareInferenceHandler(key, token, (url, init) => directFetch(url, { ...init, dispatcher })),
  }).catch(async error => { await dispatcher.destroy(); throw error; });
  const provider: OpencodeV2ProviderSpec = {
    id: HEALTHCARE_PROVIDER,
    name: "OpenAI (direct)",
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    apiKey: token,
    models: [{ id: HEALTHCARE_MODEL, name: LOCAL_HEALTHCARE_MODEL_LABEL }],
  };
  return { provider, async close() { await Promise.all([server.stop(), dispatcher.destroy()]); } };
}
