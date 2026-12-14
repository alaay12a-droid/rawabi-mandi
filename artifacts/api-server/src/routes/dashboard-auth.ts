import { Router, type RequestHandler } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { branchesTable, dashboardUserBranchesTable, dashboardUsersTable } from "@workspace/db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { logger } from "../lib/logger";
import { isEmailConfigured, sendAccountRecoveryEmail } from "../lib/sendEmail";
import { createAccountRecovery } from "../lib/accountRecovery";

const router = Router();

const JWT_SECRET = process.env["DASHBOARD_JWT_SECRET"];
if (!JWT_SECRET) throw new Error("DASHBOARD_JWT_SECRET env var is required");
const JWT_SECRET_STR: string = JWT_SECRET;
const COOKIE_NAME = "dashboard_token";
const COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

function signToken(userId: number, role: string): string {
  return jwt.sign({ userId, role }, JWT_SECRET_STR, { expiresIn: "7d" });
}

function verifyToken(token: string): { userId: number; role: string } | null {
  try {
    const payload = jwt.verify(token, JWT_SECRET_STR) as { userId: number; role: string };
    return payload;
  } catch {
    return null;
  }
}

export interface DashboardActor {
  id: number;
  username: string;
  role: string;
  branchIds: number[];
}

/**
 * Resolves the dashboard_token cookie to the user's current database access.
 * The token's role is deliberately not used as an authorization decision.
 */
export async function resolveOptionalDashboardActor(req: Parameters<RequestHandler>[0]): Promise<DashboardActor | null> {
  const token = req.cookies?.[COOKIE_NAME] as string | undefined;
  if (!token) return null;

  const payload = verifyToken(token);
  if (!payload) return null;

  const [user] = await db
    .select({
      id: dashboardUsersTable.id,
      username: dashboardUsersTable.username,
      role: dashboardUsersTable.role,
    })
    .from(dashboardUsersTable)
    .where(eq(dashboardUsersTable.id, payload.userId))
    .limit(1);
  if (!user) return null;

  const branchRows = user.role === "admin"
    ? await db.select({ id: branchesTable.id }).from(branchesTable)
    : await db
      .select({ id: dashboardUserBranchesTable.branchId })
      .from(dashboardUserBranchesTable)
      .where(eq(dashboardUserBranchesTable.dashboardUserId, user.id));

  return {
    ...user,
    branchIds: branchRows.map((branch) => branch.id),
  };
}

function rejectCrossOriginRequest(req: Parameters<RequestHandler>[0], res: Parameters<RequestHandler>[1]): boolean {
  const origin = req.get("origin");
  if (!origin) return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    res.status(403).json({ error: "مصدر الطلب غير مسموح" });
    return true;
  }
  const requestHost = req.get("host");
  if (!requestHost || originHost !== requestHost) {
    res.status(403).json({ error: "مصدر الطلب غير مسموح" });
    return true;
  }
  return false;
}

/** Requires a current database-backed dashboard session. */
export const requireDashboardUser: RequestHandler = async (req, res, next) => {
  if (rejectCrossOriginRequest(req, res)) return;
  const actor = await resolveOptionalDashboardActor(req);
  if (!actor) {
    res.status(401).json({ error: "غير مصرح" });
    return;
  }
  res.locals.dashboardActor = actor;
  next();
};

/**
 * Require a current dashboard admin session authenticated by the existing
 * httpOnly dashboard_token cookie.
 */
export const requireDashboardAdmin: RequestHandler = async (req, res, next) => {
  if (rejectCrossOriginRequest(req, res)) return;
  const actor = await resolveOptionalDashboardActor(req);
  if (!actor) {
    res.status(401).json({ error: "غير مصرح" });
    return;
  }
  if (actor.role !== "admin") {
    res.status(403).json({ error: "صلاحيات المشرف مطلوبة" });
    return;
  }
  res.locals.dashboardActor = actor;
  next();
};

router.post("/dashboard/auth/login", async (req, res) => {
  const { username, password } = req.body as { username?: string; password?: string };

  req.log.info({ username, ip: req.ip, ua: req.headers["user-agent"] }, "[LOGIN] Attempt received");

  if (!username || !password) {
    req.log.warn({ username }, "[LOGIN] Missing username or password");
    res.status(400).json({ error: "اسم المستخدم وكلمة المرور مطلوبان" });
    return;
  }

  let user: Omit<typeof dashboardUsersTable.$inferSelect, "email"> | undefined;
  try {
    const rows = await db
      .select({
        id: dashboardUsersTable.id,
        username: dashboardUsersTable.username,
        passwordHash: dashboardUsersTable.passwordHash,
        role: dashboardUsersTable.role,
        createdAt: dashboardUsersTable.createdAt,
      })
      .from(dashboardUsersTable)
      .where(eq(dashboardUsersTable.username, username))
      .limit(1);
    user = rows[0];
  } catch (dbErr) {
    req.log.error({ err: dbErr }, "[LOGIN] DB error during user lookup");
    res.status(500).json({ error: "خطأ في قاعدة البيانات" });
    return;
  }

  if (!user) {
    req.log.warn({ username }, "[LOGIN] User not found in DB");
    res.status(401).json({ error: "بيانات الدخول غير صحيحة" });
    return;
  }

  req.log.info({ username, userId: user.id }, "[LOGIN] User found, verifying password");

  let valid = false;
  try {
    valid = await bcrypt.compare(password, user.passwordHash);
  } catch (bcryptErr) {
    req.log.error({ err: bcryptErr }, "[LOGIN] bcrypt error");
    res.status(500).json({ error: "خطأ في التحقق من كلمة المرور" });
    return;
  }

  req.log.info({ username, userId: user.id, valid }, "[LOGIN] Password verification result");

  if (!valid) {
    req.log.warn({ username }, "[LOGIN] Wrong password");
    res.status(401).json({ error: "بيانات الدخول غير صحيحة" });
    return;
  }

  const token = signToken(user.id, user.role);
  const isProduction = process.env["NODE_ENV"] === "production";
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    maxAge: COOKIE_MAX_AGE,
  });

  req.log.info(
    { username: user.username, userId: user.id, secure: isProduction, sameSite: isProduction ? "none" : "lax" },
    "[LOGIN] Success — cookie set"
  );
  res.json({ id: user.id, username: user.username, role: user.role });
});

