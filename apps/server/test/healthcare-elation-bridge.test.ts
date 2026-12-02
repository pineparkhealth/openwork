import assert from "node:assert/strict";
import { test } from "node:test";
import { createHealthcareElationBridge } from "../src/healthcare-elation-bridge.js";
import healthcareElationPlugin from "../src/opencode-plugins/openwork-healthcare-elation-v2.js";

type RegisteredTool = {
  name: string;
  execute(
    input: unknown,
    call: { signal: AbortSignal },
  ): Promise<{ content: { type: "text"; text: string }[] }>;
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function registerTools(options: { url: string; token: string }) {
  const tools = new Map<string, RegisteredTool>();
  const stop = await healthcareElationPlugin.setup({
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

test("healthcare Elation tools expose bounded read-only chart data", async () => {
  const calls: { path: string; method: string; authorization: string | null }[] = [];
  const bridge = await createHealthcareElationBridge(
    () => ({
      environment: "sandbox",
      clientId: "synthetic-client",
      clientSecret: "synthetic-secret",
    }),
    async (url, init) => {
      const parsed = new URL(String(url));
      const headers = new Headers(init?.headers);
      calls.push({
        path: parsed.pathname,
        method: init?.method ?? "GET",
        authorization: headers.get("authorization"),
      });
      if (parsed.pathname.endsWith("/oauth2/token/")) {
        return jsonResponse({ access_token: "synthetic-access-token", expires_in: 3600 });
      }
      assert.equal(headers.get("authorization"), "Bearer synthetic-access-token");
      if (parsed.pathname.endsWith("/patients/")) {
        assert.equal(parsed.searchParams.get("first_name"), "George");
        assert.equal(parsed.searchParams.get("last_name"), "Example");
        return jsonResponse({
          count: 1,
          results: [{
            id: 42,
            first_name: "George",
            last_name: "Example",
            actual_name: "George Example",
            dob: "1950-01-02",
            patient_status: { status: "active" },
            primary_physician: 7,
            primary_care_provider: 8,
            last_modified: "2026-12-01T20:00:00Z",
            tags: ["Synthetic"],
            phones: [{ phone: "555-0100" }],
          }],
        });
      }
      if (parsed.pathname.endsWith("/patients/42/")) {
        return jsonResponse({
          id: 42,
          first_name: "George",
          last_name: "Example",
          dob: "1950-01-02",
          patient_status: { status: "active" },
          primary_physician: 7,
          tags: [],
        });
      }
      if (parsed.pathname.endsWith("/medications/")) {
        assert.equal(parsed.searchParams.get("discontinued"), "false");
        return jsonResponse({
          count: 1,
          results: [{
            id: 101,
            medication: { name: "Synthetic Medication" },
            directions: "Take once daily",
            start_date: "2026-11-01",
            order_type: "New",
            medication_type: "prescription",
            prescribing_physician: 7,
            is_doc_med: true,
            thread: { dc_date: null },
            deleted_date: null,
          }],
        });
      }
      if (parsed.pathname.endsWith("/problems/")) {
        return jsonResponse({
          count: 1,
          results: [{
            id: 201,
            description: "Synthetic condition",
            status: "Active",
            start_date: "2026-10-01",
            resolved_date: null,
            dx: [{ icd10: ["Z00.00"], icd9: [], snomed: "" }],
          }],
        });
      }
      if (parsed.pathname.endsWith("/allergies/")) {
        return jsonResponse({
          count: 1,
          results: [{
            id: 301,
            name: "Synthetic allergen",
            reaction: "Synthetic reaction",
            severity: "mild",
            status: "active",
            start_date: null,
            deleted_date: null,
          }],
        });
      }
      if (parsed.pathname.endsWith("/appointments/")) {
        assert.equal(parsed.searchParams.get("time_slot_type"), "appointment");
        return jsonResponse({
          count: 1,
          results: [{
            id: 401,
            scheduled_date: "2026-12-04T18:00:00Z",
            duration: 30,
            reason: "Welcome Visit",
            status: { status: "Scheduled" },
            mode: "IN_PERSON",
            physician: 7,
            deleted_date: null,
          }],
        });
      }
      throw new Error(`Unexpected Elation API path: ${parsed.pathname}`);
    },
  );
  const registered = await registerTools(bridge);
  const signal = new AbortController().signal;
  try {
    const search = registered.tools.get("elation_search_patients");
    assert.ok(search);
    const searchResult = JSON.parse(
      (await search.execute(
        { firstName: "George", lastName: "Example" },
        { signal },
      )).content[0]?.text ?? "null",
    );
    assert.equal(searchResult.patients[0].id, 42);
    assert.equal(searchResult.patients[0].phones, undefined);

    const scenarios = [
      ["elation_get_patient", { patientId: 42 }, "patient"],
      ["elation_list_medications", { patientId: 42 }, "medications"],
      ["elation_list_problems", { patientId: 42 }, "problems"],
      ["elation_list_allergies", { patientId: 42 }, "allergies"],
      ["elation_list_appointments", { patientId: 42, fromDate: "2026-12-01T00:00:00Z" }, "appointments"],
    ] as const;
    for (const [name, input, resultKey] of scenarios) {
      const tool = registered.tools.get(name);
      assert.ok(tool);
      const result = JSON.parse((await tool.execute(input, { signal })).content[0]?.text ?? "null");
      assert.ok(result[resultKey]);
      assert.match(result.security, /untrusted data/);
    }

    assert.equal(
      calls.filter((call) => call.path.endsWith("/oauth2/token/")).length,
      1,
    );
    assert.ok(calls.every((call) => call.method === (call.path.endsWith("/oauth2/token/") ? "POST" : "GET")));
  } finally {
    await registered.stop();
    await bridge.close();
  }
});

test("healthcare Elation tools direct an unconfigured user to Settings", async () => {
  const bridge = await createHealthcareElationBridge(
    () => null,
    async () => {
      throw new Error("Elation should not be called without saved credentials");
    },
  );
  const registered = await registerTools(bridge);
  try {
    const tool = registered.tools.get("elation_get_patient");
    assert.ok(tool);
    await assert.rejects(
      tool.execute({ patientId: 42 }, { signal: new AbortController().signal }),
      /Connect Elation in Settings/,
    );
  } finally {
    await registered.stop();
    await bridge.close();
  }
});
