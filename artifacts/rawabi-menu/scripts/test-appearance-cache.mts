import assert from "node:assert/strict";
import {
  parseAppearance,
  resolveStartupAppearance,
  sameAppearance,
  type Appearance,
} from "../utils/appearanceCache.ts";

const THEMES = ["dark-brown", "light", "light-warm"] as const;
const brand: Appearance = { bgTheme: "light", accentColor: "#EF4444", logoBg: "#FFFFFF" };
const changed: Appearance = { bgTheme: "dark-brown", accentColor: "#E8920C", logoBg: "#FFFFFF" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tick = () => sleep(5);

// ── validation ──
assert.deepEqual(parseAppearance({ ...brand, extra: 1 }, THEMES), brand);
assert.equal(parseAppearance(null, THEMES), null);
assert.equal(parseAppearance("light", THEMES), null);
assert.equal(parseAppearance({ ...brand, bgTheme: "neon" }, THEMES), null, "unknown theme rejected");
assert.equal(parseAppearance({ ...brand, accentColor: "red" }, THEMES), null, "non-hex colour rejected");
assert.equal(parseAppearance({ ...brand, logoBg: undefined }, THEMES), null);
assert.equal(parseAppearance({ bgTheme: "light" }, THEMES), null, "partial response rejected");
assert.ok(sameAppearance(brand, { ...brand }));
assert.ok(!sameAppearance(brand, changed));
assert.ok(sameAppearance(null, null));
assert.ok(!sameAppearance(brand, null));

const base = { validThemes: THEMES, firstLaunchWaitMs: 40 };

// ── 1. Offline, appearance stored: brand colours from the first frame, nothing replaces them ──
{
  const r = await resolveStartupAppearance({
    ...base,
    readCache: async () => brand,
    fetchRemote: async () => { throw new Error("Network request failed"); },
  });
  assert.deepEqual(r.initial, brand, "offline start uses the stored brand colours, not defaults");
  assert.equal(await r.later, null, "failed request never overrides the stored look");
}

// ── 2. Online, same as stored: no change at all (no flash) ──
{
  const r = await resolveStartupAppearance({
    ...base,
    readCache: async () => brand,
    fetchRemote: async () => ({ ...brand, minOrderAmount: 0 }),
  });
  assert.deepEqual(r.initial, brand);
  assert.ok(sameAppearance(await r.later, r.initial), "server answer equals what is on screen");
}

// ── 3. Online, admin changed the theme: stored look first, then the new one once ──
{
  const r = await resolveStartupAppearance({
    ...base,
    readCache: async () => brand,
    fetchRemote: async () => { await tick(); return changed; },
  });
  assert.deepEqual(r.initial, brand);
  assert.deepEqual(await r.later, changed);
}

// ── 4. Storage unreadable: behaves like first launch ──
{
  const r = await resolveStartupAppearance({
    ...base,
    readCache: async () => { throw new Error("storage"); },
    fetchRemote: async () => brand,
  });
  assert.deepEqual(r.initial, brand);
}

// ── 5. First launch, server answers in time: first frame already correct ──
{
  const r = await resolveStartupAppearance({
    ...base,
    readCache: async () => null,
    fetchRemote: async () => { await tick(); return brand; },
  });
  assert.deepEqual(r.initial, brand);
  assert.equal(await r.later, null, "nothing left to apply later");
  assert.ok(r.remoteRaw, "raw response handed back for the other settings");
}

// ── 6. First launch, offline: defaults (initial null), no crash, nothing later ──
{
  const r = await resolveStartupAppearance({
    ...base,
    readCache: async () => null,
    fetchRemote: async () => { throw new Error("offline"); },
  });
  assert.equal(r.initial, null);
  assert.equal(await r.later, null);
}

// ── 7. First launch, slow server: start with defaults after the wait, then correct once ──
{
  const started = Date.now();
  const r = await resolveStartupAppearance({
    ...base,
    readCache: async () => null,
    fetchRemote: async () => { await sleep(150); return brand; },
  });
  assert.equal(r.initial, null);
  assert.ok(Date.now() - started < 140, "startup is not held hostage by a slow server");
  assert.deepEqual(await r.later, brand);
}

// ── 8. Garbage from the server never replaces a good stored look ──
{
  const r = await resolveStartupAppearance({
    ...base,
    readCache: async () => brand,
    fetchRemote: async () => ({ bgTheme: "???", accentColor: 5 }),
  });
  assert.deepEqual(r.initial, brand);
  assert.equal(await r.later, null);
}

console.log("appearance cache regression tests passed");
