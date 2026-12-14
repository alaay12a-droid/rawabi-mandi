// استعادة حساب لوحة التحكم: رمز تحقق يصل إلى البريد المسجّل لكل مستخدم، ثم (أ) عرض اسم المستخدم أو (ب) كلمة مرور جديدة.
// ملف مستقل بلا اعتماد على قاعدة البيانات أو الخادم: كل شيء خارجي يُمرَّر من الخارج (deps) ليُختبر كاملاً.
//  - الرمز 6 أرقام، صالح 10 دقائق، 5 محاولات خاطئة ثم يُلغى. رمز واحد لكل مستخدم، ولا يُخزَّن إلا مجزّأً (SHA-256 + ملح).
//  - رد «نسيت» واحد دائماً سواء وُجد البريد أو لا (لا يكشف وجود الحساب). التحقق الخاطئ برسالة واحدة.
//  - عرض اسم المستخدم لا يستهلك الرمز (ليتمكن المستخدم من تغيير كلمة المرور بعده)؛ تغيير كلمة المرور يستهلكه.
import crypto from "node:crypto";

export const CODE_TTL_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 5;
export const COOLDOWN_MS = 60_000;
export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 256;

export const MSG_SENT = "إذا كان البريد مسجّلاً لدينا فقد أرسلنا إليه رمز تحقق صالحاً لمدة 10 دقائق.";
export const MSG_BAD_CODE = "الرمز غير صحيح أو منتهي الصلاحية";
export const MSG_BAD_EMAIL = "اكتب بريداً إلكترونياً صحيحاً";
export const MSG_NOT_CONFIGURED = "خدمة البريد غير مفعّلة حالياً. تواصل مع مدير النظام.";
export const MSG_TOO_MANY = "محاولات كثيرة. حاول بعد قليل.";

export type RecoveryUser = { id: number; username: string };
export interface RecoveryLog { info(o: object, m: string): void; warn(o: object, m: string): void; error(o: object, m: string): void }
export interface RecoveryDeps {
  isEmailConfigured(): boolean;
  findByEmail(email: string): Promise<RecoveryUser | null>;
  sendCode(to: string, code: string): Promise<void>;
  hashPassword(password: string): Promise<string>;
  savePassword(userId: number, passwordHash: string): Promise<void>;
  now?: () => number;
  generateCode?: () => string;
  log?: RecoveryLog;
}
export type RecoveryResult = { status: number; body: Record<string, unknown> };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export function normalizeEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null;
}

interface Entry { salt: string; hash: string; expiry: number; attempts: number; lastRequest: number }
const digest = (salt: string, code: string) => crypto.createHash("sha256").update(`${salt}:${code}`).digest();

function windowLimiter(windowMs: number, max: number, now: () => number) {
  const hits = new Map<string, number[]>();
  return (key: string): boolean => {
    const t = now(); const v = (hits.get(key) ?? []).filter((x) => x > t - windowMs);
    if (v.length >= max) { hits.set(key, v); return false; }
    v.push(t); hits.set(key, v);
    if (hits.size > 5000) for (const [k, arr] of hits) if (!arr.some((x) => x > t - windowMs)) hits.delete(k);
    return true;
  };
}

