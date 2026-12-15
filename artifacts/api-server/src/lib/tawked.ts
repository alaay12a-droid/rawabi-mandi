// عميل Tawked (التحقق عبر SMS). مبني على توثيقهم الرسمي: https://docs.tawked.com/quickstart و https://tawked.com/openapi.json
//   POST {base}/verify/start  { to, lang?, reference?, client_ip? }  → 201 { id, status, expires_at }
//   POST {base}/verify/check  { id, code }                           → 200 { verified, status, attempts_remaining? } أو 404 { error:"not_found" }
//   الترويسات: Authorization: Bearer tk_test_… | tk_live_… ،  Idempotency-Key (اختياري)
// لا يكتب هذا الملف أي مفتاح أو رمز في أي سجل، ولا يرمي أخطاء تحمل المفتاح.
import crypto from "node:crypto";

export const TAWKED_BASE = "https://tawked.com/v1";

export type TawkedFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; headers: { get(n: string): string | null }; text(): Promise<string> }>;

/** رسائل عربية لأخطاء Tawked الموثّقة. */
const ERRORS_AR: Record<string, string> = {
  unauthorized: "مفتاح Tawked غير صحيح. تحقق من المفتاح وأعد حفظه.",
  key_expired: "انتهت صلاحية مفتاح Tawked. أنشئ مفتاحاً جديداً من حسابك في Tawked.",
  insufficient_credits: "رصيد Tawked غير كافٍ. اشحن رصيدك ثم أعد المحاولة.",
  account_not_active: "حساب Tawked غير مفعّل بعد.",
  ip_not_allowed: "عنوان الخادم غير مسموح به في إعدادات Tawked.",
  insufficient_scope: "صلاحيات المفتاح لا تكفي لهذه العملية.",
  application_paused: "تطبيقك موقوف في Tawked مؤقتاً.",
  service_not_found: "التطبيق غير موجود في Tawked.",
  not_found: "عملية التحقق غير موجودة أو منتهية.",
  invalid_destination: "رقم الجوال غير صالح. اكتب رقماً سعودياً يبدأ بـ 05.",
  unsupported_channel: "قناة الإرسال غير مدعومة.",
  sandbox_unsupported_channel: "الوضع التجريبي لا يدعم هذه القناة.",
  sandbox_unverified_destination: "المفتاح التجريبي يرسل فقط إلى الرقم المسجّل في حساب Tawked.",
  sandbox_quota_exceeded: "انتهت رسائل الوضع التجريبي (10 رسائل). استخدم مفتاحاً فعلياً.",
  too_many_requests: "طلبات كثيرة إلى Tawked. حاول بعد قليل.",
  rate_limited: "تم تجاوز حد الإرسال. حاول بعد قليل.",
  ip_rate_limited: "تم تجاوز حد الإرسال من هذا العنوان. حاول بعد قليل.",
  spend_cap_reached: "وصلت إلى سقف الصرف المحدد في Tawked.",
  resend_limit_reached: "تم تجاوز عدد مرات إعادة الإرسال.",
  invalid_request: "طلب غير صالح.",
  invalid_json: "طلب غير صالح.",
  service_required: "المفتاح غير مرتبط بتطبيق في Tawked.",
  send_failed: "تعذّر إرسال الرسالة من Tawked. حاول مرة أخرى.",
  internal_error: "خطأ مؤقت في Tawked. حاول مرة أخرى.",
  network_error: "تعذّر الاتصال بـ Tawked. تحقق من الإنترنت وحاول لاحقاً.",
  timeout: "انتهت مهلة الاتصال بـ Tawked. حاول مرة أخرى.",
  bad_response: "رد غير متوقع من Tawked.",
};
const STATUS_AR: Record<string, string> = {
  verified: "تم التحقق بنجاح.",
  invalid_code: "الرمز غير صحيح.",
  too_many_attempts: "محاولات كثيرة خاطئة. اطلب رمزاً جديداً.",
  failed: "فشلت عملية التحقق. اطلب رمزاً جديداً.",
  expired: "انتهت صلاحية الرمز. اطلب رمزاً جديداً.",
  canceled: "أُلغيت عملية التحقق. اطلب رمزاً جديداً.",
};
export function tawkedErrorMessage(code: string): string {
  return ERRORS_AR[code] ?? "تعذّر إكمال العملية مع Tawked. حاول مرة أخرى.";
}
export function tawkedStatusMessage(status: string): string {
  return STATUS_AR[status] ?? "حالة غير معروفة.";
}

/** رقم سعودي جوال → "+9665XXXXXXXX"، وإلا null. */
export function normalizeSaudiMobile(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const d = input.replace(/[\s\-()]/g, "");
  const m = /^(?:\+?966|00966|0)?(5\d{8})$/.exec(d);
  return m ? `+966${m[1]}` : null;
}
export function maskPhone(e164: string): string {
  return e164.length >= 6 ? `${e164.slice(0, 5)}****${e164.slice(-2)}` : "****";
}

