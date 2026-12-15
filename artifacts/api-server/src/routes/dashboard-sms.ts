// إعدادات الرسائل النصية والتحقق OTP (Tawked) — للمدير فقط. المنطق في lib/tawkedAdmin.ts. لا يغيّر مزودي الرسائل الحاليين (routes/sms.ts).
import { Router, type Request } from "express";
import { z } from "zod";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db, appSettingsTable, smsSendLogTable } from "@workspace/db";
import { logger } from "../lib/logger";
import { requireDashboardAdmin, type DashboardActor } from "./dashboard-auth";
import { createTawkedAdmin } from "../lib/tawkedAdmin";

const router = Router();

const admin = createTawkedAdmin({
  getSetting: async (key) => (await db.select().from(appSettingsTable).where(eq(appSettingsTable.key, key)))[0]?.value ?? null,
  setSetting: async (key, value) => {
    await db.insert(appSettingsTable).values({ key, value })
      .onConflictDoUpdate({ target: appSettingsTable.key, set: { value, updatedAt: new Date() } });
  },
  deleteSetting: async (key) => { await db.delete(appSettingsTable).where(eq(appSettingsTable.key, key)); },
  insertLog: async (e) => { await db.insert(smsSendLogTable).values(e); },
  listLogs: async (limit) => {
    const rows = await db.select().from(smsSendLogTable).orderBy(desc(smsSendLogTable.createdAt)).limit(limit);
    return rows.map((r) => ({ id: r.id, createdAt: r.createdAt.toISOString(), purpose: r.purpose, phoneMasked: r.phoneMasked, status: r.status, errorCode: r.errorCode, providerRef: r.providerRef, actorUserId: r.actorUserId }));
  },
  countSentSince: async (purpose, sinceMs) => {
    const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(smsSendLogTable)
      .where(and(eq(smsSendLogTable.purpose, purpose), eq(smsSendLogTable.status, "sent"), gte(smsSendLogTable.createdAt, new Date(sinceMs))));
    return row?.n ?? 0;
  },
  env: { TAWKED_API_KEY: process.env["TAWKED_API_KEY"], SETTINGS_ENCRYPTION_KEY: process.env["SETTINGS_ENCRYPTION_KEY"] },
  fetchImpl: (url, init) => fetch(url, init),
  log: logger,
});

// آخر عنوان في X-Forwarded-For يضيفه وسيط Render (لا يستطيع العميل تزويره)
function clientIp(req: Request): string {
  const last = req.get("x-forwarded-for")?.split(",").pop()?.trim();
  return last || req.ip || "";
}
const actorOf = (res: { locals: Record<string, unknown> }) => res.locals.dashboardActor as DashboardActor;

router.get("/dashboard/sms-tawked/settings", requireDashboardAdmin, async (_req, res) => {
  const r = await admin.getStatus(); res.status(r.status).json(r.body);
});

router.put("/dashboard/sms-tawked/settings", requireDashboardAdmin, async (req, res) => {
  const p = z.object({ enabled: z.boolean().optional(), apiKey: z.string().max(300).optional(), clearKey: z.boolean().optional() }).safeParse(req.body);
  if (!p.success) { res.status(400).json({ error: "بيانات غير صحيحة" }); return; }
  const r = await admin.saveSettings(p.data, actorOf(res).id); res.status(r.status).json(r.body);
});

router.post("/dashboard/sms-tawked/check-connection", requireDashboardAdmin, async (_req, res) => {
  const r = await admin.checkConnection(actorOf(res).id); res.status(r.status).json(r.body);
});

router.post("/dashboard/sms-tawked/test-send", requireDashboardAdmin, async (req, res) => {
  const r = await admin.sendTest((req.body as { phone?: unknown } | undefined)?.phone, actorOf(res).id, clientIp(req));
  res.status(r.status).json(r.body);
});

router.post("/dashboard/sms-tawked/test-check", requireDashboardAdmin, async (req, res) => {
  const b = (req.body ?? {}) as { id?: unknown; code?: unknown };
  const r = await admin.checkTest(b.id, b.code, actorOf(res).id); res.status(r.status).json(r.body);
});

router.get("/dashboard/sms-tawked/logs", requireDashboardAdmin, async (req, res) => {
  const r = await admin.listLogs(req.query["limit"]); res.status(r.status).json(r.body);
});

export default router;
