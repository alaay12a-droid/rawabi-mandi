import type { Request, RequestHandler } from "express";
import { logger } from "../lib/logger";
import { createSmsGuard, type GuardKind } from "../lib/smsGuard";
import { resolveOptionalDashboardActor } from "./dashboard-auth";

const guard = createSmsGuard({ env: { SMS_ADMIN_TOKEN: process.env["SMS_ADMIN_TOKEN"] }, log: logger });

function clientIp(req: Request): string {
  const last = req.get("x-forwarded-for")?.split(",").pop()?.trim();
  return last || req.ip || "";
}

/** حماية مسارات SMS الإدارية القديمة بلا كسر التطبيق الحالي (انظر lib/smsGuard.ts). */
export const smsAdminGuard = (kind: GuardKind): RequestHandler => async (req, res, next) => {
  let isDashboardAdmin = false;
  try { isDashboardAdmin = (await resolveOptionalDashboardActor(req))?.role === "admin"; } catch { isDashboardAdmin = false; }
  const r = guard.evaluate(kind, { ip: clientIp(req), token: req.get("x-sms-admin-token") ?? undefined, isDashboardAdmin, phone: (req.body as { phone?: unknown } | undefined)?.phone });
  if (!r.ok) { res.status(r.status).json({ error: r.error }); return; }
  next();
};
