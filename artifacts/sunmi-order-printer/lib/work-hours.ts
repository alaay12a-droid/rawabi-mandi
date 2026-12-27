// Local work schedule of THIS terminal (separate from the server's customer-facing
// branch hours). Riyadh time (UTC+3, no daylight saving). Supports shifts that
// cross midnight (e.g. 18:00 → 02:00).

export interface WorkHours { workHoursEnabled: boolean; workHoursStart: string; workHoursEnd: string }

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY = 24 * 60;
const RIYADH_OFFSET_MIN = 3 * 60;

export const isValidTime = (value: string) => HHMM.test(value);
export const toMinutes = (value: string): number => {
  const m = HHMM.exec(value);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

export function validateWorkHours(h: WorkHours): string | null {
  if (!h.workHoursEnabled) return null;
  if (!isValidTime(h.workHoursStart) || !isValidTime(h.workHoursEnd)) return 'صيغة الوقت يجب أن تكون HH:MM بنظام 24 ساعة';
  if (h.workHoursStart === h.workHoursEnd) return 'وقت بداية الدوام ونهايته لا يمكن أن يكونا متطابقين';
  return null;
}

/** Minutes since midnight in Riyadh for a UTC timestamp. */
export const riyadhMinutes = (nowMs: number): number =>
  ((Math.floor(nowMs / 60000) + RIYADH_OFFSET_MIN) % DAY + DAY) % DAY;

/**
 * True when the terminal is on duty. A disabled (or invalid) schedule means
 * "always on duty": app behaviour is unchanged. start < end is a same-day shift;
 * start > end crosses midnight. The start minute is included, the end minute is not.
 */
export function isOnDuty(nowMs: number, h: WorkHours): boolean {
  if (!h.workHoursEnabled || validateWorkHours(h)) return true;
  const now = riyadhMinutes(nowMs);
  const start = toMinutes(h.workHoursStart);
  const end = toMinutes(h.workHoursEnd);
  return start < end ? now >= start && now < end : now >= start || now < end;
}
