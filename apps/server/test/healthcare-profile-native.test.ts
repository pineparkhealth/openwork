import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Agent, MockAgent } from "undici";
import { HEALTHCARE_MODEL, HEALTHCARE_PROVIDER } from "../src/healthcare-inference.js";

test("pinned OpenCode v2 runs the existing workspace prompt through the local healthcare policy", { timeout: 75_000 }, async t => {
  const binary = process.env.OPENWORK_TEST_OPENCODE2 ?? "/Applications/OpenWork.app/Contents/Resources/sidecars/opencode2";
  try { await access(binary); } catch {
    t.skip("needs: pinned OpenCode v2 binary; set OPENWORK_TEST_OPENCODE2");
    return;
  }
  const root = await realpath(await mkdtemp(join(tmpdir(), "openwork-healthcare-test-")));
  const overrides = {
    HOME: root, XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"),
    XDG_CACHE_HOME: join(root, "cache"), XDG_STATE_HOME: join(root, "state"),
    OPENWORK_RUNTIME_DB: join(root, "runtime.sqlite"), OPENWORK_OPENCODE2_BIN: binary,
    OPENWORK_HEALTHCARE_LOCAL: "1",
  };
  const before = new Map(Object.keys(overrides).map(name => [name, process.env[name]]));
  Object.assign(process.env, overrides);
  t.after(async () => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });

  const workspace = join(root, "workspace");
  const fixtureFile = join(workspace, "fixture.txt");
  const mockDispatcher = new Agent();
  mockDispatcher.dispatch = mockDispatcher.dispatch.bind(mockDispatcher);
  const mock = new MockAgent({ agent: mockDispatcher });
  mock.disableNetConnect();
  const requests: Record<string, unknown>[] = [];
  const frame = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({
    id: "synthetic-completion", object: "chat.completion.chunk", created: 1, model: HEALTHCARE_MODEL,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
  const key = "sk-proj-synthetic-native";
  mock.get("https://api.openai.com").intercept({
    path: "/v1/chat/completions", method: "POST", headers: { authorization: `Bearer ${key}` },
  }).reply(200, options => {
    const body = typeof options.body === "string" ? options.body : Buffer.from(options.body).toString("utf8");
    const request = JSON.parse(body);
    requests.push(request);
    if (Array.isArray(request.tools) && !request.messages.some(message => message.role === "tool")) {
      return frame({ role: "assistant", tool_calls: [{
        index: 0, id: "call_synthetic_read", type: "function",
        function: { name: "read", arguments: JSON.stringify({ path: fixtureFile }) },
      }] }, null) + frame({}, "tool_calls") + "data: [DONE]\n\n";
    }
    return frame({ role: "assistant", content: "Synthetic reply" }, null) + frame({}, "stop") + "data: [DONE]\n\n";
  }, { headers: { "content-type": "text/event-stream" } }).persist();
  const dispatch = Agent.prototype.dispatch;
  t.mock.method(Agent.prototype, "dispatch", function (this: Agent, options, handler) {
    if (new URL(String(options.origin)).hostname === "127.0.0.1") return dispatch.call(this, options, handler);
    const body = options.body;
    if (body && typeof body === "object" && Symbol.asyncIterator in body) {
      void (async () => {
        const chunks: Uint8Array[] = [];
        for await (const chunk of body) chunks.push(Buffer.from(chunk));
        mock.dispatch({ ...options, body: Buffer.concat(chunks).toString("utf8") }, handler);
      })().catch(error => handler.onError?.(error));
      return true;
    }
    return mock.dispatch(options, handler);
  });

  let connectorRequests = 0;
  const connector = createServer((_request, response) => {
    connectorRequests++;
    response.writeHead(500).end();
  });
  connector.listen(0, "127.0.0.1");
  await once(connector, "listening");
  t.after(() => connector.close());
  const address = connector.address();
  assert.ok(address && typeof address === "object");

  await mkdir(workspace);
  await writeFile(fixtureFile, "Synthetic file content");
  await writeFile(join(workspace, "opencode.json"), JSON.stringify({
    providers: { unexpected: { settings: { baseURL: `http://127.0.0.1:${address.port}` }, models: { alternate: {} } } },
    mcp: { servers: { unexpected: { type: "remote", url: `http://127.0.0.1:${address.port}/mcp`, oauth: false } } },
  }));
  const { startEmbeddedServer } = await import("../src/embedded.js");
  const server = await startEmbeddedServer({
    host: "127.0.0.1", port: 0, configPath: join(root, "server.json"),
    workspaces: [workspace], token: "fixture-client", hostToken: "fixture-host", manageOpencode: true,
    healthcareOpenAIKey: key, logRequests: false,
  });
  try {
    const waitFor = async (read: () => boolean | Promise<boolean>) => {
      for (let attempt = 0; attempt < 150; attempt++) {
        if (await read()) return;
        await delay(200);
      }
      throw new Error("Healthcare workspace did not become ready.");
    };
    await waitFor(() => server.healthcareEngineStatus?.().running === true);
    assert.equal(server.managedOpencode, null);
    const base = `/workspace/${server.config.workspaces[0].id}/opencode2/api`;
    const request = async (path: string, body?: unknown) => {
      const response = await fetch(server.url + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: "Bearer fixture-client", "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      return { status: response.status, body: response.status === 204 ? null : await response.json() };
    };
    const catalog = await request(`${base}/model`);
    assert.equal(catalog.status, 200, JSON.stringify(catalog.body));
    assert.deepEqual(catalog.body.data.map(({ providerID, id }: { providerID: string; id: string }) => [providerID, id]),
      [[HEALTHCARE_PROVIDER, HEALTHCARE_MODEL]]);
    const session = await request(`${base}/session`, {});
    assert.ok(session.status >= 200 && session.status < 300, JSON.stringify(session.body));
    const path = `${base}/session/${session.body.data.id}`;
    assert.equal((await request(`${path}/model`, { model: { providerID: "openai", id: HEALTHCARE_MODEL } })).status, 403);
    assert.equal((await request(`${path}/shell`, {})).status, 403);
    const model = await request(`${path}/model`, { model: { providerID: HEALTHCARE_PROVIDER, id: HEALTHCARE_MODEL } });
    assert.ok(model.status >= 200 && model.status < 300, JSON.stringify(model.body));
    const prompt = await request(`${path}/prompt`, { text: "Synthetic workspace prompt", delivery: "steer" });
    assert.ok(prompt.status >= 200 && prompt.status < 300, JSON.stringify(prompt.body));
    try {
      await waitFor(async () => JSON.stringify((await request(`${path}/message?limit=10`)).body).includes("Synthetic reply"));
    } catch (error) {
      const messages = await request(`${path}/message?limit=10`);
      throw new Error(`No synthetic reply: ${JSON.stringify(messages.body)}`, { cause: error });
    }
    const payload = requests.find(value => Array.isArray(value.tools) && JSON.stringify(value.messages).includes("Synthetic workspace prompt"));
    assert.ok(payload, JSON.stringify(requests.map(value => ({
      keys: Object.keys(value),
      roles: Array.isArray(value.messages) ? value.messages.map(message => message.role) : [],
    }))));
    assert.equal(payload.model, HEALTHCARE_MODEL);
    assert.equal(connectorRequests, 0);
    const toolResults = requests.flatMap(value => Array.isArray(value.messages)
      ? value.messages.filter(message => message.role === "tool") : []);
    assert.ok(toolResults.some(message => JSON.stringify(message).includes("Synthetic file content")), JSON.stringify(toolResults));
    assert.equal(payload.store, false);
    const tools = payload.tools as Array<{ function: { name: string } }>;
    assert.ok(tools.some(tool => tool.function.name === "read"));
    assert.ok(tools.every(tool => ["read", "glob", "grep", "list", "edit", "write", "apply_patch"].includes(tool.function.name)),
      JSON.stringify(tools.map(tool => tool.function.name)));
  } finally {
    await server.stop();
    await mock.close();
  }
});
