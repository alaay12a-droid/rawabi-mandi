// منطق صفحة «إعدادات الرسائل النصية والتحقق OTP» في لوحة التحكم (Tawked). مستقل عن الخادم وقاعدة البيانات: كل شيء يُمرَّر (deps) ليُختبر كاملاً.
//  - المفتاح: من متغير Render TAWKED_API_KEY إن وُجد، وإلا من القاعدة مشفّراً (AES-256-GCM بمفتاح SETTINGS_ENCRYPTION_KEY). لا يعود المفتاح للواجهة أبداً.
//  - حدود الإساءة: لكل مدير 5 رموز اختبار/ساعة + فاصل 30 ثانية، لكل رقم 3/ساعة، سقف يومي 20 (من السجل في القاعدة).
//  - السجل: رقم مخفي جزئياً + حالة + رمز خطأ + معرّف المزود. لا رموز تحقق ولا مفاتيح.
import crypto from "node:crypto";
import { createTawkedClient, isPlausibleKey, keyMode, maskPhone, normalizeSaudiMobile, tawkedErrorMessage, type TawkedFetch } from "./tawked.js";
import { decryptSecret, encryptSecret, parseEncryptionKey } from "./secretBox.js";

export const SETTING = { ENABLED: "tawked_enabled", KEY_ENC: "tawked_api_key_enc", LAST_CHECK: "tawked_last_check" } as const;
export const LIMITS = { PER_ACTOR_HOUR: 5, PER_PHONE_HOUR: 3, DAILY_CAP: 20, COOLDOWN_MS: 30_000, CHECKS_PER_10MIN: 20 };
const HOUR = 3_600_000;

export type LogEntry = { purpose: string; phoneMasked: string | null; status: string; errorCode: string | null; providerRef: string | null; actorUserId: number | null };
export type LogRow = LogEntry & { id: number; createdAt: string };
export interface AdminLog { info(o: object, m: string): void; warn(o: object, m: string): void; error(o: object, m: string): void }
export interface AdminDeps {
  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string): Promise<void>;
  deleteSetting(key: string): Promise<void>;
  insertLog(e: LogEntry): Promise<void>;
  listLogs(limit: number): Promise<LogRow[]>;
  countSentSince(purpose: string, sinceMs: number): Promise<number>;
  env: { TAWKED_API_KEY?: string; SETTINGS_ENCRYPTION_KEY?: string };
  fetchImpl: TawkedFetch;
  now?: () => number;
  log?: AdminLog;
}
export type Result = { status: number; body: Record<string, unknown> };

