// Account recovery (e-mail code → show username / new password): every case, including security. No database, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccountRecovery, normalizeEmail, MSG_SENT, MSG_BAD_CODE, MSG_NOT_CONFIGURED, CODE_TTL_MS, COOLDOWN_MS } from "../src/lib/accountRecovery.ts";

type U = { id: number; username: string };
function setup(opts: { configured?: boolean; sendFails?: boolean } = {}) {
  let t = 1_000_000; const sent: { to: string; code: string }[] = []; const saved: { id: number; hash: string }[] = []; const logs: string[] = [];
  const users = new Map<string, U>([["owner@example.com", { id: 1, username: "admin" }], ["emp@example.com", { id: 2, username: "employee1" }]]);
  const rec = createAccountRecovery({
    isEmailConfigured: () => opts.configured !== false,
    findByEmail: async (e) => users.get(e) ?? null,
    sendCode: async (to, code) => { if (opts.sendFails) throw new Error("resend 403"); sent.push({ to, code }); },
    hashPassword: async (p) => `hash(${p})`,
    savePassword: async (id, hash) => { saved.push({ id, hash }); },
    now: () => t,
    log: { info: (o, m) => logs.push(m + JSON.stringify(o)), warn: (o, m) => logs.push(m + JSON.stringify(o)), error: (o, m) => logs.push(m + JSON.stringify(o)) },
  });
  return { rec, sent, saved, logs, advance: (ms: number) => { t += ms; } };
}
const IP = "1.2.3.4";

test("normalizeEmail", () => {
  assert.equal(normalizeEmail("  Owner@Example.COM "), "owner@example.com");
  for (const bad of ["", "abc", "a@b", "a b@c.com", "@c.com", null, 5, "a@b.c", "x".repeat(250) + "@a.com"]) assert.equal(normalizeEmail(bad), null, String(bad));
});

test("start: invalid email 400; service not configured 503 (no user lookup leak); unknown email gets the SAME reply as a known one", async () => {
  const s = setup();
  assert.equal((await s.rec.start("nope", IP)).status, 400);
  const off = setup({ configured: false }); const r = await off.rec.start("owner@example.com", IP);
  assert.equal(r.status, 503); assert.equal(r.body.error, MSG_NOT_CONFIGURED);
  assert.deepEqual((await off.rec.start("ghost@example.com", IP)).body, r.body, "config error is the same for known/unknown");
  const known = await s.rec.start("owner@example.com", IP), unknown = await s.rec.start("ghost@example.com", IP);
  assert.equal(known.status, 200); assert.deepEqual(known, unknown); assert.equal(known.body.message, MSG_SENT);
  assert.equal(s.sent.length, 1); assert.equal(s.sent[0].to, "owner@example.com"); assert.match(s.sent[0].code, /^\d{6}$/);
});

test("start: the code goes to THAT user's e-mail (case-insensitive), cooldown 60s, then a new code works", async () => {
  const s = setup();
  await s.rec.start("OWNER@example.com", IP); await s.rec.start("owner@example.com", IP);
  assert.equal(s.sent.length, 1, "no second e-mail inside the cooldown");
  s.advance(COOLDOWN_MS + 1); await s.rec.start("owner@example.com", IP); assert.equal(s.sent.length, 2);
  await s.rec.start("emp@example.com", IP); assert.equal(s.sent[2].to, "emp@example.com");
  assert.equal((await s.rec.recoverUsername("owner@example.com", s.sent[0].code, IP)).status, 400, "the old code no longer works after a newer one");
  assert.equal((await s.rec.recoverUsername("owner@example.com", s.sent[1].code, IP)).body.username, "admin");
});

test("send failure (e.g. Resend refuses): same generic reply, nothing kept, error logged without the code", async () => {
  const s = setup({ sendFails: true });
  const r = await s.rec.start("owner@example.com", IP); assert.equal(r.status, 200); assert.equal(r.body.message, MSG_SENT);
  assert.ok(s.logs.some((l) => l.includes("email failed") && l.includes("resend 403")));
  assert.equal((await s.rec.recoverUsername("owner@example.com", "123456", IP)).status, 400);
});

test("verify: wrong code, malformed code, unknown e-mail all give the same answer; 5 wrong attempts kill the code", async () => {
  const s = setup(); await s.rec.start("owner@example.com", IP); const good = s.sent[0].code;
  const wrong = good === "000000" ? "111111" : "000000";
  const a = await s.rec.recoverUsername("owner@example.com", wrong, IP), b = await s.rec.recoverUsername("ghost@example.com", good, IP), c = await s.rec.recoverUsername("owner@example.com", "12ab", IP);
  assert.deepEqual(a, b); assert.deepEqual(a, c); assert.equal(a.status, 400); assert.equal(a.body.error, MSG_BAD_CODE);
  for (let i = 0; i < 3; i++) await s.rec.resetPassword("owner@example.com", wrong, "Strong#pass1", IP);   // attempts 3,4,5 (a and c were 1 and 2; b is an unknown e-mail)
  assert.equal((await s.rec.recoverUsername("owner@example.com", good, IP)).status, 400, "the right code is refused after 5 wrong attempts");
  assert.equal(s.saved.length, 0);
});

