// Tawked (لوحة التحكم): التشفير، شكل الطلبات، الأخطاء العربية، الحدود، عدم تسريب المفاتيح/الرموز، وحماية المسارات للمدير. بلا شبكة ولا قاعدة بيانات.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import { encryptSecret, decryptSecret, parseEncryptionKey } from "../src/lib/secretBox.ts";
import { createTawkedClient, normalizeSaudiMobile, maskPhone, keyMode, isPlausibleKey, tawkedErrorMessage } from "../src/lib/tawked.ts";
import { createTawkedAdmin, LIMITS, SETTING, type LogEntry } from "../src/lib/tawkedAdmin.ts";

const KEY = "tk_test_AbCdEf1234567890SECRET";
const ENC = crypto.randomBytes(32).toString("hex");
type Call = { url: string; method: string; headers: Record<string, string>; body: any };

function mockFetch(handler: (c: Call) => { status: number; json?: unknown; headers?: Record<string, string>; throwErr?: string }) {
  const calls: Call[] = [];
  const impl = async (url: string, init: any) => {
    const c: Call = { url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(c);
    const r = handler(c);
    if (r.throwErr) { const e = new Error(r.throwErr); e.name = r.throwErr; throw e; }
    return { status: r.status, headers: { get: (n: string) => r.headers?.[n.toLowerCase()] ?? null }, text: async () => (r.json === undefined ? "" : JSON.stringify(r.json)) };
  };
  return { impl, calls };
}

function setup(opts: { env?: any; handler?: Parameters<typeof mockFetch>[0] } = {}) {
  let t = 10_000_000; const store = new Map<string, string>(); const logs: (LogEntry & { id: number; createdAt: string })[] = []; const lines: string[] = [];
  const mf = mockFetch(opts.handler ?? ((c) => c.url.endsWith("/verify/start") ? { status: 201, json: { id: crypto.randomUUID(), status: "pending", expires_at: "2026-12-14T10:00:00Z" } } : { status: 200, json: { verified: true, status: "verified" } }));
  const lg = (o: object, m: string) => lines.push(m + JSON.stringify(o));
  const admin = createTawkedAdmin({
    getSetting: async (k) => store.get(k) ?? null,
    setSetting: async (k, v) => { store.set(k, v); },
    deleteSetting: async (k) => { store.delete(k); },
    insertLog: async (e) => { logs.unshift({ ...e, id: logs.length + 1, createdAt: new Date(t).toISOString() }); },
    listLogs: async (n) => logs.slice(0, n),
    countSentSince: async (p, since) => logs.filter((l) => l.purpose === p && l.status === "sent" && Date.parse(l.createdAt) >= since).length,
    env: opts.env ?? { SETTINGS_ENCRYPTION_KEY: ENC },
    fetchImpl: mf.impl as any, now: () => t, log: { info: lg, warn: lg, error: lg },
  });
  return { admin, store, logs, lines, calls: mf.calls, advance: (ms: number) => { t += ms; } };
}
const everything = (s: ReturnType<typeof setup>) => JSON.stringify([...s.store.entries(), s.logs, s.lines]);

test("secretBox: تشفير وفك، العبث، المفتاح الخاطئ، صيغ المفتاح", () => {
  const k = parseEncryptionKey(ENC)!; const blob = encryptSecret(KEY, k);
  assert.ok(!blob.includes(KEY)); assert.equal(decryptSecret(blob, k), KEY);
  assert.notEqual(encryptSecret(KEY, k), blob, "iv عشوائي");
  assert.equal(decryptSecret(blob, parseEncryptionKey(crypto.randomBytes(32).toString("hex"))!), null);
  const parts = blob.split(":"); parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith("AA") ? "BB" : "AA");
  assert.equal(decryptSecret(parts.join(":"), k), null, "نص معدّل");
  assert.equal(decryptSecret("garbage", k), null);
  assert.equal(parseEncryptionKey(""), null); assert.equal(parseEncryptionKey("short"), null);
  assert.ok(parseEncryptionKey(crypto.randomBytes(32).toString("base64")));
});

