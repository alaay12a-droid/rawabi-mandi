import assert from "node:assert/strict";
import {
  PENDING_MAX_AGE_MS,
  looksLikeReferralCode,
  normalizeReferralCode,
  registerReferral,
  retryPendingReferral,
  type PendingReferral,
  type RegisterOutcome,
} from "../utils/referralRegistration.ts";

const BASE = "https://example.test";
const person = { code: "REF123456", phone: "512345678", name: "علي" };
const reply = (status: number, body: unknown = {}) => async () => ({ status, json: async () => body });

// ── code cleaning ──
assert.equal(normalizeReferralCode("  ref 123-456 "), "REF123456");
assert.equal(normalizeReferralCode(null), "");
assert.ok(looksLikeReferralCode("REF123456"));
assert.ok(!looksLikeReferralCode("ABC123456"));
assert.ok(!looksLikeReferralCode("REF"));
assert.ok(!looksLikeReferralCode(""));

// ── outcomes ──
assert.deepEqual(await registerReferral(reply(201), BASE, person), { kind: "done" });
assert.deepEqual(await registerReferral(reply(200, { alreadyReferred: true }), BASE, person), { kind: "done" });
const missing = await registerReferral(reply(404, { error: "كود الإحالة غير موجود" }), BASE, person);
assert.equal(missing.kind, "rejected");
assert.equal(missing.kind === "rejected" && missing.message, "كود الإحالة غير موجود");
assert.equal((await registerReferral(reply(403, { error: "off" }), BASE, person)).kind, "rejected");
assert.equal((await registerReferral(reply(400, { error: "لا يمكن إحالة نفسك" }), BASE, person)).kind, "rejected");
const noBody = await registerReferral(async () => ({ status: 404, json: async () => { throw new Error("no json"); } }), BASE, person);
assert.equal(noBody.kind === "rejected" && noBody.message.length > 0, true, "rejected always has a message");
assert.deepEqual(await registerReferral(reply(502), BASE, person), { kind: "retry" }, "server waking up → retry");
assert.deepEqual(await registerReferral(reply(500), BASE, person), { kind: "retry" });
assert.deepEqual(await registerReferral(reply(429), BASE, person), { kind: "retry" });
assert.deepEqual(
  await registerReferral(async () => { throw new Error("Network request failed"); }, BASE, person),
  { kind: "retry" },
  "offline → retry",
);

// request shape
let seen: { url: string; body: string } | null = null;
await registerReferral(async (url, init) => { seen = { url, body: init.body }; return { status: 201, json: async () => ({}) }; }, BASE, person);
assert.equal(seen!.url, `${BASE}/api/referrals/register`);
assert.deepEqual(JSON.parse(seen!.body), { referralCode: "REF123456", referredPhone: "512345678", referredName: "علي" });

// ── retry runner ──
function makeStore(initial: PendingReferral | null) {
  let value = initial;
  return {
    get value() { return value; },
    store: {
      read: async () => value,
      write: async (p: PendingReferral) => { value = p; },
      clear: async () => { value = null; },
    },
  };
}
const NOW = 1_800_000_000_000;
const fresh: PendingReferral = { ...person, createdAt: NOW - 1000 };
const run = (s: ReturnType<typeof makeStore>, outcome: RegisterOutcome) =>
  retryPendingReferral({ store: s.store, register: async () => outcome, now: NOW });

{ const s = makeStore(null); assert.equal(await run(s, { kind: "done" }), "none"); }
{ const s = makeStore(fresh); assert.equal(await run(s, { kind: "done" }), "done"); assert.equal(s.value, null, "cleared after success"); }
{ const s = makeStore(fresh); assert.equal(await run(s, { kind: "rejected", message: "x" }), "rejected"); assert.equal(s.value, null, "cleared after definitive rejection"); }
{ const s = makeStore(fresh); assert.equal(await run(s, { kind: "retry" }), "retry"); assert.deepEqual(s.value, fresh, "kept for the next launch"); }
{
  const old = { ...person, createdAt: NOW - PENDING_MAX_AGE_MS - 1 };
  const s = makeStore(old);
  let called = false;
  const r = await retryPendingReferral({ store: s.store, register: async () => { called = true; return { kind: "done" }; }, now: NOW });
  assert.equal(r, "expired");
  assert.equal(called, false, "expired referral is not sent");
  assert.equal(s.value, null);
}
{
  const s = makeStore({ ...person, createdAt: 0 });
  assert.equal(await run(s, { kind: "done" }), "expired", "corrupt record is dropped");
}
{
  const r = await retryPendingReferral({
    store: { read: async () => { throw new Error("storage"); }, write: async () => {}, clear: async () => {} },
    register: async () => ({ kind: "done" }),
    now: NOW,
  });
  assert.equal(r, "none", "unreadable storage never crashes startup");
}

console.log("referral registration regression tests passed");
