import { toCachedProfile, type SessionUser } from './session';

// Encrypted (Android Keystore) copy of the signed-in profile: id, username, role.
// Never the password or the cookie. Loaded lazily so a missing native module
// cannot stop the app from starting.
const KEY = 'sunmi_session_profile';
type Store = typeof import('expo-secure-store');
let storePromise: Promise<Store> | null = null;
const store = () => (storePromise ??= import('expo-secure-store'));

export async function loadCachedProfile<U extends SessionUser>(): Promise<U | null> {
  try {
    const raw = await (await store()).getItemAsync(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SessionUser>;
    if (typeof parsed.id !== 'number' || typeof parsed.username !== 'string' || typeof parsed.role !== 'string') return null;
    return toCachedProfile(parsed as SessionUser) as U;
  } catch {
    return null;
  }
}

export async function saveCachedProfile(user: SessionUser): Promise<void> {
  await (await store()).setItemAsync(KEY, JSON.stringify(toCachedProfile(user)));
}

export async function clearCachedProfile(): Promise<void> {
  try { await (await store()).deleteItemAsync(KEY); } catch {}
}