test("أرقام الجوال والمفتاح", () => {
  for (const ok of ["0551234567", "+966551234567", "966551234567", "00966551234567", "055 123 4567"]) assert.equal(normalizeSaudiMobile(ok), "+966551234567", ok);
  for (const bad of ["", "0412345678", "05123", "+971501234567", null, 5, "0551234567; drop"]) assert.equal(normalizeSaudiMobile(bad), null, String(bad));
  assert.equal(maskPhone("+966551234567"), "+9665****67");
  assert.equal(keyMode("tk_test_x"), "test"); assert.equal(keyMode("tk_live_x"), "live"); assert.equal(keyMode("abc"), "unknown");
  assert.ok(isPlausibleKey("tk_live_abcdefgh1234")); for (const b of ["", "abc", "tk_live_short", "tk_live_ab cdefgh12", "sk_live_abcdefgh1234", 5]) assert.ok(!isPlausibleKey(b as any));
});

test("العميل: شكل الطلب مطابق للتوثيق (الرابط، الترويسات، الحقول)", async () => {
  const mf = mockFetch((c) => c.url.endsWith("/start") ? { status: 201, json: { id: "11111111-1111-4111-8111-111111111111", status: "pending", expires_at: "2026-12-14T10:00:00Z" } } : { status: 200, json: { verified: false, status: "invalid_code", attempts_remaining: 2 } });
  const c = createTawkedClient({ apiKey: KEY, fetchImpl: mf.impl as any });
  const s = await c.start({ to: "+966551234567", reference: "x".repeat(100), clientIp: "1.2.3.4", idempotencyKey: "idem-1" });
  assert.deepEqual(s, { ok: true, id: "11111111-1111-4111-8111-111111111111", status: "pending", expiresAt: "2026-12-14T10:00:00Z" });
  assert.equal(mf.calls[0].url, "https://tawked.com/v1/verify/start"); assert.equal(mf.calls[0].method, "POST");
  assert.equal(mf.calls[0].headers["Authorization"], `Bearer ${KEY}`); assert.equal(mf.calls[0].headers["Idempotency-Key"], "idem-1");
  assert.deepEqual(Object.keys(mf.calls[0].body).sort(), ["client_ip", "lang", "reference", "to"]); assert.equal(mf.calls[0].body.reference.length, 64); assert.equal(mf.calls[0].body.lang, "ar");
  const k = await c.check({ id: "11111111-1111-4111-8111-111111111111", code: "123456" });
  assert.deepEqual(mf.calls[1].body, { id: "11111111-1111-4111-8111-111111111111", code: "123456" }); assert.equal(mf.calls[1].url, "https://tawked.com/v1/verify/check");
  assert.deepEqual(k, { ok: true, verified: false, status: "invalid_code", attemptsRemaining: 2, message: "الرمز غير صحيح." });
});

test("العميل: كل أخطاء Tawked الموثّقة تعطي رسالة عربية بلا تسريب المفتاح", async () => {
  const cases: [number, string][] = [[401, "unauthorized"], [401, "key_expired"], [402, "insufficient_credits"], [403, "account_not_active"], [403, "ip_not_allowed"], [403, "application_paused"], [422, "invalid_destination"], [422, "sandbox_unverified_destination"], [429, "sandbox_quota_exceeded"], [429, "rate_limited"], [429, "spend_cap_reached"], [502, "send_failed"], [500, "internal_error"]];
  for (const [status, error] of cases) {
    const c = createTawkedClient({ apiKey: KEY, fetchImpl: mockFetch(() => ({ status, json: { error }, headers: { "retry-after": "30" } })).impl as any });
    const r: any = await c.start({ to: "+966551234567" });
    assert.equal(r.ok, false); assert.equal(r.code, error); assert.match(r.message, /[؀-ۿ]/); assert.ok(!r.message.includes(KEY)); assert.notEqual(r.message, "تعذّر إكمال العملية مع Tawked. حاول مرة أخرى.", `رسالة مخصصة لـ ${error}`);
    if (status === 429) assert.equal(r.retryAfter, 30);
  }
  const net: any = await createTawkedClient({ apiKey: KEY, fetchImpl: mockFetch(() => ({ status: 0, throwErr: "TypeError" })).impl as any }).start({ to: "x" });
  assert.equal(net.code, "network_error"); assert.ok(!JSON.stringify(net).includes(KEY));
  const to: any = await createTawkedClient({ apiKey: KEY, fetchImpl: mockFetch(() => ({ status: 0, throwErr: "AbortError" })).impl as any }).start({ to: "x" });
  assert.equal(to.code, "timeout");
  const weird: any = await createTawkedClient({ apiKey: KEY, fetchImpl: mockFetch(() => ({ status: 200, json: { nope: 1 } })).impl as any }).check({ id: "i", code: "1" });
  assert.equal(weird.ok, false); assert.equal(tawkedErrorMessage("zzz"), "تعذّر إكمال العملية مع Tawked. حاول مرة أخرى.");
});

