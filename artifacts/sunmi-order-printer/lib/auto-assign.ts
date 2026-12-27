// Optional "assign driver automatically" step that runs AFTER an order is
// accepted from this terminal. It reuses the server's existing
// POST /api/orders/:id/auto-assign-driver and never runs from the 5-second poll.
// Pure logic (injected dependencies) so it can be tested without a device.

export interface AutoAssignOrder { id: string; orderType: string; dailyNumber?: number }

export type AutoAssignNotice =
  | { kind: 'assigned'; order: AutoAssignOrder; driverName?: string }
  | { kind: 'no_driver'; order: AutoAssignOrder; detail?: string }
  | { kind: 'print_failed'; order: AutoAssignOrder }
  | { kind: 'print_timeout'; order: AutoAssignOrder }
  | { kind: 'error'; order: AutoAssignOrder; detail?: string };

export interface AutoAssignDeps {
  settings: () => { autoAssignDrivers: boolean; autoPrint: boolean };
  isPrinted: (id: string) => Promise<boolean>;
  printFailed: (id: string) => boolean;
  printPaused: () => boolean;
  getAssignment: (id: string) => Promise<unknown | null>;
  autoAssign: (id: string) => Promise<{ ok: boolean; driverName?: string; error?: string; alreadyAssigned?: boolean }>;
  loadAttempted: () => Promise<string[]>;
  saveAttempted: (ids: string[]) => Promise<void>;
  notify: (notice: AutoAssignNotice) => void;
  now: () => number;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
  checkEveryMs?: number;
  printWaitMs?: number;
}

const MAX_REMEMBERED = 500;

export function createAutoAssigner(deps: AutoAssignDeps) {
  const checkEvery = deps.checkEveryMs ?? 2000;
  const printWait = deps.printWaitMs ?? 180000;
  const queue = new Map<string, { order: AutoAssignOrder; since: number }>();
  let attempted: string[] | null = null;
  let timer: unknown = null;
  let running = false;

  const stopTimer = () => { if (timer !== null) deps.clearInterval(timer); timer = null; };

  async function finish(order: AutoAssignOrder) {
    try {
      // Never change a driver that is already assigned (manual or earlier).
      const existing = await deps.getAssignment(order.id).catch(() => null);
      if (existing) return;
      const result = await deps.autoAssign(order.id);
      if (result.alreadyAssigned) return;
      if (result.ok) deps.notify({ kind: 'assigned', order, driverName: result.driverName });
      else deps.notify({ kind: 'no_driver', order, detail: result.error });
    } catch (error) {
      deps.notify({ kind: 'error', order, detail: error instanceof Error ? error.message : undefined });
    }
  }

  async function check() {
    if (running) return;
    running = true;
    try {
      for (const [id, entry] of [...queue]) {
        const { order, since } = entry;
        if (!deps.settings().autoAssignDrivers) { queue.delete(id); continue; }  // switched off meanwhile
        if (deps.settings().autoPrint) {
          const printed = await deps.isPrinted(id).catch(() => false);
          if (!printed) {
            if (deps.printFailed(id) || deps.printPaused()) {
              queue.delete(id); deps.notify({ kind: 'print_failed', order }); continue;
            }
            if (deps.now() - since > printWait) {
              queue.delete(id); deps.notify({ kind: 'print_timeout', order }); continue;
            }
            continue; // still waiting for the print to finish
          }
        }
        queue.delete(id);
        await finish(order);
      }
    } finally {
      running = false;
      if (queue.size === 0) stopTimer();
    }
  }

  return {
    /** Call once when the cashier accepts an order from this terminal. */
    async enqueue(order: AutoAssignOrder): Promise<boolean> {
      if (!deps.settings().autoAssignDrivers) return false;
      if (order.orderType !== 'delivery') return false;       // pickup: never
      if (!attempted) attempted = await deps.loadAttempted().catch(() => []);
      const id = String(order.id);
      if (attempted.includes(id) || queue.has(id)) return false; // one attempt per order
      attempted = [...attempted, id].slice(-MAX_REMEMBERED);
      await deps.saveAttempted(attempted).catch(() => {});
      queue.set(id, { order: { ...order, id }, since: deps.now() });
      if (timer === null) timer = deps.setInterval(() => { void check(); }, checkEvery);
      void check();
      return true;
    },
    check,
    halt() { queue.clear(); stopTimer(); },
    pending: () => queue.size,
  };
}
