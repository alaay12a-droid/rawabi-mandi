// حماية مسارات SMS القديمة (PUT /sms-settings و POST /sms/test) دون كسر تطبيق المدير الحالي.
// تطبيق الجوال لا يرسل أي اعتماد مع هذه الطلبات (حماية شاشته PIN داخل التطبيق فقط)، لذلك:
//  1) مشرف اللوحة (كوكي dashboard_token بدور admin) يمر دائماً.
//  2) إن ضُبط SMS_ADMIN_TOKEN في Render: يلزم الرأس x-sms-admin-token المطابق (وضع الإلزام). يُفعَّل بعد تحديث التطبيق ليرسله.
//  3) إن لم يُضبط (الوضع الحالي): نسمح كما اليوم لكن بحدود صارمة لكل عنوان IP ولكل رقم وسقف يومي، مع تسجيل كل تغيير في السجل.
import crypto from "node:crypto";

export type GuardKind = "settings" | "test";
export interface GuardCtx { ip: string; token?: string; isDashboardAdmin: boolean; phone?: unknown }
export type GuardResult = { ok: true; mode: "admin" | "token" | "legacy" } | { ok: false; status: number; error: string };
export const GUARD_LIMITS = { SETTINGS_PER_IP_HOUR: 10, TEST_PER_IP_HOUR: 3, TEST_PER_PHONE_HOUR: 3, TEST_DAILY_CAP: 20 };
const HOUR = 3_600_000;

export function createSmsGuard(deps: { env: { SMS_ADMIN_TOKEN?: string }; now?: () => number; log?: { warn(o: object, m: string): void } }) {
  const now = deps.now ?? Date.now;
  const hits = new Map<string, number[]>();
  const hit = (key: string, windowMs: number, max: number): boolean => {
    const t = now(); const v = (hits.get(key) ?? []).filter((x) => x > t - windowMs);
    if (v.length >= max) { hits.set(key, v); return false; }
    v.push(t); hits.set(key, v);
    if (hits.size > 5000) for (const [k, a] of hits) if (!a.some((x) => x > t - 24 * HOUR)) hits.delete(k);
    return true;
  };
  const tokenEnv = (deps.env.SMS_ADMIN_TOKEN ?? "").trim();
  const tokenOk = (given?: string) => {
    if (!tokenEnv || !given) return false;
    const a = crypto.createHash("sha256").update(given).digest(), b = crypto.createHash("sha256").update(tokenEnv).digest();
    return crypto.timingSafeEqual(a, b);
  };
  const TOO_MANY = "محاولات كثيرة. حاول لاحقاً.";

  return {
    evaluate(kind: GuardKind, ctx: GuardCtx): GuardResult {
      let mode: "admin" | "token" | "legacy";
      if (ctx.isDashboardAdmin) mode = "admin";
      else if (tokenEnv) { if (!tokenOk(ctx.token)) { deps.log?.warn({ kind, ip: ctx.ip }, "SMS admin route rejected: missing/invalid token"); return { ok: false, status: 401, error: "غير مصرح" }; } mode = "token"; }
      else mode = "legacy";

      if (mode === "legacy") {
        deps.log?.warn({ kind, ip: ctx.ip }, "SMS admin route used without credentials (legacy mode)");
        if (kind === "settings" && !hit(`s:${ctx.ip}`, HOUR, GUARD_LIMITS.SETTINGS_PER_IP_HOUR)) return { ok: false, status: 429, error: TOO_MANY };
        if (kind === "test" && !hit(`t:${ctx.ip}`, HOUR, GUARD_LIMITS.TEST_PER_IP_HOUR)) return { ok: false, status: 429, error: TOO_MANY };
      }
      if (kind === "test") {
        const digits = typeof ctx.phone === "string" ? ctx.phone.replace(/\D/g, "").slice(-9) : "";
        if (digits && !hit(`p:${digits}`, HOUR, GUARD_LIMITS.TEST_PER_PHONE_HOUR)) return { ok: false, status: 429, error: TOO_MANY };
        if (!hit("t:global", 24 * HOUR, GUARD_LIMITS.TEST_DAILY_CAP)) return { ok: false, status: 429, error: "تم الوصول إلى الحد اليومي لرسائل الاختبار." };
      }
      return { ok: true, mode };
    },
  };
}