test("ping: 404 not_found = مقبول، 401 = مرفوض", async () => {
  const ok = await createTawkedClient({ apiKey: KEY, fetchImpl: mockFetch(() => ({ status: 404, json: { error: "not_found" } })).impl as any }).ping();
  assert.equal(ok.ok, true);
  const bad = await createTawkedClient({ apiKey: KEY, fetchImpl: mockFetch(() => ({ status: 401, json: { error: "unauthorized" } })).impl as any }).ping();
  assert.equal(bad.ok, false); assert.equal(bad.code, "unauthorized");
});

test("الإعدادات: حفظ المفتاح مشفّراً، لا يعود في أي رد، التحقق من الصيغة، ومتغير Render له الأولوية", async () => {
  const s = setup();
  assert.equal((await s.admin.saveSettings({ apiKey: "bad key" }, 1)).status, 400);
  assert.equal((await s.admin.saveSettings({ apiKey: KEY, enabled: true }, 1)).status, 200);
  assert.ok(!(s.store.get(SETTING.KEY_ENC) ?? "").includes(KEY), "مشفّر في القاعدة");
  const st = await s.admin.getStatus(); const txt = JSON.stringify(st);
  assert.ok(!txt.includes(KEY) && !txt.includes("AbCdEf")); assert.equal((st.body as any).hasKey, true); assert.equal((st.body as any).keySource, "database"); assert.equal((st.body as any).mode, "test"); assert.equal((st.body as any).enabled, true);
  assert.ok(!everything(s).includes(KEY), "المفتاح لا يظهر في القاعدة/السجل/اللوج");
  assert.equal((await s.admin.saveSettings({ clearKey: true }, 1)).status, 200); assert.equal((await s.admin.getStatus()).body.hasKey, false);
  const noEnc = setup({ env: {} }); const r = await noEnc.admin.saveSettings({ apiKey: KEY }, 1);
  assert.equal(r.status, 503); assert.ok(noEnc.store.size === 0, "لا يحفظ نصاً صريحاً أبداً");
  const env = setup({ env: { TAWKED_API_KEY: KEY } }); const e = await env.admin.getStatus(); assert.equal((e.body as any).keySource, "env"); assert.ok(!JSON.stringify(e).includes(KEY));
  const broken = setup(); await broken.admin.saveSettings({ apiKey: KEY }, 1); const other = createTawkedAdmin({ getSetting: async (k) => broken.store.get(k) ?? null, setSetting: async () => {}, deleteSetting: async () => {}, insertLog: async () => {}, listLogs: async () => [], countSentSince: async () => 0, env: { SETTINGS_ENCRYPTION_KEY: crypto.randomBytes(32).toString("hex") }, fetchImpl: (async () => { throw new Error("no"); }) as any });
  assert.match(String(((await other.getStatus()).body as any).problem), /فك تشفير/);
});

