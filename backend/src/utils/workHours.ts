// Working hours (India time, no daylight saving): deadlines must fall inside them, and delay is counted only inside them.
export const WORK_START = '09:00';
export const WORK_END = '19:00';
const START_MIN = 9 * 60, END_MIN = 19 * 60, IST_MS = 330 * 60_000, DAY_MS = 86_400_000;

// Mon–Fri, minus company holidays, plus weekend days HR marked as working (sets loaded by loadHolidays)
let holidays = new Set<string>(), workingOverrides = new Set<string>();
export function setHolidays(h: string[], w: string[] = []) { holidays = new Set(h); workingOverrides = new Set(w); }
const weekday = (ms: number) => {
  const ymd = new Date(ms + IST_MS).toISOString().slice(0, 10), d = new Date(ms + IST_MS).getUTCDay();
  return workingOverrides.has(ymd) || (d >= 1 && d <= 5 && !holidays.has(ymd));
};
/** Reads hr_holidays / hr_working_day_overrides into memory; run at start-up and every few minutes. */
export async function loadHolidays(db: any): Promise<void> {
  const { ymd } = await import('../hr/masters');
  const rows = async (t: string) => (await db.schema.hasTable(t)) ? (await db(t).pluck('date')).map(ymd) : [];
  setHolidays(await rows('hr_holidays'), await rows('hr_working_day_overrides'));
}
export const workingDate = (ymd: string) => weekday(Date.parse(`${ymd}T12:00:00Z`) - IST_MS);
const istMinute = (ms: number) => Math.floor((((ms + IST_MS) % DAY_MS) + DAY_MS) % DAY_MS / 60_000);
// 10 min grace after 7 pm so a 7:00 pm deadline still gets its "crossed" notice that evening
export const inWorkHours = (ms: number) => { const m = istMinute(ms); return weekday(ms) && m >= START_MIN && m < END_MIN + 10; };

// "HH:MM" inside 09:00–19:00 (both ends allowed)
export const timeInWorkHours = (hm: string) => hm >= WORK_START && hm <= WORK_END;

// Minutes between two instants that fall inside 09:00–19:00 India time, Monday to Friday. A 6:30 pm deadline is 30 min late at 7 pm,
// still 30 min late at 9 am next day, and 4 hours late at 12:30 pm.
export function workMinutesBetween(fromMs: number, toMs: number, endMin = END_MIN): number {
  if (!(toMs > fromMs)) return 0;
  let total = 0;
  // Walk India-time days; each contributes its overlap with the 9–7 window
  let dayStart = Math.floor((fromMs + IST_MS) / DAY_MS) * DAY_MS - IST_MS;
  for (; dayStart < toMs; dayStart += DAY_MS) {
    const a = Math.max(fromMs, dayStart + START_MIN * 60_000);
    const b = Math.min(toMs, dayStart + endMin * 60_000);
    if (b > a && weekday(dayStart)) total += b - a;
  }
  return Math.floor(total / 60_000);
}

// Hand-overs after 6 pm (or before 9 am, or at the weekend) wait for the next working morning: the next person is not
// on duty then. Returns when to hand over (9 am India time, next working day), or null to hand over now.
export const HANDOVER_CUTOFF_MIN = 18 * 60;
export function handoverAt(ms: number): number | null {
  const m = istMinute(ms);
  if (weekday(ms) && m >= START_MIN && m < HANDOVER_CUTOFF_MIN) return null;
  let day = Math.floor((ms + IST_MS) / DAY_MS) * DAY_MS - IST_MS;   // India-time midnight of this day
  if (!(weekday(ms) && m < START_MIN)) day += DAY_MS;               // before 9 am on a weekday: this morning
  while (!weekday(day + 12 * 3_600_000)) day += DAY_MS;
  return day + START_MIN * 60_000;
}

// India-time calendar date ("YYYY-MM-DD") of an instant
export const istYmd = (ms: number) => new Date(ms + IST_MS).toISOString().slice(0, 10);

// The 9–7 working spans from an instant onwards, one per working day (at most `days` calendar days ahead)
export function* workSpans(fromMs: number, days = 400, endMin = END_MIN): Generator<[number, number]> {
  let day = Math.floor((fromMs + IST_MS) / DAY_MS) * DAY_MS - IST_MS;
  for (let i = 0; i < days; i++, day += DAY_MS) {
    if (!weekday(day + 12 * 3_600_000)) continue;
    const s = Math.max(fromMs, day + START_MIN * 60_000), e = day + endMin * 60_000;
    if (e > s) yield [s, e];
  }
}

// The instant `minutes` working minutes after `fromMs` (inverse of workMinutesBetween)
export function addWorkMinutes(fromMs: number, minutes: number, endMin = END_MIN): number {
  if (!(minutes > 0)) return fromMs;
  let left = minutes * 60_000;
  for (const [s, e] of workSpans(fromMs, 400, endMin)) {
    if (e - s >= left) return s + left;
    left -= e - s;
  }
  return fromMs;
}

// India-time midnight of the day an instant falls on
export const istDayStart = (ms: number) => Math.floor((ms + IST_MS) / DAY_MS) * DAY_MS - IST_MS;