/** وضع المفتاح من بادئته فقط (لا يكشف المفتاح). */
export function keyMode(key: string): "test" | "live" | "unknown" {
  return key.startsWith("tk_test_") ? "test" : key.startsWith("tk_live_") ? "live" : "unknown";
}
export function isPlausibleKey(key: unknown): key is string {
  return typeof key === "string" && /^tk_(test|live)_[A-Za-z0-9_\-]{8,190}$/.test(key);
}

export type TawkedFail = { ok: false; code: string; httpStatus: number; message: string; retryAfter?: number };
export type StartOk = { ok: true; id: string; status: string; expiresAt: string | null };
export type CheckOk = { ok: true; verified: boolean; status: string; attemptsRemaining: number | null; message: string };

export function createTawkedClient(opts: { apiKey: string; fetchImpl: TawkedFetch; timeoutMs?: number; base?: string }) {
  const base = opts.base ?? TAWKED_BASE;

  async function call(path: string, body: unknown, extraHeaders: Record<string, string> = {}): Promise<{ status: number; json: Record<string, unknown> | null; retryAfter?: number } | TawkedFail> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 15000);
    try {
      const res = await opts.fetchImpl(`${base}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json", ...extraHeaders },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      let json: Record<string, unknown> | null = null;
      try { const t = await res.text(); json = t ? JSON.parse(t) as Record<string, unknown> : null; } catch { json = null; }
      const ra = Number(res.headers.get("retry-after"));
      return { status: res.status, json, retryAfter: Number.isFinite(ra) && ra > 0 ? ra : undefined };
    } catch (e) {
      const aborted = e instanceof Error && e.name === "AbortError";
      const code = aborted ? "timeout" : "network_error";
      return { ok: false, code, httpStatus: 0, message: tawkedErrorMessage(code) };
    } finally { clearTimeout(timer); }
  }
  const isFail = (r: unknown): r is TawkedFail => typeof r === "object" && r !== null && (r as { ok?: unknown }).ok === false;
  const failFrom = (r: { status: number; json: Record<string, unknown> | null; retryAfter?: number }): TawkedFail => {
    const code = typeof r.json?.error === "string" ? r.json.error : (r.status === 401 ? "unauthorized" : r.status === 402 ? "insufficient_credits" : r.status === 429 ? "too_many_requests" : r.status >= 500 ? "internal_error" : "bad_response");
    return { ok: false, code, httpStatus: r.status, message: tawkedErrorMessage(code), retryAfter: r.retryAfter };
  };

  return {
    /** إرسال رمز تحقق. to بصيغة +9665XXXXXXXX. */
    async start(a: { to: string; lang?: "ar" | "en"; reference?: string; clientIp?: string; idempotencyKey?: string }): Promise<StartOk | TawkedFail> {
      const body: Record<string, unknown> = { to: a.to, lang: a.lang ?? "ar" };
      if (a.reference) body.reference = a.reference.slice(0, 64);
      if (a.clientIp) body.client_ip = a.clientIp;
      const r = await call("/verify/start", body, a.idempotencyKey ? { "Idempotency-Key": a.idempotencyKey } : {});
      if (isFail(r)) return r;
      if (r.status === 201 && typeof r.json?.id === "string") {
        return { ok: true, id: r.json.id, status: String(r.json.status ?? "pending"), expiresAt: typeof r.json.expires_at === "string" ? r.json.expires_at : null };
      }
      return failFrom(r);
    },
    /** التحقق من الرمز (يُرسل كما هو بلا تعديل). */
    async check(a: { id: string; code: string }): Promise<CheckOk | TawkedFail> {
      const r = await call("/verify/check", { id: a.id, code: a.code });
      if (isFail(r)) return r;
      if (r.status === 200 && typeof r.json?.verified === "boolean") {
        const status = String(r.json.status ?? (r.json.verified ? "verified" : "failed"));
        const ar = r.json.attempts_remaining;
        return { ok: true, verified: r.json.verified, status, attemptsRemaining: typeof ar === "number" ? ar : null, message: tawkedStatusMessage(status) };
      }
      return failFrom(r);
    },
    /**
     * فحص الاتصال والمفتاح بلا إرسال ولا تكلفة: verify/check بمعرّف عشوائي.
     * 404 not_found = المفتاح مقبول. 401/403 = المفتاح مرفوض. (استنتاج من التوثيق؛ يُؤكَّد بمفتاح حقيقي.)
     */
    async ping(): Promise<{ ok: boolean; code: string; message: string }> {
      const r = await call("/verify/check", { id: crypto.randomUUID(), code: "000000" });
      if (isFail(r)) return { ok: false, code: r.code, message: r.message };
      const f = failFrom(r);
      if (r.status === 404 && f.code === "not_found") return { ok: true, code: "ok", message: "المفتاح مقبول (فحص مبدئي بلا إرسال). التأكيد النهائي بإرسال رمز اختبار." };
      if (r.status === 200) return { ok: true, code: "ok", message: "تم الوصول إلى Tawked (فحص مبدئي). التأكيد النهائي بإرسال رمز اختبار." };
      return { ok: false, code: f.code, message: f.message };
    },
  };
}