test("الإرسال التجريبي: شروط، رقم، سجل مقنّع بلا رمز، Idempotency-Key، وفحص الرمز", async () => {
  const s = setup(); await s.admin.saveSettings({ apiKey: KEY }, 1);
  assert.equal((await s.admin.sendTest("0551234567", 1, "1.1.1.1")).status, 409, "معطّلة");
  await s.admin.saveSettings({ enabled: true }, 1);
  assert.equal((await s.admin.sendTest("123", 1, "")).status, 400);
  const r = await s.admin.sendTest("0551234567", 1, "1.1.1.1"); assert.equal(r.status, 200);
  const id = (r.body as any).verificationId; assert.match(id, /^[0-9a-f-]{36}$/);
  assert.ok(s.calls[0].headers["Idempotency-Key"]); assert.equal(s.calls[0].body.to, "+966551234567"); assert.equal(s.calls[0].body.client_ip, "1.1.1.1");
  const row = s.logs.find((l) => l.purpose === "admin_test")!; assert.equal(row.phoneMasked, "+9665****67"); assert.equal(row.status, "sent"); assert.equal(row.providerRef, id);
  assert.ok(!JSON.stringify(s.logs).includes("551234567"), "الرقم الكامل لا يُسجَّل");
  assert.equal((await s.admin.checkTest("not-a-uuid", "123456", 1)).status, 400); assert.equal((await s.admin.checkTest(id, "12ab", 1)).status, 400);
  const c = await s.admin.checkTest(id, "123456", 1); assert.equal((c.body as any).verified, true);
  assert.ok(!everything(s).includes("123456"), "رمز التحقق لا يُسجَّل في أي مكان"); assert.ok(!everything(s).includes(KEY));
});

test("حدود الإساءة: فاصل 30 ثانية، 5/ساعة لكل مشرف، 3/ساعة لكل رقم، سقف يومي", async () => {
  const s = setup(); await s.admin.saveSettings({ apiKey: KEY, enabled: true }, 1);
  assert.equal((await s.admin.sendTest("0551234567", 1, "")).status, 200);
  assert.equal((await s.admin.sendTest("0551234567", 1, "")).status, 429, "فاصل 30 ثانية"); assert.equal(s.calls.length, 1, "لم يُستدعَ Tawked");
  for (let i = 0; i < 2; i++) { s.advance(LIMITS.COOLDOWN_MS + 1); assert.equal((await s.admin.sendTest("0551234567", 1, "")).status, 200); }
  s.advance(LIMITS.COOLDOWN_MS + 1); assert.equal((await s.admin.sendTest("0551234567", 1, "")).status, 429, "3 لكل رقم");
  // المحاولة المرفوضة بسبب الرقم احتسبت من حصة المشرف (4 من 5)، فيبقى إرسال واحد لرقم آخر ثم يُرفض السادس
  s.advance(LIMITS.COOLDOWN_MS + 1); assert.equal((await s.admin.sendTest("0551234500", 1, "")).status, 200);
  s.advance(LIMITS.COOLDOWN_MS + 1); assert.equal((await s.admin.sendTest("0599999999", 1, "")).status, 429, "5 لكل مشرف");
  assert.equal(s.calls.length, 4);
  const d = setup(); await d.admin.saveSettings({ apiKey: KEY, enabled: true }, 1);
  for (let i = 0; i < LIMITS.DAILY_CAP; i++) d.logs.push({ id: i, createdAt: new Date(10_000_000).toISOString(), purpose: "admin_test", phoneMasked: "x", status: "sent", errorCode: null, providerRef: null, actorUserId: 9 });
  assert.equal((await d.admin.sendTest("0551234567", 2, "")).status, 429); assert.equal(d.calls.length, 0);
});

test("أخطاء المزود تظهر بالعربية وتُسجَّل كفشل، ورصيد غير كافٍ لا يُسقط الخدمة", async () => {
  for (const [status, error, expectStatus] of [[402, "insufficient_credits", 502], [429, "rate_limited", 429], [422, "sandbox_unverified_destination", 502]] as const) {
    const s = setup({ handler: () => ({ status, json: { error } }) }); await s.admin.saveSettings({ apiKey: KEY, enabled: true }, 1);
    const r = await s.admin.sendTest("0551234567", 1, ""); assert.equal(r.status, expectStatus); assert.match(String(r.body.error), /[؀-ۿ]/);
    assert.equal(s.logs.find((l) => l.purpose === "admin_test")!.errorCode, error); assert.ok(!everything(s).includes(KEY));
  }
});

