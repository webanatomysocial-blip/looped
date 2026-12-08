// Working hours (India time, no daylight saving): deadlines must fall inside them, and delay is counted only inside them.
export const WORK_START = '09:00';
export const WORK_END = '19:00';
const START_MIN = 9 * 60, END_MIN = 19 * 60, IST_MS = 330 * 60_000, DAY_MS = 86_400_000;

// Mon–Fri only (getUTCDay of the India-time clock: 0 Sun, 6 Sat)
const weekday = (ms: number) => { const d = new Date(ms + IST_MS).getUTCDay(); return d >= 1 && d <= 5; };
export const workingDate = (ymd: string) => weekday(Date.parse(`${ymd}T12:00:00Z`) - IST_MS);
const istMinute = (ms: number) => Math.floor((((ms + IST_MS) % DAY_MS) + DAY_MS) % DAY_MS / 60_000);
// 10 min grace after 7 pm so a 7:00 pm deadline still gets its "crossed" notice that evening
export const inWorkHours = (ms: number) => { const m = istMinute(ms); return weekday(ms) && m >= START_MIN && m < END_MIN + 10; };

// "HH:MM" inside 09:00–19:00 (both ends allowed)
export const timeInWorkHours = (hm: string) => hm >= WORK_START && hm <= WORK_END;

// Minutes between two instants that fall inside 09:00–19:00 India time, Monday to Friday. A 6:30 pm deadline is 30 min late at 7 pm,
// still 30 min late at 9 am next day, and 4 hours late at 12:30 pm.
export function workMinutesBetween(fromMs: number, toMs: number): number {
  if (!(toMs > fromMs)) return 0;
  let total = 0;
  // Walk India-time days; each contributes its overlap with the 9–7 window
  let dayStart = Math.floor((fromMs + IST_MS) / DAY_MS) * DAY_MS - IST_MS;
  for (; dayStart < toMs; dayStart += DAY_MS) {
    const a = Math.max(fromMs, dayStart + START_MIN * 60_000);
    const b = Math.min(toMs, dayStart + END_MIN * 60_000);
    if (b > a && weekday(dayStart)) total += b - a;
  }
  return Math.floor(total / 60_000);
}
