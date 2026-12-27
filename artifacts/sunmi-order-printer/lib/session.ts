// Session restore rules. The server cookie stays the only credential and the
// server stays the authority: a cached profile is used ONLY to keep the
// terminal open while the server cannot be reached (e.g. boot before Wi-Fi).
// A 401 always ends the session. No password or token is ever stored here.

export interface SessionUser { id: number; username: string; role: string; branchIds?: number[] }

export interface SessionDeps<U extends SessionUser> {
  me: () => Promise<U>;
  loadCached: () => Promise<U | null>;
  saveCached: (user: U) => Promise<void>;
  clearCached: () => Promise<void>;
  isUnauthorized: (error: unknown) => boolean;
}

export type SessionResult<U> =
  | { status: 'ok'; user: U }                       // verified by the server
  | { status: 'offline'; user: U | null }           // server unreachable; cached profile (if any)
  | { status: 'expired'; hadCache: boolean }        // server said 401
  | { status: 'error'; message: string };

export async function restoreSession<U extends SessionUser>(deps: SessionDeps<U>): Promise<SessionResult<U>> {
  const cached = await deps.loadCached().catch(() => null);
  try {
    const user = await deps.me();
    await deps.saveCached(user).catch(() => {});
    return { status: 'ok', user };
  } catch (error) {
    if (deps.isUnauthorized(error)) {
      await deps.clearCached().catch(() => {});
      return { status: 'expired', hadCache: !!cached };
    }
    return { status: 'offline', user: cached };
  }
}

/** Only non-secret identity fields are ever persisted. */
export function toCachedProfile(user: SessionUser): SessionUser {
  const profile: SessionUser = { id: user.id, username: user.username, role: user.role };
  if (Array.isArray(user.branchIds)) profile.branchIds = user.branchIds.filter(id => Number.isInteger(id));
  return profile;
}
