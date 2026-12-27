// Decides WHEN the new-order sound plays. Pure logic: no React Native, audio or
// storage imports, so it can be tested in isolation. It never fetches orders and
// never touches printing; it only receives the ids that still await acceptance.

export interface AlertConfig {
  enabled: boolean;
  /** 0 = once per new order; otherwise repeat every N seconds while any order waits. */
  repeatSec: number;
}

export interface AlertDeps {
  loadAlerted: () => Promise<string[]>;
  saveAlerted: (ids: string[]) => Promise<void>;
  play: () => void | Promise<unknown>;
  stop: () => void | Promise<unknown>;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
}

const MAX_REMEMBERED = 500;

export function createOrderAlertEngine(deps: AlertDeps) {
  let alerted: string[] | null = null;       // ids already announced (persisted)
  let alertedSet = new Set<string>();
  const active = new Set<string>();           // announced this session and still waiting
  let timer: unknown = null;
  let timerMs = 0;
  let tail: Promise<void> = Promise.resolve();

  const clearTimer = () => {
    if (timer !== null) deps.clearInterval(timer);
    timer = null;
    timerMs = 0;
  };

  async function run(pendingIds: string[], config: AlertConfig) {
    if (!alerted) {
      alerted = await deps.loadAlerted().catch(() => []);
      alertedSet = new Set(alerted);
    }
    const pending = new Set(pendingIds.map(String));

    // Accepted / rejected / cancelled orders leave the active set at once.
    for (const id of [...active]) if (!pending.has(id)) active.delete(id);

    // New = pending and never announced on this device. Orders announced before
    // an app restart are "old": silent, and not part of the reminder loop.
    const fresh = [...pending].filter(id => !alertedSet.has(id));
    if (fresh.length) {
      for (const id of fresh) { alertedSet.add(id); alerted!.push(id); active.add(id); }
      alerted = alerted!.slice(-MAX_REMEMBERED);
      await deps.saveAlerted(alerted).catch(() => {});
      if (config.enabled) void deps.play();
    }

    if (active.size === 0) {
      clearTimer();
      await deps.stop();
      return;
    }
    if (!config.enabled) {
      clearTimer();
      await deps.stop();
      return;
    }
    const ms = config.repeatSec > 0 ? config.repeatSec * 1000 : 0;
    if (ms === 0) { clearTimer(); return; }   // "once": the new-order play above is all
    if (timer === null || timerMs !== ms) {
      clearTimer();
      timerMs = ms;
      timer = deps.setInterval(() => { if (active.size > 0) void deps.play(); }, ms);
    }
  }

  return {
    /** Serialised so overlapping polls can never double-trigger. */
    sync(pendingIds: string[], config: AlertConfig): Promise<void> {
      tail = tail.catch(() => {}).then(() => run(pendingIds, config));
      return tail;
    },
    /** Stops sound and timers (logout/unmount). Announced ids are kept. */
    async halt() {
      clearTimer();
      active.clear();
      await deps.stop();
    },
    activeCount: () => active.size,
  };
}