test("فحص الاتصال: يحفظ النتيجة بلا مفتاح", async () => {
  const s = setup({ handler: () => ({ status: 404, json: { error: "not_found" } }) });
  assert.equal((await s.admin.checkConnection(1)).status, 400);
  await s.admin.saveSettings({ apiKey: KEY }, 1);
  const r = await s.admin.checkConnection(1); assert.equal((r.body as any).ok, true);
  assert.equal(((await s.admin.getStatus()).body as any).lastCheck.ok, true); assert.ok(!everything(s).includes(KEY));
});

test("حماية المسارات: كل مسار في dashboard-sms.ts يمر عبر requireDashboardAdmin", () => {
  const src = fs.readFileSync(new URL("../src/routes/dashboard-sms.ts", import.meta.url), "utf8");
  const routes = [...src.matchAll(/router\.(get|post|put|delete)\(\s*"([^"]+)"\s*,\s*([A-Za-z]+)/g)];
  assert.equal(routes.length, 6); for (const r of routes) assert.equal(r[3], "requireDashboardAdmin", r[2]);
  assert.ok(!/TAWKED_API_KEY\W*\)\s*\)/.test(src.replace(/process\.env\["TAWKED_API_KEY"\]/, "")));
  const idx = fs.readFileSync(new URL("../src/routes/index.ts", import.meta.url), "utf8"); assert.ok(idx.includes("router.use(dashboardSmsRouter)"));
});

test("الواجهة لا تحتوي مفاتيح ولا تعرض المفتاح بعد الحفظ", () => {
  const ui = fs.readFileSync(new URL("../../dashboard/src/pages/sms-settings.tsx", import.meta.url), "utf8");
  assert.ok(!/tk_(live|test)_[A-Za-z0-9]{8}/.test(ui)); assert.ok(ui.includes('type="password"')); assert.ok(ui.includes('setApiKey("")'));
  assert.ok(!/process\.env|import\.meta\.env\.[A-Z_]*KEY/.test(ui));
});

test("تنظيف السجلات القديمة: sms.ts لا يكتب رمز OTP، والسلوك (إرسال/تحقق) لم يتغير", () => {
  const src = fs.readFileSync(new URL("../src/routes/sms.ts", import.meta.url), "utf8");
  assert.ok(!/log\.(info|warn|error)\(\s*\{[^}]*\b(code|submitted|otp)\b[^}]*\}/.test(src), "لا رمز في كائن log");
  assert.ok(!src.includes("submitted:") && !src.includes("code: parsed.data.code"));
  for (const kept of ["entry.code !== parsed.data.code", "verifyViaAuthentica(apiKey, phone, parsed.data.code)", "devCode: code", "sendViaAuthentica(apiKey, phone, method)"]) assert.ok(src.includes(kept), kept);
  const lg = fs.readFileSync(new URL("../src/lib/logger.ts", import.meta.url), "utf8"); assert.ok(lg.includes('"req.headers.authorization"') && lg.includes('"*.apiKey"'));
});

import { createSmsGuard, GUARD_LIMITS } from "../src/lib/smsGuard.ts";

test("الاتصال: فحص 404 مبدئي فقط، ويصير مؤكداً بإرسال فعلي ناجح", async () => {
  const s = setup(); await s.admin.saveSettings({ apiKey: KEY, enabled: true }, 1);
  assert.equal(((await s.admin.getStatus()).body as any).confirmedBySend, false);
  assert.match(String(((await s.admin.checkConnection(1)).body as any).message), /مبدئي/);
  assert.equal(((await s.admin.getStatus()).body as any).confirmedBySend, false, "الفحص وحده لا يؤكد");
  await s.admin.sendTest("0551234567", 1, "");
  assert.equal(((await s.admin.getStatus()).body as any).confirmedBySend, true);
  const f = setup({ handler: () => ({ status: 402, json: { error: "insufficient_credits" } }) }); await f.admin.saveSettings({ apiKey: KEY, enabled: true }, 1); await f.admin.sendTest("0551234567", 1, "");
  assert.equal(((await f.admin.getStatus()).body as any).confirmedBySend, false, "الإرسال الفاشل لا يؤكد");
});

