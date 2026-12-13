// إرسال طلبات تطبيق روابي إلى كاشير منصة چڤن (JIVN).
// - ملف مستقل: لا يغيّر الطلب ولا المخزون ولا قاعدة بيانات روابي، ولا يعطّل الطلب أبداً (كل خطأ يُسجَّل فقط).
// - يعمل فقط إذا وُجد المتغيران JIVN_API_URL و JIVN_API_KEY في بيئة التشغيل. بدونهما لا يفعل شيئاً.
// - الإرسال بعد حفظ الطلب (لا يؤخّر ردّ التطبيق). عند الفشل: إعادة محاولة بتأخير متزايد، ثم مسح دوري للطلبات الحديثة
//   (آخر 3 ساعات) يعيد إرسال ما لم يصل. الكاشير يمنع التكرار بالرقم المرجعي، فإعادة الإرسال آمنة.
import { db, ordersTable } from "@workspace/db";
import { and, gte, inArray, desc } from "drizzle-orm";
import { logger } from "./logger.js";

type Order = typeof ordersTable.$inferSelect;

const RETRY_DELAYS_MS = [2_000, 10_000, 60_000, 300_000];
const SWEEP_EVERY_MS = 2 * 60_000;
const SWEEP_WINDOW_MS = 3 * 60 * 60_000;
const SWEEP_MAX = 25;
const TIMEOUT_MS = 8_000;

const delivered = new Set<number>();   // وصلت للكاشير
const rejected = new Set<number>();    // رفضها الكاشير نهائياً (بيانات غير صالحة) — لا نعيد المحاولة
const inFlight = new Set<number>();

const cfg = () => {
  const url = (process.env["JIVN_API_URL"] ?? "").trim().replace(/\/+$/, "");
  const key = (process.env["JIVN_API_KEY"] ?? "").trim();
  return url && key ? { url, key } : null;
};

export const isJivnEnabled = () => cfg() !== null;

const halalas = (sar: unknown) => Math.max(0, Math.round(Number(sar) * 100) || 0);

type Line = {
  id?: unknown; name?: unknown; price?: unknown; quantity?: unknown;
  customization?: { size?: string; riceType?: string; addon?: string; variantName?: string; selectedOptions?: { groupName: string; choice: string }[] };
};

export function buildJivnPayload(order: Order) {
  const items = (Array.isArray(order.items) ? (order.items as Line[]) : []).map((i) => {
    const c = i.customization ?? {};
    const opts = [c.size, c.variantName, c.riceType, c.addon, ...(c.selectedOptions ?? []).map((o) => `${o.groupName}: ${o.choice}`)].filter(Boolean).join("، ");
    return { externalItemId: String(i.id ?? ""), name: String(i.name ?? ""), quantity: Number(i.quantity) || 1, unitPrice: halalas(i.price), options: opts || null };
  });
  return {
    externalRef: `rawabi-${order.id}`,
    orderNumber: order.dailyNumber,
    createdAt: order.createdAt?.toISOString?.() ?? null,
    orderType: order.orderType,                    // delivery | pickup
    paymentMethod: order.paymentMethod,
    customer: { name: order.customerName, phone: order.customerPhone, address: order.customerAddress ?? null, lat: order.deliveryLat ?? null, lng: order.deliveryLng ?? null },
    branch: { id: order.branchId ?? null, name: order.branchName ?? null },
    notes: order.notes ?? null,
    deliveryFee: order.deliveryFee,                // بالهللة (كما هي مخزَّنة في روابي)
    discount: order.discountAmount ?? 0,
    total: order.totalPrice,
    items,
  };
}

/** يرجع: 'ok' وصل (أو وصل سابقاً) | 'retry' فشل مؤقت | 'reject' رفض نهائي */
async function post(order: Order): Promise<"ok" | "retry" | "reject"> {
  const c = cfg();
  if (!c) return "reject";
  try {
    const res = await fetch(`${c.url}/app-api/v1/integrations/rawabi/orders`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${c.key}` },
      body: JSON.stringify(buildJivnPayload(order)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) return "ok";
    if (res.status === 408 || res.status === 429 || res.status >= 500) return "retry";
    if (res.status === 401 || res.status === 403) { logger.error({ orderId: order.id, status: res.status }, "JIVN: المفتاح مرفوض — راجع JIVN_API_KEY"); return "retry"; }
    logger.error({ orderId: order.id, status: res.status }, "JIVN: رفض الكاشير الطلب نهائياً");
    return "reject";
  } catch (err) {
    logger.warn({ orderId: order.id, err: (err as Error).message }, "JIVN: تعذّر الاتصال");
    return "retry";
  }
}

async function attempt(order: Order, n: number): Promise<void> {
  if (delivered.has(order.id) || rejected.has(order.id)) return;
  const r = await post(order);
  if (r === "ok") { delivered.add(order.id); inFlight.delete(order.id); logger.info({ orderId: order.id }, "JIVN: وصل الطلب إلى الكاشير"); return; }
  if (r === "reject") { rejected.add(order.id); inFlight.delete(order.id); return; }
  if (n < RETRY_DELAYS_MS.length) { setTimeout(() => { void attempt(order, n + 1); }, RETRY_DELAYS_MS[n]).unref?.(); return; }
  inFlight.delete(order.id);   // يتولاه المسح الدوري
  logger.warn({ orderId: order.id }, "JIVN: لم يصل بعد المحاولات — سيعيده المسح الدوري");
}

/** يُستدعى بعد حفظ الطلب. لا يرمي خطأ ولا ينتظر. */
export function forwardOrderToJivn(order: Order): void {
  try {
    if (!cfg() || inFlight.has(order.id) || delivered.has(order.id)) return;
    inFlight.add(order.id);
    void attempt(order, 0).catch((err) => { inFlight.delete(order.id); logger.warn({ err: String(err) }, "JIVN: خطأ غير متوقع"); });
  } catch (err) {
    logger.warn({ err: String(err) }, "JIVN: خطأ غير متوقع");
  }
}

async function sweep(): Promise<void> {
  if (!cfg()) return;
  try {
    const since = new Date(Date.now() - SWEEP_WINDOW_MS);
    const rows = await db.select().from(ordersTable)
      .where(and(gte(ordersTable.createdAt, since), inArray(ordersTable.status, ["pending", "preparing", "ready"] as const)))
      .orderBy(desc(ordersTable.createdAt)).limit(100);
    let sent = 0;
    for (const o of rows.reverse()) {
      if (delivered.has(o.id) || rejected.has(o.id) || inFlight.has(o.id)) continue;
      if (sent++ >= SWEEP_MAX) break;
      inFlight.add(o.id);
      await attempt(o, RETRY_DELAYS_MS.length);   // محاولة واحدة بلا جدولة إضافية
      inFlight.delete(o.id);
    }
  } catch (err) {
    logger.warn({ err: String(err) }, "JIVN: فشل المسح الدوري");
  }
}

export function startJivnSweep(): void {
  if (!cfg()) { logger.info("JIVN: الربط غير مفعّل (لا JIVN_API_URL/JIVN_API_KEY)"); return; }
  logger.info("JIVN: الربط مفعّل");
  setTimeout(() => { void sweep(); }, 30_000).unref?.();
  setInterval(() => { void sweep(); }, SWEEP_EVERY_MS).unref?.();
}
