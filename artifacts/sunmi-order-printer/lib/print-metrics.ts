// Measurement only (no behaviour): how long each stage between "accept" and the
// printer takes, so slow prints can be diagnosed from real numbers on the device.

export interface PrintTiming {
  orderId: string;
  acceptedAt: number | null;
  waitedForPrintMs: number | null;   // accept → print() started (poll/lock/queue)
  lookupMs: number | null;           // driver-name lookup before printing
  sendMs: number | null;             // printOrder(): printer connect + all native calls
  totalMs: number | null;            // accept → finished
  ok: boolean;
  at: number;
}

export function createPrintMetrics(now: () => number = Date.now) {
  const accepted = new Map<string, number>();
  const rows: PrintTiming[] = [];
  return {
    markAccepted(orderId: string) {
      accepted.set(orderId, now());
      if (accepted.size > 100) accepted.delete(accepted.keys().next().value as string);
    },
    begin(orderId: string) {
      const started = now();
      const acceptedAt = accepted.get(orderId) ?? null;
      let lookupStart = 0; let lookupMs: number | null = null; let sendStart = 0;
      return {
        lookupStarted() { lookupStart = now(); },
        lookupDone() { lookupMs = now() - lookupStart; },
        sendStarted() { sendStart = now(); },
        finish(ok: boolean) {
          const end = now();
          accepted.delete(orderId);
          rows.unshift({
            orderId, acceptedAt, ok, at: end, lookupMs,
            waitedForPrintMs: acceptedAt === null ? null : started - acceptedAt,
            sendMs: sendStart ? end - sendStart : null,
            totalMs: acceptedAt === null ? null : end - acceptedAt,
          });
          rows.length = Math.min(rows.length, 20);
        },
      };
    },
    recent: (): PrintTiming[] => rows.slice(),
  };
}

export const printMetrics = createPrintMetrics();