test("code expires after 10 minutes", async () => {
  const s = setup(); await s.rec.start("owner@example.com", IP); const code = s.sent[0].code;
  s.advance(CODE_TTL_MS - 1000); assert.equal((await s.rec.recoverUsername("owner@example.com", code, IP)).status, 200);
  s.advance(2000); assert.equal((await s.rec.recoverUsername("owner@example.com", code, IP)).status, 400);
  assert.equal((await s.rec.resetPassword("owner@example.com", code, "Strong#pass1", IP)).status, 400);
});

test("a code for one user never works for another user", async () => {
  const s = setup(); await s.rec.start("owner@example.com", IP); s.advance(COOLDOWN_MS + 1); await s.rec.start("emp@example.com", IP);
  const [ownerCode, empCode] = [s.sent[0].code, s.sent[1].code];
  if (ownerCode !== empCode) { assert.equal((await s.rec.recoverUsername("emp@example.com", ownerCode, IP)).status, 400); }
  assert.equal((await s.rec.recoverUsername("emp@example.com", empCode, IP)).body.username, "employee1");
  assert.equal((await s.rec.resetPassword("owner@example.com", ownerCode, "Strong#pass1", IP)).status, 200);
  assert.equal(s.saved[0].id, 1);
});

test("username does not consume the code; password reset does (and only once)", async () => {
  const s = setup(); await s.rec.start("owner@example.com", IP); const code = s.sent[0].code;
  assert.equal((await s.rec.recoverUsername("owner@example.com", code, IP)).body.username, "admin");
  assert.equal((await s.rec.recoverUsername("owner@example.com", code, IP)).status, 200, "can be shown again");
  const r = await s.rec.resetPassword("owner@example.com", code, "Strong#pass1", IP); assert.equal(r.status, 200);
  assert.deepEqual(s.saved, [{ id: 1, hash: "hash(Strong#pass1)" }], "saved hashed, never the plain password");
  assert.equal((await s.rec.resetPassword("owner@example.com", code, "Another#pass2", IP)).status, 400, "second use refused");
  assert.equal((await s.rec.recoverUsername("owner@example.com", code, IP)).status, 400);
  assert.equal(s.saved.length, 1);
});

test("password rules: at least 8 characters; a short password does not burn the code", async () => {
  const s = setup(); await s.rec.start("owner@example.com", IP); const code = s.sent[0].code;
  for (const p of ["", "short", "1234567", undefined, 12345678, "x".repeat(257)]) assert.equal((await s.rec.resetPassword("owner@example.com", code, p, IP)).status, 400);
  assert.equal(s.saved.length, 0);
  assert.equal((await s.rec.resetPassword("owner@example.com", code, "12345678", IP)).status, 200);
});

test("the code is never logged and the username is never e-mailed", async () => {
  const s = setup(); await s.rec.start("owner@example.com", IP); const code = s.sent[0].code;
  await s.rec.recoverUsername("owner@example.com", code, IP); await s.rec.resetPassword("owner@example.com", code, "Strong#pass1", IP);
  assert.ok(s.logs.every((l) => !l.includes(code) && !l.includes("Strong#pass1")));
  assert.ok(s.sent.every((m) => !m.code.includes("admin")));
});

test("rate limits per address: 10 code requests / hour, 30 verifications / 10 minutes", async () => {
  const s = setup(); let last;
  for (let i = 0; i < 11; i++) last = await s.rec.start(`u${i}@example.com`, "9.9.9.9");
  assert.equal(last!.status, 429); assert.equal((await s.rec.start("owner@example.com", "8.8.8.8")).status, 200, "another address is not affected");
  for (let i = 0; i < 30; i++) await s.rec.recoverUsername("owner@example.com", "000000", "7.7.7.7");
  assert.equal((await s.rec.recoverUsername("owner@example.com", "000000", "7.7.7.7")).status, 429);
  assert.equal((await s.rec.resetPassword("owner@example.com", "000000", "Strong#pass1", "7.7.7.7")).status, 429);
  s.advance(600_001); assert.equal((await s.rec.recoverUsername("owner@example.com", "000000", "7.7.7.7")).status, 400, "limit window passes");
});

test("generated codes are 6 digits and vary", async () => {
  const codes = new Set<string>();
  for (let i = 0; i < 20; i++) { const s = setup(); await s.rec.start("owner@example.com", `10.0.0.${i}`); codes.add(s.sent[0].code); assert.match(s.sent[0].code, /^[1-9]\d{5}$/); }
  assert.ok(codes.size > 10);
});