test("حماية مسارات SMS القديمة: الوضع الحالي (بلا SMS_ADMIN_TOKEN) يسمح بحدود، ومشرف اللوحة يمر", () => {
  let t = 1_000_000; const warns: string[] = [];
  const g = createSmsGuard({ env: {}, now: () => t, log: { warn: (o, m) => warns.push(m + JSON.stringify(o)) } });
  const anon = { ip: "5.5.5.5", isDashboardAdmin: false };
  for (let i = 0; i < GUARD_LIMITS.SETTINGS_PER_IP_HOUR; i++) assert.equal(g.evaluate("settings", anon).ok, true, "تطبيق المدير الحالي لا ينكسر");
  assert.equal((g.evaluate("settings", anon) as any).status, 429);
  assert.equal(g.evaluate("settings", { ip: "6.6.6.6", isDashboardAdmin: false }).ok, true, "IP آخر لا يتأثر");
  assert.equal(g.evaluate("settings", { ...anon, isDashboardAdmin: true }).ok, true, "مشرف اللوحة يتجاوز الحد");
  for (let i = 0; i < GUARD_LIMITS.TEST_PER_IP_HOUR; i++) assert.equal(g.evaluate("test", { ip: "7.7.7.7", isDashboardAdmin: false, phone: `05500000${i}0` }).ok, true);
  assert.equal((g.evaluate("test", { ip: "7.7.7.7", isDashboardAdmin: false, phone: "0599999999" }) as any).status, 429, "اختبار لكل IP");
  for (let i = 0; i < GUARD_LIMITS.TEST_PER_PHONE_HOUR; i++) assert.equal(g.evaluate("test", { ip: `8.8.8.${i}`, isDashboardAdmin: false, phone: "0551111111" }).ok, true);
  assert.equal((g.evaluate("test", { ip: "8.8.8.9", isDashboardAdmin: false, phone: "+966551111111" }) as any).status, 429, "لكل رقم بأي صيغة");
  t += 3_600_001; assert.equal(g.evaluate("settings", anon).ok, true, "تنتهي النافذة");
  assert.ok(warns.some((w) => w.includes("legacy mode")), "كل استخدام بلا اعتماد يُسجَّل");
  const dg = createSmsGuard({ env: {}, now: () => t }); let denied = 0;
  for (let i = 0; i < GUARD_LIMITS.TEST_DAILY_CAP + 5; i++) if (!dg.evaluate("test", { ip: "1.1.1.1", isDashboardAdmin: true, phone: `055${String(i).padStart(7, "0")}` }).ok) denied++;
  assert.equal(denied, 5, "السقف اليومي العام حتى للمشرف");
});

test("حماية مسارات SMS: وضع الإلزام عند ضبط SMS_ADMIN_TOKEN", () => {
  const g = createSmsGuard({ env: { SMS_ADMIN_TOKEN: "s3cret-token-value" } });
  const base = { ip: "9.9.9.9", isDashboardAdmin: false };
  assert.equal((g.evaluate("settings", base) as any).status, 401); assert.equal((g.evaluate("settings", { ...base, token: "wrong" }) as any).status, 401);
  assert.equal((g.evaluate("settings", { ...base, token: "s3cret-token-value" }) as any).mode, "token");
  assert.equal(g.evaluate("test", { ...base, token: "s3cret-token-value", phone: "0551234567" }).ok, true);
  assert.equal(g.evaluate("settings", { ...base, isDashboardAdmin: true }).ok, true);
});

test("sms.ts: المسارات المحمية فقط، وباقي المسارات والسلوك كما هي", () => {
  const src = fs.readFileSync(new URL("../src/routes/sms.ts", import.meta.url), "utf8");
  assert.ok(src.includes('router.put("/sms-settings", smsAdminGuard("settings")')); assert.ok(src.includes('router.post("/sms/test", smsAdminGuard("test")'));
  for (const open of ['router.get("/sms-settings", async', 'router.post("/sms/send-otp", async', 'router.post("/sms/verify-otp", async', 'router.post("/sms/mark-verified", async']) assert.ok(src.includes(open), `${open} بقي مفتوحاً كما كان (يستعمله العملاء)`);
});
