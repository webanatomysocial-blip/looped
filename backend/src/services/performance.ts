// Performance statistics for Team Capacity: every metric per person for an IST date range, summed into pods and the
// whole company from the same rows (rates are recomputed from the sums, never averaged). Read-only.
import { Knex } from 'knex';
import { toMs } from '../db';
import { workMinutesBetween, WORK_END } from '../utils/workHours';
import { latestStart } from './stagePlan';
import { employeeTasks } from './productivityReports';
import { HR_PLACEHOLDER_ROLE } from '../hr/schema';
import { workingDayChecker } from '../hr/masters';

const DAY = 86_400_000;
const dayStart = (ymd: string) => Date.parse(`${ymd}T00:00:00+05:30`);
const istYmd = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10);

// Counts only: every rate is derived from these, so pods and the company add up exactly
export interface Counts {
  hours: number; office_hours: number; days_present: number; days_late: number; days_absent: number; days_half: number; leave_days: number;
  stages_done: number; tickets_completed: number; sent_back: number;
  planned_done: number; on_time: number; late_min: number; started_late: number; start_known: number;
  est_hours: number; actual_hours: number;
  reviews: number; reviews_sent_back: number; escalations: number; open_now: number; overdue_now: number;
  tickets_opened: number; extra_hours: number; in_min: number; in_days: number; out_min: number; out_days: number;
}
// Per IST day: hours tracked, office hours, tickets closed and opened (for the charts)
export type Daily = Record<string, { h: number; office: number; closed: number; opened: number }>;
export interface PersonStats extends Counts { id: number; name: string; role: string; pod: string | null; by_stage: Record<string, { done: number; on_time: number; est: number; actual: number }>; daily: Daily }

const zero = (): Counts => ({ hours: 0, office_hours: 0, days_present: 0, days_late: 0, days_absent: 0, days_half: 0, leave_days: 0, stages_done: 0, tickets_completed: 0, sent_back: 0,
  planned_done: 0, on_time: 0, late_min: 0, started_late: 0, start_known: 0, est_hours: 0, actual_hours: 0, reviews: 0, reviews_sent_back: 0, escalations: 0, open_now: 0, overdue_now: 0,
  tickets_opened: 0, extra_hours: 0, in_min: 0, in_days: 0, out_min: 0, out_days: 0 });
