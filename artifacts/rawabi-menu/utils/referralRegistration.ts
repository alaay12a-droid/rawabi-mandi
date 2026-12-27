// Registering a referral code for a new customer.
//
// The old flow sent the code once, ignored every failure and deleted the stored code right
// away, so one weak connection (or a sleeping server) silently lost the referral. These
// helpers tell the three outcomes apart so the caller can retry only when a retry can help.
// Pure: fetch and storage are passed in, so it is testable without React Native.

export interface PendingReferral {
  code: string;
  phone: string;
  name: string;
  createdAt: number;
}

export type RegisterOutcome =
  | { kind: "done" }
  | { kind: "rejected"; message: string }
  | { kind: "retry" };

/** AsyncStorage key of a referral waiting for a retry (Android). */
export const PENDING_REFERRAL_RETRY_KEY = "@rawabi_pending_referral_v2";

export const PENDING_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** Trim, uppercase and drop spaces / dashes people add when typing or pasting a code. */
export function normalizeReferralCode(input: string | null | undefined): string {
  return (input ?? "").toUpperCase().replace(/[\s\-_]/g, "");
}

/** The server only accepts codes that start with REF. */
export function looksLikeReferralCode(code: string): boolean {
  return /^REF[A-Z0-9]{2,}$/.test(code);
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  status: number;
  json: () => Promise<unknown>;
}>;

export async function registerReferral(
  fetchFn: FetchLike,
  apiBase: string,
  p: { code: string; phone: string; name: string },
): Promise<RegisterOutcome> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchFn(`${apiBase}/api/referrals/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ referralCode: p.code, referredPhone: p.phone, referredName: p.name }),
    });
  } catch {
    return { kind: "retry" };
  }

  // 200 = already referred before, 201 = registered now. Both mean the work is done.
  if (res.status === 200 || res.status === 201) return { kind: "done" };

  // 400 bad / own code, 403 referrals switched off, 404 unknown code: retrying cannot help.
  if (res.status === 400 || res.status === 403 || res.status === 404) {
    let message = "";
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body?.error === "string") message = body.error;
    } catch {}
    return { kind: "rejected", message: message || "تعذّر تسجيل كود الإحالة" };
  }

  // 429 / 5xx / anything unexpected (server waking up, overloaded): try again later.
  return { kind: "retry" };
}

export function isPendingExpired(p: PendingReferral, now: number): boolean {
  return !(p.createdAt > 0) || now - p.createdAt > PENDING_MAX_AGE_MS;
}

export interface PendingStore {
  read: () => Promise<PendingReferral | null>;
  write: (p: PendingReferral) => Promise<void>;
  clear: () => Promise<void>;
}

/**
 * Tries a stored referral again (called when the app starts). Keeps it only while a later
 * attempt can still succeed.
 */
export async function retryPendingReferral(deps: {
  store: PendingStore;
  register: (p: { code: string; phone: string; name: string }) => Promise<RegisterOutcome>;
  now: number;
}): Promise<"none" | "done" | "rejected" | "retry" | "expired"> {
  let pending: PendingReferral | null = null;
  try {
    pending = await deps.store.read();
  } catch {
    return "none";
  }
  if (!pending) return "none";
  if (isPendingExpired(pending, deps.now)) {
    await deps.store.clear().catch(() => {});
    return "expired";
  }
  const outcome = await deps.register(pending);
  if (outcome.kind === "retry") return "retry";
  await deps.store.clear().catch(() => {});
  return outcome.kind;
}
