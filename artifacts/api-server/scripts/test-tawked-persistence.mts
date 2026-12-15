// يثبت أن مفتاح Tawked المشفّر يعيش بعد «إعادة تشغيل» الخادم: نسخة جديدة من الخدمة تقرأ نفس صف app_settings في PostgreSQL فعلي وتفك التشفير.
// يحتاج PostgreSQL محلياً (psql) وقاعدة اختبار مؤقتة؛ يُتخطّى إن لم تتوفر. لا يلمس أي قاعدة حقيقية.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { createTawkedAdmin, SETTING } from "../src/lib/tawkedAdmin.ts";

const DB = process.env.TAWKED_TEST_DB ?? "rawabi_persist_test";
const asPg = (args: string[], input?: string) => execFileSync("su", ["postgres", "-c", ["psql", "-qtA", "-v", "ON_ERROR_STOP=1", ...args].map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(" ")], { input, encoding: "utf8" });
let available = true;
try { execFileSync("su", ["postgres", "-c", `dropdb --if-exists ${DB}; createdb ${DB}`], { stdio: "ignore" }); asPg([DB, "-c", "CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMP NOT NULL DEFAULT NOW())"]); } catch { available = false; }

const q = (sql: string) => asPg([DB], sql).trim();
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
const KEY = "tk_live_PersistTest1234567890SECRET";
const ENC = crypto.randomBytes(32).toString("hex");
const calls: { auth?: string }[] = [];
function instance(encKey: string | undefined) {   // كل استدعاء = «تشغيل جديد» للخادم بذاكرة فارغة
  return createTawkedAdmin({
    getSetting: async (k) => q(`SELECT value FROM app_settings WHERE key=${lit(k)}`) || null,
    setSetting: async (k, v) => { q(`INSERT INTO app_settings(key,value) VALUES (${lit(k)},${lit(v)}) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`); },
    deleteSetting: async (k) => { q(`DELETE FROM app_settings WHERE key=${lit(k)}`); },
    insertLog: async () => {}, listLogs: async () => [], countSentSince: async () => 0,
    env: { SETTINGS_ENCRYPTION_KEY: encKey },
    fetchImpl: (async (_u: string, init: any) => { calls.push({ auth: init.headers.Authorization }); return { status: 404, headers: { get: () => null }, text: async () => JSON.stringify({ error: "not_found" }) }; }) as any,
  });
}

test("المفتاح المشفّر يعمل بعد إعادة تشغيل الخادم (قاعدة PostgreSQL فعلية)", { skip: !available && "PostgreSQL المحلي غير متاح" }, async () => {
  const a = instance(ENC);
  assert.equal((await a.saveSettings({ apiKey: KEY, enabled: true }, 1)).status, 200);
  const stored = q(`SELECT value FROM app_settings WHERE key=${lit(SETTING.KEY_ENC)}`);
  assert.ok(stored.startsWith("v1:") && !stored.includes(KEY) && !stored.includes("PersistTest"), "مشفّر في القاعدة");
  assert.equal(q(`SELECT count(*) FROM app_settings WHERE value LIKE '%PersistTest%'`), "0", "لا نص صريح في أي صف");
  const b = instance(ENC);                                    // «إعادة تشغيل»: نسخة جديدة بلا أي حالة في الذاكرة
  const st = (await b.getStatus()).body as any; assert.equal(st.hasKey, true); assert.equal(st.mode, "live"); assert.equal(st.problem, null);
  assert.equal(((await b.checkConnection(1)).body as any).ok, true);
  assert.equal(calls.at(-1)!.auth, `Bearer ${KEY}`, "المفتاح فُكّ تشفيره بعد إعادة التشغيل واستُعمل");
  const c = instance(crypto.randomBytes(32).toString("hex"));  // مفتاح تشفير تغيّر بالخطأ
  assert.match(String(((await c.getStatus()).body as any).problem), /فك تشفير/); assert.equal((await c.checkConnection(1)).status, 400);
  const d = instance(undefined);                              // متغير التشفير حُذف من Render
  assert.match(String(((await d.getStatus()).body as any).problem), /SETTINGS_ENCRYPTION_KEY/);
  assert.equal(JSON.stringify([await b.getStatus(), await c.getStatus(), await d.getStatus()]).includes(KEY), false);
});