const clockMin = (v: any) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(v ?? '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
export function sumCounts(rows: Counts[]): Counts {
  const out = zero();
  for (const r of rows) for (const k of Object.keys(out) as (keyof Counts)[]) out[k] += Number(r[k]) || 0;
  return out;
}

export async function performancePeople(db: Knex): Promise<{ id: number; name: string; role: string; pod: string | null }[]> {
  return (await db('users').whereIn('role', ['employee', 'manager']).whereNot('role', HR_PLACEHOLDER_ROLE).whereNull('deactivated_at').orderBy('name').select('id', 'name', 'role', 'pod'))
    .map((u: any) => ({ id: Number(u.id), name: String(u.name), role: String(u.role), pod: u.pod ? String(u.pod).trim().toLowerCase() : null }));
}

type Person = { id: number; name: string; role: string; pod: string | null };
export type DayStatus = 'present' | 'late' | 'half_day' | 'absent' | 'leave';

// One status per person per working day (weekends, holidays and days before joining are not working days):
// approved leave wins, then the clock-in row, and a working day with neither is absent. Today counts only once the
// workday is over, unless they already clocked in.
export async function attendanceDays(db: Knex, people: { id: number }[], from: string, to: string, nowMs = Date.now()) {
  const ids = people.map((p) => p.id);
  const today = istYmd(nowMs);
  const last = to < today ? to : today;
  const out: { user_id: number; date: string; status: DayStatus; hours: number; clock_in?: string | null; clock_out?: string | null }[] = [];
  if (!ids.length || last < from) return out;
  const dayOver = new Date(nowMs + 5.5 * 3600_000).toISOString().slice(11, 16) >= WORK_END;
  const isWorking = await workingDayChecker(db, from, last);
  const rows = new Map((await db('hr_attendance_daily').whereIn('user_id', ids).whereBetween('date', [from, last]).select('user_id', 'date', 'status', 'total_working_hours', 'first_clock_in', 'last_clock_out'))
    .map((d: any) => [`${d.user_id}|${String(ymdOf(d.date))}`, d]));
  const leaves = await db('hr_leave_requests').whereIn('user_id', ids).where('status', 'approved').where('start_date', '<=', last).where('end_date', '>=', from).select('user_id', 'start_date', 'end_date');
  const onLeave = (uid: number, d: string) => leaves.some((l: any) => Number(l.user_id) === uid && ymdOf(l.start_date) <= d && ymdOf(l.end_date) >= d);
  const joined = new Map((await db('hr_employee_profiles').whereIn('user_id', ids).whereNotNull('joining_date').select('user_id', 'joining_date').catch(() => []))
    .map((r: any) => [Number(r.user_id), ymdOf(r.joining_date)]));
  for (let d = from; d <= last; d = istYmd(dayStart(d) + DAY)) {
    if (!isWorking(d)) continue;
    for (const uid of ids) {
      if ((joined.get(uid) ?? '') > d) continue;
      const row = rows.get(`${uid}|${d}`);
      if (onLeave(uid, d)) out.push({ user_id: uid, date: d, status: 'leave', hours: 0 });
      else if (row) out.push({ user_id: uid, date: d, status: row.status as DayStatus, hours: Number(row.total_working_hours) || 0, clock_in: row.first_clock_in ?? null, clock_out: row.last_clock_out ?? null });
      else if (d < today || dayOver) out.push({ user_id: uid, date: d, status: 'absent', hours: 0 });
    }
  }
  return out;
}
const ymdOf = (v: any) => (v instanceof Date ? istYmd(v.getTime()) : String(v).slice(0, 10));

// Kept from each pod's own members; every other count is the work done on the pod's projects, by anyone
const MEMBER_KEYS: (keyof Counts)[] = ['in_min', 'in_days', 'out_min', 'out_days', 'office_hours', 'days_present', 'days_late', 'days_absent', 'days_half', 'leave_days', 'escalations', 'open_now', 'overdue_now'];
export function podCounts(members: Counts[], podWork: Counts[]): Counts {
  const m = sumCounts(members), out = sumCounts(podWork);
  for (const k of MEMBER_KEYS) out[k] = m[k];
  return out;
}

// projectPod: count only work on that pod's projects (attendance and member-only counts are left at zero)
export async function personStats(db: Knex, people: Person[], from: string, to: string, nowMs = Date.now(), projectPod: string | null = null): Promise<PersonStats[]> {
  const onPod = (q: any, projectCol: string) => (projectPod ? q.join('projects as pp', 'pp.id', projectCol).where('pp.pod', projectPod) : q);
  const ids = people.map((p) => p.id);
  const start = dayStart(from), end = Math.min(dayStart(to) + DAY, nowMs);
  const inRange = (ms: number) => ms >= start && ms < end;
  const out = new Map<number, PersonStats>(people.map((p) => [p.id, { ...p, ...zero(), by_stage: {}, daily: {} }]));
  const day = (uid: number, d: string) => (out.get(uid)!.daily[d] ??= { h: 0, office: 0, closed: 0, opened: 0 });
  if (!ids.length) return [];
  const loose = new Date(start - DAY);   // stored times may be server-local: widen, then clip exactly in JS

  // Hours: timer sessions clipped to the range, plus manual entries
  const sessions = await onPod(db('task_sessions').join('tasks as st', 'st.id', 'task_sessions.task_id'), 'st.project_id').whereIn('task_sessions.user_id', ids).where('task_sessions.started_at', '<', new Date(end + DAY))
    .where((q: any) => q.whereNull('task_sessions.ended_at').orWhere('task_sessions.ended_at', '>=', loose)).select('task_sessions.user_id', 'task_sessions.started_at', 'task_sessions.ended_at');
  for (const s of sessions) {
    const a = Math.max(toMs(s.started_at), start), b = Math.min(s.ended_at == null ? nowMs : toMs(s.ended_at), end);
    if (b <= a) continue;
    out.get(Number(s.user_id))!.hours += (b - a) / 3600_000;
    // split across IST midnights for the daily chart
    for (let t = a; t < b;) { const d = istYmd(t); const next = Math.min(b, dayStart(d) + DAY); day(Number(s.user_id), d).h += (next - t) / 3600_000; t = next; }
  }
  for (const l of await onPod(db('time_logs'), 'time_logs.project_id').whereIn('time_logs.user_id', ids).whereNull('time_logs.task_session_id').whereBetween('time_logs.log_date', [from, to]).select('time_logs.user_id', 'time_logs.hours', 'time_logs.log_date')) {
    out.get(Number(l.user_id))!.hours += Number(l.hours) || 0;
    day(Number(l.user_id), ymdOf(l.log_date)).h += Number(l.hours) || 0;
  }

  // Attendance and leave: the same day-by-day statuses the Attendance page shows
  if (!projectPod) for (const d of await attendanceDays(db, people, from, to, nowMs)) {
    const p = out.get(d.user_id)!;
    if (d.status === 'leave') { p.leave_days++; continue; }
    if (d.status === 'absent') p.days_absent++; else { p.days_present++; if (d.status === 'late') p.days_late++; if (d.status === 'half_day') p.days_half++; }
    p.office_hours += d.hours; day(d.user_id, d.date).office += d.hours;
    const i = clockMin(d.clock_in), o = clockMin(d.clock_out);
    if (i != null) { p.in_min += i; p.in_days++; }
    if (o != null && o > (i ?? 0)) { p.out_min += o; p.out_days++; }
  }

  // Ticket log: stages handed in, reviews decided, send-backs (charged to whoever holds the stage it went back to)
  const log = (await onPod(db('xlr8_ticket_log').join('tasks as lt', 'lt.id', 'xlr8_ticket_log.task_id'), 'lt.project_id').whereIn('xlr8_ticket_log.action', ['work_done', 'manager_approved', 'admin_approved', 'manager_declined', 'admin_declined'])
    .where('xlr8_ticket_log.created_at', '>=', loose).select('xlr8_ticket_log.task_id', 'xlr8_ticket_log.actor_id', 'xlr8_ticket_log.action', 'xlr8_ticket_log.to_stage_idx', 'xlr8_ticket_log.created_at')).filter((r: any) => inRange(toMs(r.created_at)));
  const backs = log.filter((r: any) => r.action.endsWith('_declined'));
  const holders = backs.length ? await db('task_assignees').whereIn('task_id', [...new Set<number>(backs.map((b: any) => Number(b.task_id)))]).where('assignee_role', 'employee')
    .where((q) => q.whereNull('skipped').orWhere('skipped', 0)).select('task_id', 'user_id', 'stage_idx') : [];
  for (const r of log) {
    const actor = out.get(Number(r.actor_id));
    if (r.action === 'work_done') { if (actor) actor.stages_done++; continue; }
    if (actor) { actor.reviews++; if (r.action.endsWith('_declined')) actor.reviews_sent_back++; }
    if (r.action.endsWith('_declined') && r.to_stage_idx != null)
      for (const h of holders.filter((h: any) => h.task_id === r.task_id && Number(h.stage_idx) === Number(r.to_stage_idx))) { const p = out.get(Number(h.user_id)); if (p) p.sent_back++; }
  }

  // Tickets completed in the range that the person worked on
  const done = await onPod(db('task_assignees as ta').join('tasks as t', 't.id', 'ta.task_id'), 't.project_id').whereIn('ta.user_id', ids).where('ta.assignee_role', 'employee')
    .where('t.status', 'completed').where('t.completed_at', '>=', loose).select('ta.user_id', 't.id', 't.completed_at');
  const seen = new Set<string>();
  for (const r of done) if (inRange(toMs(r.completed_at)) && !seen.has(`${r.user_id}:${r.id}`)) { seen.add(`${r.user_id}:${r.id}`); out.get(Number(r.user_id))!.tickets_completed++; day(Number(r.user_id), istYmd(toMs(r.completed_at))).closed++; }

  // Tickets opened in the range that they are on (drafts and cancelled left out)
  const opened = await onPod(db('task_assignees as ta').join('tasks as t', 't.id', 'ta.task_id'), 't.project_id').whereIn('ta.user_id', ids).where('ta.assignee_role', 'employee')
    .whereNotIn('t.status', ['draft', 'cancelled']).where('t.created_at', '>=', loose).select('ta.user_id', 't.id', 't.created_at');
  const seenO = new Set<string>();
  for (const r of opened) if (inRange(toMs(r.created_at)) && !seenO.has(`${r.user_id}:${r.id}`)) { seenO.add(`${r.user_id}:${r.id}`); out.get(Number(r.user_id))!.tickets_opened++; day(Number(r.user_id), istYmd(toMs(r.created_at))).opened++; }

  // Stage plans finished in the range: on time, how late, start discipline, estimate vs actual, by kind of stage
  const plans = (await onPod(db('task_stage_plan as p').join('tasks as t', 't.id', 'p.task_id'), 't.project_id').whereIn('p.user_id', ids).whereNotNull('p.done_ms')
    .where('p.done_ms', '>=', start).where('p.done_ms', '<', end).select('p.*', 't.ticket_type_id').catch(() => [])) as any[];
  if (plans.length) {
    const types = new Map((await db('xlr8_ticket_types').whereIn('id', [...new Set(plans.map((p) => p.ticket_type_id))]).select('id', 'stages'))
      .map((t: any) => [t.id, (() => { try { return typeof t.stages === 'string' ? JSON.parse(t.stages) : t.stages || []; } catch { return []; } })()]));
    const ses = await db('task_sessions').whereIn('task_id', [...new Set(plans.map((p) => p.task_id))]).whereIn('user_id', ids).select('task_id', 'user_id', 'stage_idx', 'started_at', 'ended_at');
    for (const p of plans) {
      const person = out.get(Number(p.user_id))!;
      const doneMs = Number(p.done_ms), due = Number(p.due_ms);
      const mine = ses.filter((s: any) => s.task_id === p.task_id && Number(s.user_id) === Number(p.user_id) && (s.stage_idx == null || Number(s.stage_idx) === Number(p.stage_idx)));
      const actual = mine.reduce((n: number, s: any) => n + Math.max(0, (s.ended_at == null ? nowMs : toMs(s.ended_at)) - toMs(s.started_at)), 0) / 3600_000;
      const firstStart = Math.min(...mine.map((s: any) => toMs(s.started_at)).filter((m: number) => m >= Number(p.planned_ms) - DAY));
      const st = types.get(p.ticket_type_id)?.[Number(p.stage_idx)];
      const kind = st?.type === 'admin' ? 'Admin review' : st?.reviewer ? 'Manager review' : String(st?.category_name || 'Other');
      const k = (person.by_stage[kind] ??= { done: 0, on_time: 0, est: 0, actual: 0 });
      person.planned_done++; k.done++;
      if (doneMs <= due) { person.on_time++; k.on_time++; } else person.late_min += workMinutesBetween(due, doneMs);
      if (Number.isFinite(firstStart)) { person.start_known++; if (firstStart > latestStart(p)) person.started_late++; }
      if (Number(p.hours) > 0 && actual > 0) { person.est_hours += Number(p.hours); person.actual_hours += actual; k.est += Number(p.hours); k.actual += actual; person.extra_hours += Math.max(0, actual - Number(p.hours)); }
    }
  }

  if (projectPod) return finish(out);
  // Escalations confirmed or waiting (rejected ones were wrong)
  for (const e of await db('employee_escalations').whereIn('user_id', ids).whereNot('status', 'rejected').where('created_at', '>=', loose).select('user_id', 'created_at').catch(() => []))
    if (inRange(toMs(e.created_at))) out.get(Number(e.user_id))!.escalations++;

  // Workload right now (only meaningful when the range ends today)
  if (to >= istYmd(nowMs)) {
    const { tasks } = await employeeTasks(db, nowMs, null, ids);
    for (const [uid, list] of tasks) { const p = out.get(uid); if (!p) continue; p.open_now = list.filter((t) => t.open).length; p.overdue_now = list.filter((t) => t.overdue).length; }
  }
  return finish(out);
}
function finish(out: Map<number, PersonStats>): PersonStats[] {
  for (const p of out.values()) { p.hours = Math.round(p.hours * 100) / 100; p.actual_hours = Math.round(p.actual_hours * 100) / 100; p.office_hours = Math.round(p.office_hours * 100) / 100; p.extra_hours = Math.round(p.extra_hours * 100) / 100; }
  return [...out.values()];
}

// Monthly series (oldest first) of the same counts for a group of people
// For a pod pass everyone as people and the pod: its members' attendance plus all work on its projects
export async function monthlyTrend(db: Knex, people: Person[], months = 6, nowMs = Date.now(), pod: string | null = null) {
  const today = istYmd(nowMs); const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const out: { month: string; counts: Counts }[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1)); const e = new Date(Date.UTC(y, m - i, 0));
    const from = d.toISOString().slice(0, 10), to = e.toISOString().slice(0, 10) < today ? e.toISOString().slice(0, 10) : today;
    const members = pod ? people.filter((p) => p.pod === pod) : people;
    const base = await personStats(db, members, from, to, nowMs);
    out.push({ month: from.slice(0, 7), counts: pod ? podCounts(base, await personStats(db, people, from, to, nowMs, pod)) : sumCounts(base) });
  }
  return out;
}
