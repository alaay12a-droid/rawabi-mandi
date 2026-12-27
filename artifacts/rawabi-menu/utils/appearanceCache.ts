// Last-known brand appearance (theme, accent colour, logo background).
//
// The server owns these three values. The app used to read them only from the network at
// startup and never stored them on a customer's device, so with no internet it fell back to
// the built-in defaults (a different, beige/brown look). Keeping the last value the server
// gave on the device removes that dependency. Pure functions, no React / storage, so the
// startup decision can be tested on its own.

export interface Appearance {
  bgTheme: string;
  accentColor: string;
  logoBg: string;
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/** Returns a clean Appearance, or null when the value is missing or malformed. */
export function parseAppearance(raw: unknown, validThemes: readonly string[]): Appearance | null {
  if (!raw || typeof raw !== "object") return null;
  const { bgTheme, accentColor, logoBg } = raw as Record<string, unknown>;
  if (typeof bgTheme !== "string" || !validThemes.includes(bgTheme)) return null;
  if (typeof accentColor !== "string" || !HEX_COLOR.test(accentColor)) return null;
  if (typeof logoBg !== "string" || !HEX_COLOR.test(logoBg)) return null;
  return { bgTheme, accentColor, logoBg };
}

export function sameAppearance(a: Appearance | null, b: Appearance | null): boolean {
  if (!a || !b) return a === b;
  return a.bgTheme === b.bgTheme && a.accentColor === b.accentColor && a.logoBg === b.logoBg;
}

export interface StartupDeps {
  /** Reads the stored last-known appearance (already parsed), null if none. */
  readCache: () => Promise<Appearance | null>;
  /** Asks the server. May reject (offline) or resolve with anything. */
  fetchRemote: () => Promise<unknown>;
  validThemes: readonly string[];
  /** How long to wait for the server on a first launch that has nothing stored. */
  firstLaunchWaitMs: number;
}

export interface StartupResult {
  /** Appearance to render with from the first frame; null = use built-in defaults. */
  initial: Appearance | null;
  /**
   * Appearance the server gave later (after `initial` was chosen) that should replace it,
   * or null. Never rejects. Callers apply it only when it differs from what is on screen.
   */
  later: Promise<Appearance | null>;
  /** The raw server response, when it was already received before `initial` was chosen. */
  remoteRaw?: unknown;
}

const NEVER = Symbol("timeout");

/**
 * Decides what the first frame uses.
 *  - A stored appearance exists  → render with it immediately; the server answer arrives in `later`.
 *  - Nothing stored (first launch) → wait briefly for the server so the very first frame is
 *    already right; if it is slow or offline, start with defaults and let `later` correct it.
 */
export async function resolveStartupAppearance(deps: StartupDeps): Promise<StartupResult> {
  const remote = deps.fetchRemote().then(
    (raw) => ({ ok: true as const, raw }),
    () => ({ ok: false as const, raw: undefined }),
  );
  const parsedRemote = remote.then((r) => (r.ok ? parseAppearance(r.raw, deps.validThemes) : null));

  let cached: Appearance | null = null;
  try {
    cached = await deps.readCache();
  } catch {
    cached = null;
  }

  if (cached) {
    return { initial: cached, later: parsedRemote };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof NEVER>((resolve) => {
    timer = setTimeout(() => resolve(NEVER), deps.firstLaunchWaitMs);
  });
  const first = await Promise.race([remote, timeout]);
  if (timer) clearTimeout(timer);

  if (first === NEVER) {
    return { initial: null, later: parsedRemote };
  }
  const appearance = first.ok ? parseAppearance(first.raw, deps.validThemes) : null;
  return {
    initial: appearance,
    later: Promise.resolve(null),
    remoteRaw: first.ok ? first.raw : undefined,
  };
}