function slidingLimiter(now: () => number) {
  const hits = new Map<string, number[]>();
  return (key: string, windowMs: number, max: number): boolean => {
    const t = now(); const v = (hits.get(key) ?? []).filter((x) => x > t - windowMs);
    if (v.length >= max) { hits.set(key, v); return false; }
    v.push(t); hits.set(key, v); return true;
  };
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createTawkedAdmin(deps: AdminDeps) {
  const now = deps.now ?? Date.now;
  const log: AdminLog = deps.log ?? { info() {}, warn() {}, error() {} };
  const allow = slidingLimiter(now);
  const lastSend = new Map<number, number>();
  const encKey = () => parseEncryptionKey(deps.env.SETTINGS_ENCRYPTION_KEY);
  const err = (status: number, error: string, extra: Record<string, unknown> = {}): Result => ({ status, body: { error, ...extra } });

  async function resolveKey(): Promise<{ key: string; source: "env" | "database" } | { key: null; source: "none"; problem?: string }> {
    const envKey = (deps.env.TAWKED_API_KEY ?? "").trim();
    if (envKey) return { key: envKey, source: "env" };
    const blob = await deps.getSetting(SETTING.KEY_ENC);
    if (!blob) return { key: null, source: "none" };
    const k = encKey();
    if (!k) return { key: null, source: "none", problem: "المفتاح محفوظ لكن SETTINGS_ENCRYPTION_KEY غير مضبوط أو غير صالح في Render." };
    const plain = decryptSecret(blob, k);
    if (!plain) return { key: null, source: "none", problem: "تعذّر فك تشفير المفتاح المحفوظ (مفتاح التشفير تغيّر؟). أعد حفظ مفتاح Tawked." };
    return { key: plain, source: "database" };
  }
  const client = (key: string) => createTawkedClient({ apiKey: key, fetchImpl: deps.fetchImpl });

  return {
    async getStatus(): Promise<Result> {
      const [enabled, k, lastRaw, blob] = await Promise.all([deps.getSetting(SETTING.ENABLED), resolveKey(), deps.getSetting(SETTING.LAST_CHECK), deps.getSetting(SETTING.KEY_ENC)]);
      let lastCheck: unknown = null;
      try { lastCheck = lastRaw ? JSON.parse(lastRaw) : null; } catch { lastCheck = null; }
      // الفحص المبدئي (404 على معرّف عشوائي) ليس تأكيداً نهائياً: التأكيد الفعلي = نجاح إرسال رمز اختبار حقيقي خلال آخر 30 يوماً
      const confirmedBySend = (await deps.countSentSince("admin_test", now() - 30 * 24 * HOUR)) > 0;
      return { status: 200, body: {
        confirmedBySend,
        enabled: enabled === "true",
        hasKey: !!k.key || !!blob,
        keySource: k.key ? k.source : (blob ? "database" : "none"),
        mode: k.key ? keyMode(k.key) : "none",
        encryptionReady: !!encKey(),
        problem: "problem" in k ? k.problem ?? null : null,
        lastCheck,
        limits: { perAdminPerHour: LIMITS.PER_ACTOR_HOUR, perPhonePerHour: LIMITS.PER_PHONE_HOUR, dailyCap: LIMITS.DAILY_CAP },
      } };
    },

    async saveSettings(input: { enabled?: unknown; apiKey?: unknown; clearKey?: unknown }, actorId: number): Promise<Result> {
      if (typeof input.enabled === "boolean") {
        await deps.setSetting(SETTING.ENABLED, String(input.enabled));
        await deps.insertLog({ purpose: "settings", phoneMasked: null, status: input.enabled ? "enabled" : "disabled", errorCode: null, providerRef: null, actorUserId: actorId });
      }
      if (input.clearKey === true) {
        await deps.deleteSetting(SETTING.KEY_ENC); await deps.deleteSetting(SETTING.LAST_CHECK);
        await deps.insertLog({ purpose: "settings", phoneMasked: null, status: "key_removed", errorCode: null, providerRef: null, actorUserId: actorId });
      }
      if (input.apiKey !== undefined && input.apiKey !== "") {
        if (!isPlausibleKey(input.apiKey)) return err(400, "صيغة المفتاح غير صحيحة. يجب أن يبدأ بـ tk_test_ أو tk_live_ بدون مسافات.");
        const k = encKey();
        if (!k) return err(503, "لا يمكن حفظ المفتاح قبل ضبط SETTINGS_ENCRYPTION_KEY في Render (أو ضع المفتاح في متغير TAWKED_API_KEY مباشرة).");
        await deps.setSetting(SETTING.KEY_ENC, encryptSecret(input.apiKey, k));
        await deps.deleteSetting(SETTING.LAST_CHECK);
        await deps.insertLog({ purpose: "settings", phoneMasked: null, status: "key_saved", errorCode: null, providerRef: null, actorUserId: actorId });
        log.info({ actorId }, "Tawked key saved");
      }
      return { status: 200, body: { ok: true } };
    },

    async checkConnection(actorId: number): Promise<Result> {
      const k = await resolveKey();
      if (!k.key) return err(400, "problem" in k && k.problem ? k.problem : "لم يتم إدخال مفتاح Tawked بعد.");
      const r = await client(k.key).ping();
      const rec = { ok: r.ok, code: r.code, message: r.message, at: new Date(now()).toISOString() };
      await deps.setSetting(SETTING.LAST_CHECK, JSON.stringify(rec));
      await deps.insertLog({ purpose: "connection", phoneMasked: null, status: r.ok ? "ok" : "failed", errorCode: r.ok ? null : r.code, providerRef: null, actorUserId: actorId });
      return { status: 200, body: { ...rec, mode: keyMode(k.key) } };
    },

    async sendTest(phoneRaw: unknown, actorId: number, ip: string): Promise<Result> {
      const phone = normalizeSaudiMobile(phoneRaw);
      if (!phone) return err(400, "رقم الجوال غير صالح. اكتب رقماً سعودياً يبدأ بـ 05.");
      if ((await deps.getSetting(SETTING.ENABLED)) !== "true") return err(409, "الخدمة معطّلة. فعّلها من الإعدادات أولاً.");
      const k = await resolveKey();
      if (!k.key) return err(400, "problem" in k && k.problem ? k.problem : "لم يتم إدخال مفتاح Tawked بعد.");
      const t = now();
      const last = lastSend.get(actorId) ?? 0;
      if (t - last < LIMITS.COOLDOWN_MS) return err(429, "انتظر 30 ثانية بين كل رمز والذي يليه.");
      if (!allow(`a:${actorId}`, HOUR, LIMITS.PER_ACTOR_HOUR)) return err(429, "وصلت إلى حد رموز الاختبار في الساعة. حاول لاحقاً.");
      if (!allow(`p:${phone}`, HOUR, LIMITS.PER_PHONE_HOUR)) return err(429, "تم إرسال عدة رموز لهذا الرقم. حاول بعد ساعة.");
      if ((await deps.countSentSince("admin_test", t - 24 * HOUR)) >= LIMITS.DAILY_CAP) return err(429, "وصلت إلى السقف اليومي لرموز الاختبار.");
      lastSend.set(actorId, t);
      const r = await client(k.key).start({ to: phone, lang: "ar", reference: "dashboard-test", clientIp: ip || undefined, idempotencyKey: crypto.randomUUID() });
      if (!r.ok) {
        await deps.insertLog({ purpose: "admin_test", phoneMasked: maskPhone(phone), status: "failed", errorCode: r.code, providerRef: null, actorUserId: actorId });
        log.warn({ code: r.code, httpStatus: r.httpStatus }, "Tawked test send failed");
        return err(r.httpStatus === 429 ? 429 : 502, r.message, { code: r.code, retryAfter: r.retryAfter ?? null });
      }
      await deps.insertLog({ purpose: "admin_test", phoneMasked: maskPhone(phone), status: "sent", errorCode: null, providerRef: r.id, actorUserId: actorId });
      log.info({ actorId }, "Tawked test code sent");
      return { status: 200, body: { ok: true, verificationId: r.id, expiresAt: r.expiresAt, message: "تم إرسال الرمز إلى الجوال." } };
    },

    async checkTest(idRaw: unknown, codeRaw: unknown, actorId: number): Promise<Result> {
      if (typeof idRaw !== "string" || !UUID_RE.test(idRaw)) return err(400, "معرّف العملية غير صالح.");
      if (typeof codeRaw !== "string" || !/^\d{4,8}$/.test(codeRaw)) return err(400, "الرمز أرقام فقط (4 إلى 8).");
      if (!allow(`c:${actorId}`, 600_000, LIMITS.CHECKS_PER_10MIN)) return err(429, "محاولات كثيرة. حاول بعد قليل.");
      const k = await resolveKey();
      if (!k.key) return err(400, "problem" in k && k.problem ? k.problem : "لم يتم إدخال مفتاح Tawked بعد.");
      const r = await client(k.key).check({ id: idRaw, code: codeRaw });
      if (!r.ok) {
        await deps.insertLog({ purpose: "admin_test_check", phoneMasked: null, status: "failed", errorCode: r.code, providerRef: idRaw, actorUserId: actorId });
        return err(r.httpStatus === 429 ? 429 : r.httpStatus === 404 ? 404 : 502, r.message, { code: r.code });
      }
      await deps.insertLog({ purpose: "admin_test_check", phoneMasked: null, status: r.status, errorCode: null, providerRef: idRaw, actorUserId: actorId });
      return { status: 200, body: { ok: true, verified: r.verified, status: r.status, attemptsRemaining: r.attemptsRemaining, message: r.message } };
    },

    async listLogs(limitRaw: unknown): Promise<Result> {
      const n = Math.min(200, Math.max(1, Number(limitRaw) || 50));
      return { status: 200, body: { logs: await deps.listLogs(n) } };
    },
  };
}
export { tawkedErrorMessage };
