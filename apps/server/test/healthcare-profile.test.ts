import assert from "node:assert/strict";
import { test } from "node:test";
import { MockAgent, fetch } from "undici";
import { assertHealthcareProjectKey, HEALTHCARE_MODEL, HEALTHCARE_PROVIDER, healthcareInferenceHandler } from "../src/healthcare-inference.js";
import { assertHealthcareModelSelection, assertHealthcareRoute } from "../src/healthcare-policy.js";
import { ApiError } from "../src/errors.js";

const key = "sk-proj-synthetic-fixture";
const token = "fixture-loopback-token";
const completion = { model: HEALTHCARE_MODEL, messages: [{ role: "user", content: "Synthetic prompt" }] };

test("healthcare inference uses only the pinned OpenAI endpoint with the project key and storage disabled", async t => {
  assert.throws(() => assertHealthcareProjectKey(""));
  assert.throws(() => assertHealthcareProjectKey("sk-fixture-legacy"));
  assert.doesNotThrow(() => assertHealthcareProjectKey(key));
  const mock = new MockAgent();
  mock.disableNetConnect();
  t.after(() => mock.close());
  const handler = healthcareInferenceHandler(key, token, (url, init) => fetch(url, { ...init, dispatcher: mock }));
  const request = (body: unknown, path = "/v1/chat/completions", headers = {}) => new Request(`http://127.0.0.1${path}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body),
  });
  assert.equal((await handler(request(completion, "/v1/responses"))).status, 404);
  assert.equal((await handler(request(completion, "/v1/chat/completions?key=value"))).status, 404);
  assert.equal((await handler(request(completion, undefined, { origin: "https://example.test" }))).status, 404);
  assert.equal((await handler(request(completion, undefined, { authorization: "Bearer invalid" }))).status, 401);
  assert.equal((await handler(request({ ...completion, model: "another-model" }))).status, 400);
  assert.equal((await handler(request({ ...completion, web_search_options: {} }))).status, 400);
  assert.equal((await handler(request({ ...completion, tools: [{ type: "web_search" }] }))).status, 400);

  const openai = mock.get("https://api.openai.com");
  openai.intercept({
    path: "/v1/chat/completions", method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ ...completion, store: false }),
  }).reply(200, "data: synthetic\n\n", { headers: { "content-type": "text/event-stream" } });
  const reply = await handler(request({ ...completion, store: true }, undefined, { "openai-project": "ignored" }));
  assert.equal(reply.status, 200);
  assert.equal(await reply.text(), "data: synthetic\n\n");
  openai.intercept({ path: "/v1/chat/completions", method: "POST" })
    .reply(307, "", { headers: { location: "https://example.test/redirect" } });
  assert.equal((await handler(request(completion))).status, 502);
  mock.assertNoPendingInterceptors();
});

test("healthcare workspace routes admit the pinned model and reject cloud and engine escape routes", async () => {
  const path = "/workspace/ws_fixture/opencode2/api/session/ses_fixture";
  const assertRoute = async (route: string, body: unknown = {}, method = "POST") => {
    assertHealthcareRoute(method, route);
    const request = new Request(`http://127.0.0.1${route}`, { method, body: method === "GET" ? undefined : JSON.stringify(body) });
    await assertHealthcareModelSelection(request, route.replace(/^\/workspace\/[^/]+/, ""));
  };
  await assertRoute(`${path}/model`, { model: { providerID: HEALTHCARE_PROVIDER, id: HEALTHCARE_MODEL } });
  await assertRoute(`${path}/prompt`, { text: "Synthetic workspace task" });
  for (const [route, body] of [
    [`${path}/model`, { model: { providerID: "openai", id: HEALTHCARE_MODEL } }],
    [`${path}/model`, { model: { providerID: HEALTHCARE_PROVIDER, id: "another-model" } }],
    [`${path}/shell`, {}], [`${path}/command`, {}],
    ["/workspace/ws_fixture/opencode/session", {}],
    ["/workspace/ws_fixture/opencode2/api/integration/openai/connect", {}],
    ["/workspace/ws_fixture/opencode2/api/experimental/%6dcp/sample", {}],
    ["/workspace/ws_fixture/mcp/managed", {}],
    ["/workspace/ws_fixture/desktop-cloud-sync", {}],
    ["/workspace/ws_fixture/workspace/ws_fixture/desktop-cloud-sync", {}],
    ["/workspace/ws_fixture/diagnostics/agent-context", {}],
    ["/workspace/ws_fixture/sandbox-status/prepare", {}],
    ["/den-session", {}], ["/cloud-provider-sync/run", {}],
    ["/anonymous-inference/v1/chat/completions", {}],
  ] as const) {
    await assert.rejects(assertRoute(route, body), (error: unknown) =>
      error instanceof ApiError && error.status === 403 && error.code === "healthcare_profile_denied");
  }
});
