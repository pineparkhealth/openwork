import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createUpdateGraceStore, PRE_ROLLOUT_ACTIVATION_CUTOFF, UPDATE_GRACE_FILENAME } from "./update-grace.mjs";
import { createUpdatePolicyReader } from "./update-policy.mjs";

const origin = "https://den.example.test";
const apiOrigin = "https://api.den.example.test";
const legacy = { activatedAt: "2026-11-30T12:00:00.000Z", denBaseUrl: origin };
const fresh = { ...legacy, activatedAt: PRE_ROLLOUT_ACTIVATION_CUTOFF };

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), "openwork-update-grace-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, UPDATE_GRACE_FILENAME);
}

for (const activation of [undefined, fresh, { ...legacy, activatedAt: "invalid" }, { ...legacy, denBaseUrl: "https://other.example.test" }]) {
  test(`no grace for missing, fresh or untrusted evidence: ${JSON.stringify(activation)}`, async t => {
    const file = await setup(t);
    await createUpdateGraceStore(file).initialize(activation, origin, apiOrigin);
    const restarted = createUpdateGraceStore(file);
    await restarted.initialize(legacy, origin, apiOrigin);
    assert.equal(restarted.allows(legacy, origin, apiOrigin), false, "the original denial is not recalculated");
  });
}

test("an unreadable or invalid decision does not grant grace", async t => {
  const file = await setup(t);
  await writeFile(file, "{");
  const store = createUpdateGraceStore(file);
  await store.initialize(legacy, origin, apiOrigin);
  assert.equal(store.allows(legacy, origin, apiOrigin), false);
});

for (const answer of ["managed", "in_app"]) {
  test(`grace ends permanently when Den answers ${answer}`, async t => {
    const file = await setup(t);
    const store = createUpdateGraceStore(file);
    await store.initialize(legacy, origin, apiOrigin);
    const restarted = createUpdateGraceStore(file);
    await restarted.initialize(legacy, origin, apiOrigin);
    assert.equal(restarted.allows(legacy, origin, apiOrigin), true);
    assert.equal(restarted.allows(fresh, origin, apiOrigin), false);
    assert.equal(restarted.allows(legacy, "https://other.example.test", apiOrigin), false);
    assert.equal(restarted.allows(legacy, origin, "https://other.example.test"), false);
    let mode = null;
    let device = null;
    const read = createUpdatePolicyReader({ distribution: "enterprise", readDevice: () => device,
      readDen: () => mode, allowsGrace: () => restarted.allows(legacy, origin, apiOrigin) });
    assert.deepEqual(await read(), { managed: false, pending: false, policySource: null });
    device = { managed: true, mode: "managed", source: "fixture" };
    assert.equal((await read()).managed, true);
    device = { managed: false, mode: "in_app", source: "fixture" };
    assert.equal((await read()).policySource, "device");
    device = null;
    await restarted.consume();
    mode = answer;
    assert.deepEqual(await read(), { managed: answer === "managed", pending: false, policySource: "den" });
    mode = null;
    assert.equal((await read()).pending, true);
    const afterReset = createUpdateGraceStore(file);
    await afterReset.initialize(legacy, origin, apiOrigin);
    assert.equal(afterReset.allows(legacy, origin, apiOrigin), false, "a reinstall or data clear that preserves the receipt cannot reopen grace");
    for (const distribution of ["public", "cloud"]) {
      const publicRead = createUpdatePolicyReader({ distribution, readDevice: () => null, readDen: () => null });
      assert.equal((await publicRead()).pending, false);
    }
  });
}