export function createAccountRecovery(deps: RecoveryDeps) {
  const now = deps.now ?? Date.now;
  const gen = deps.generateCode ?? (() => String(crypto.randomInt(100000, 1000000)));
  const log: RecoveryLog = deps.log ?? { info() {}, warn() {}, error() {} };
  const store = new Map<number, Entry>();
  const startLimit = windowLimiter(3_600_000, 10, now);       // طلبات الرمز لكل عنوان
  const verifyLimit = windowLimiter(600_000, 30, now);        // محاولات التحقق لكل عنوان
  const bad = (status: number, error: string): RecoveryResult => ({ status, body: { error } });

  function check(userId: number, code: unknown): boolean {
    const e = store.get(userId);
    if (!e || now() > e.expiry) { store.delete(userId); return false; }
    if (typeof code !== "string" || !/^\d{6}$/.test(code)) { fail(userId, e); return false; }
    const ok = crypto.timingSafeEqual(digest(e.salt, code), Buffer.from(e.hash, "hex"));
    if (!ok) fail(userId, e);
    return ok;
  }
  function fail(userId: number, e: Entry) { e.attempts++; if (e.attempts >= MAX_ATTEMPTS) store.delete(userId); }

  return {
    /** إرسال الرمز. الرد نفسه سواء وُجد البريد أو لا. */
    async start(emailRaw: unknown, ip: string): Promise<RecoveryResult> {
      if (!startLimit(ip || "unknown")) return bad(429, MSG_TOO_MANY);
      const email = normalizeEmail(emailRaw); if (!email) return bad(400, MSG_BAD_EMAIL);
      if (!deps.isEmailConfigured()) { log.error({}, "Account recovery: email service is not configured (RESEND_API_KEY)"); return bad(503, MSG_NOT_CONFIGURED); }
      const user = await deps.findByEmail(email);
      if (!user) return { status: 200, body: { ok: true, message: MSG_SENT } };
      const prev = store.get(user.id);
      if (prev && now() - prev.lastRequest < COOLDOWN_MS) return { status: 200, body: { ok: true, message: MSG_SENT } };
      const code = gen(), salt = crypto.randomBytes(16).toString("hex");
      store.set(user.id, { salt, hash: digest(salt, code).toString("hex"), expiry: now() + CODE_TTL_MS, attempts: 0, lastRequest: now() });
      try { await deps.sendCode(email, code); log.info({ userId: user.id }, "Account recovery code sent"); }
      catch (e) { store.delete(user.id); log.error({ userId: user.id, message: e instanceof Error ? e.message : String(e) }, "Account recovery email failed"); }
      return { status: 200, body: { ok: true, message: MSG_SENT } };
    },

    /** عرض اسم المستخدم بعد التحقق من الرمز (لا يستهلك الرمز). */
    async recoverUsername(emailRaw: unknown, code: unknown, ip: string): Promise<RecoveryResult> {
      if (!verifyLimit(ip || "unknown")) return bad(429, MSG_TOO_MANY);
      const email = normalizeEmail(emailRaw); if (!email) return bad(400, MSG_BAD_CODE);
      const user = await deps.findByEmail(email); if (!user) return bad(400, MSG_BAD_CODE);
      if (!check(user.id, code)) return bad(400, MSG_BAD_CODE);
      log.info({ userId: user.id }, "Account recovery: username shown");
      return { status: 200, body: { ok: true, username: user.username } };
    },

    /** كلمة مرور جديدة بعد التحقق من الرمز (يستهلك الرمز). */
    async resetPassword(emailRaw: unknown, code: unknown, newPassword: unknown, ip: string): Promise<RecoveryResult> {
      if (!verifyLimit(ip || "unknown")) return bad(429, MSG_TOO_MANY);
      const email = normalizeEmail(emailRaw); if (!email) return bad(400, MSG_BAD_CODE);
      if (typeof newPassword !== "string" || newPassword.length < MIN_PASSWORD || newPassword.length > MAX_PASSWORD) return bad(400, `كلمة المرور ${MIN_PASSWORD} أحرف على الأقل`);
      const user = await deps.findByEmail(email); if (!user) return bad(400, MSG_BAD_CODE);
      if (!check(user.id, code)) return bad(400, MSG_BAD_CODE);
      store.delete(user.id);                       // الرمز لا يُستعمل مرتين، حتى لو فشل الحفظ بعدها
      await deps.savePassword(user.id, await deps.hashPassword(newPassword));
      log.info({ userId: user.id }, "Account recovery: password reset");
      return { status: 200, body: { ok: true } };
    },
  };
}