router.get("/dashboard/auth/me", async (req, res) => {
  const actor = await resolveOptionalDashboardActor(req);
  if (!actor) {
    res.status(401).json({ error: "غير مصرح" });
    return;
  }
  res.json(actor);
});

router.post("/dashboard/auth/logout", (req, res) => {
  res.clearCookie(COOKIE_NAME);
  res.json({ ok: true });
});

// Temporary: returns admin username for the logged-in user (requires valid JWT cookie)
router.get("/dashboard/auth/admin-info", async (req, res) => {
  const token = req.cookies?.[COOKIE_NAME] as string | undefined;
  if (!token) { res.status(401).json({ error: "غير مصرح" }); return; }
  const payload = verifyToken(token);
  if (!payload) { res.status(401).json({ error: "جلسة منتهية" }); return; }
  const [user] = await db.select({ id: dashboardUsersTable.id, username: dashboardUsersTable.username, role: dashboardUsersTable.role })
    .from(dashboardUsersTable).where(eq(dashboardUsersTable.id, payload.userId)).limit(1);
  if (!user) { res.status(404).json({ error: "غير موجود" }); return; }
  res.json({ username: user.username, role: user.role });
});

// ── استعادة الحساب: رمز إلى البريد المسجّل ثم اسم المستخدم أو كلمة مرور جديدة (المنطق في lib/accountRecovery.ts) ──
const recovery = createAccountRecovery({
  isEmailConfigured,
  findByEmail: async (email) => {
    const [u] = await db.select({ id: dashboardUsersTable.id, username: dashboardUsersTable.username })
      .from(dashboardUsersTable).where(sql`lower(${dashboardUsersTable.email}) = ${email}`).limit(1);
    return u ?? null;
  },
  sendCode: sendAccountRecoveryEmail,
  hashPassword: (password) => bcrypt.hash(password, 12),
  savePassword: async (userId, passwordHash) => {
    await db.update(dashboardUsersTable).set({ passwordHash }).where(eq(dashboardUsersTable.id, userId));
  },
  log: logger,
});

// عنوان العميل لحدود الاستعادة. خلف Render يكون req.ip هو عنوان الوسيط لكل الناس، فنأخذ آخر عنوان في X-Forwarded-For
// (يضيفه الوسيط نفسه ولا يستطيع العميل تزويره). لا نغيّر إعداد trust proxy العام حتى لا نمس بقية النظام.
function recoveryClientIp(req: Parameters<RequestHandler>[0]): string {
  const xff = req.get("x-forwarded-for");
  const last = xff ? xff.split(",").pop()?.trim() : "";
  return last || req.ip || "";
}

router.post("/dashboard/auth/forgot-password", async (req, res) => {
  const r = await recovery.start((req.body as { email?: unknown } | undefined)?.email, recoveryClientIp(req));
  res.status(r.status).json(r.body);
});

router.post("/dashboard/auth/recover-username", async (req, res) => {
  const b = (req.body ?? {}) as { email?: unknown; code?: unknown };
  const r = await recovery.recoverUsername(b.email, b.code, recoveryClientIp(req));
  res.status(r.status).json(r.body);
});

router.post("/dashboard/auth/reset-password", async (req, res) => {
  const b = (req.body ?? {}) as { email?: unknown; code?: unknown; newPassword?: unknown };
  const r = await recovery.resetPassword(b.email, b.code, b.newPassword, recoveryClientIp(req));
  res.status(r.status).json(r.body);
});

export async function seedDashboardAdmin(): Promise<void> {
  const adminUsername = process.env["ADMIN_USERNAME"];
  const adminPassword = process.env["ADMIN_PASSWORD"];
  if (!adminUsername || !adminPassword) {
    logger.warn("ADMIN_USERNAME / ADMIN_PASSWORD not set — skipping admin seed");
    return;
  }

  const passwordHash = await bcrypt.hash(adminPassword, 12);

  const [existing] = await db
    .select({ id: dashboardUsersTable.id })
    .from(dashboardUsersTable)
    .where(eq(dashboardUsersTable.role, "admin"))
    .limit(1);

  if (existing) {
    // Admin exists — always sync password from ADMIN_PASSWORD env var so it is predictable
    await db
      .update(dashboardUsersTable)
      .set({ passwordHash, username: adminUsername })
      .where(eq(dashboardUsersTable.id, existing.id));
    logger.info({ username: adminUsername }, "Dashboard admin password synced from env var");
    const adminEmail = (process.env["ADMIN_EMAIL"] ?? "").trim().toLowerCase();
    if (adminEmail) {
      try {
        await db.update(dashboardUsersTable).set({ email: adminEmail })
          .where(and(eq(dashboardUsersTable.id, existing.id), isNull(dashboardUsersTable.email)));
      } catch (e) {
        logger.warn({ err: e }, "ADMIN_EMAIL could not be saved (is the email column added? is it used by another user?)");
      }
    }
    return;
  }

  await db.insert(dashboardUsersTable).values({
    username: adminUsername,
    passwordHash,
    role: "admin",
  });
  logger.info({ username: adminUsername }, "Dashboard admin seeded");
}

export default router;
