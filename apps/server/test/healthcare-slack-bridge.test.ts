import assert from "node:assert/strict";
import { test } from "node:test";
import healthcareSlackPlugin from "../src/opencode-plugins/openwork-healthcare-slack-v2.js";
import { createHealthcareSlackBridge } from "../src/healthcare-slack-bridge.js";

type RegisteredTool = {
  name: string;
  execute(
    input: unknown,
    call: { signal: AbortSignal },
  ): Promise<{ content: { type: "text"; text: string }[] }>;
};

function slackResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

async function registerTools(options: { url: string; token: string }) {
  const tools = new Map<string, RegisteredTool>();
  const stop = await healthcareSlackPlugin.setup({
    options,
    tool: {
      async transform(callback) {
        callback({ add: (tool) => tools.set(tool.name, tool) });
        return { async dispose() { tools.clear(); } };
      },
    },
  });
  return { tools, stop };
}

test("healthcare Slack tools read only channels the bot has joined", async () => {
  const apiCalls: { method: string; authorization: string | null }[] = [];
  const bridge = await createHealthcareSlackBridge(
    () => "xoxb-synthetic-test-token",
    async (url, init) => {
      const method = new URL(String(url)).pathname.split("/").at(-1) ?? "";
      const headers = new Headers(init?.headers);
      apiCalls.push({ method, authorization: headers.get("authorization") });
      if (method === "conversations.list") {
        return slackResponse({
          ok: true,
          channels: [
            {
              id: "C_MEMBER",
              name: "new-patients-enrollment",
              is_member: true,
              is_archived: false,
            },
            {
              id: "C_NOT_MEMBER",
              name: "company-announcements",
              is_member: false,
              is_archived: false,
            },
          ],
          response_metadata: { next_cursor: "" },
        });
      }
      if (method === "conversations.history") {
        return slackResponse({
          ok: true,
          messages: [
            {
              type: "message",
              subtype: "channel_join",
              text: "joined the channel",
              ts: "1796151601.000000",
            },
            {
              type: "message",
              user: "U_PATIENT_OPS",
              text: "Synthetic enrollment is ready for review.",
              ts: "1796151600.000000",
            },
          ],
        });
      }
      throw new Error(`Unexpected Slack API method: ${method}`);
    },
  );
  const registered = await registerTools(bridge);
  try {
    const listTool = registered.tools.get("slack_list_channels");
    assert.ok(listTool);
    const listed = await listTool.execute({}, { signal: new AbortController().signal });
    assert.deepEqual(JSON.parse(listed.content[0]?.text ?? "null").channels, [
      { id: "C_MEMBER", name: "new-patients-enrollment" },
    ]);

    const readTool = registered.tools.get("slack_read_channel");
    assert.ok(readTool);
    const read = await readTool.execute(
      { channel: "new patients enrollment", limit: 1 },
      { signal: new AbortController().signal },
    );
    const result = JSON.parse(read.content[0]?.text ?? "null");
    assert.equal(result.channel.name, "new-patients-enrollment");
    assert.deepEqual(result.messages, [
      {
        timestamp: "1796151600.000000",
        postedAt: "2026-12-01T19:00:00.000Z",
        text: "Synthetic enrollment is ready for review.",
        userId: "U_PATIENT_OPS",
        botId: null,
        threadTimestamp: null,
        replyCount: 0,
      },
    ]);
    assert.ok(
      apiCalls.every(
        (call) => call.authorization === "Bearer xoxb-synthetic-test-token",
      ),
    );

    await assert.rejects(
      readTool.execute(
        { channel: "company-announcements", limit: 1 },
        { signal: new AbortController().signal },
      ),
      /Invite the connected Slack bot/,
    );
  } finally {
    await registered.stop();
    await bridge.close();
  }
});

test("healthcare Slack tools direct an unconfigured user to Settings", async () => {
  const bridge = await createHealthcareSlackBridge(
    () => null,
    async () => {
      throw new Error("Slack should not be called without a saved token");
    },
  );
  const registered = await registerTools(bridge);
  try {
    const tool = registered.tools.get("slack_list_channels");
    assert.ok(tool);
    await assert.rejects(
      tool.execute({}, { signal: new AbortController().signal }),
      /Connect Slack in Settings/,
    );
  } finally {
    await registered.stop();
    await bridge.close();
  }
});
