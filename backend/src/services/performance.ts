// Performance statistics for Team Capacity: every metric per person for an IST date range, summed into pods and the
// whole company from the same rows (rates are recomputed from the sums, never averaged). Read-only.
import { Knex } from 'knex';
import { toMs } from '../db';
import { workMinutesBetween } from '../utils/workHours';
import { latestStart } from './stagePlan';
import { employeeTasks } from './productivityReports';
import { HR_PLACEHOLDER_ROLE } from '../hr/schema';

const DAY = 86_400_000;
const dayStart = (ymd: string) => Date.parse(`${ymd}T00:00:00+05:30`);
const istYmd = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10);
const weekdaysBetween = (a: string, b: string) => {   // inclusive, Mon–Fri
  let n = 0; for (let t = dayStart(a); t <= dayStart(b); t += DAY) { const d = new Date(t + 5.5 * 3600_000).getUTCDay(); if (d > 0 && d < 6) n++; } return n;
};

// Counts only: every rate is derived from these, so pods and the company add up exactly
export interface Counts {
  hours: number; office_hours: number; days_present: number; days_late: number; days_absent: number; days_half: number; leave_days: number;
  stages_done: number; tickets_completed: number; sent_back: number;
  planned_done: number; on_time: number; late_min: number; started_late: number; start_known: number;
  est_hours: number; actual_hours: number;
  reviews: number; reviews_sent_back: number; escalations: number; open_now: number; overdue_now: number;
}
export interface PersonStats extends Counts { id: number; name: string; role: string; pod: string | null; by_stage: Record<string, { done: number; on_time: number; est: number; actual: number }> }

const zero = (): Counts => ({ hours: 0, office_hours: 0, days_present: 0, days_late: 0, days_absent: 0, days_half: 0, leave_days: 0, stages_done: 0, tickets_completed: 0, sent_back: 0,
  planned_done: 0, on_time: 0, late_min: 0, started_late: 0, start_known: 0, est_hours: 0, actual_hours: 0, reviews: 0, reviews_sent_back: 0, escalations: 0, open_now: 0, overdue_now: 0 });
export function sumCounts(rows: Counts[]): Counts {
  const out = zero();
  for (const r of rows) for (const k of Object.keys(out) as (keyof Counts)[]) out[k] += Number(r[k]) || 0;
  return out;
}

export async function performancePeople(db: Knex): Promise<{ id: number; name: string; role: string; pod: string | null }[]> {
  return (await db('users').whereIn('role', ['employee', 'manager']).whereNot('role', HR_PLACEHOLDER_ROLE).whereNull('deactivated_at').orderBy('name').select('id', 'name', 'role', 'pod'))
    .map((u: any) => ({ id: Number(u.id), name: String(u.name), role: String(u.role), pod: u.pod ? String(u.pod).trim().toLowerCase() : null }));
}

export async function personStats(db: Knex, people: { id: number; name: string; role: string; pod: string | null }[], from: string, to: string, nowMs = Date.now()): Promise<PersonStats[]> {
  const ids = people.map((p) => p.id);
  const start = dayStart(from), end = Math.min(dayStart(to) + DAY, nowMs);
  const inRange = (ms: number) => ms >= start && ms < end;
  const out = new Map<number, PersonStats>(people.map((p) => [p.id, { ...p, ...zero(), by_stage: {} }]));
  if (!ids.length) return [];
  const loose = new Date(start - DAY);   // stored times may be server-local: widen, then clip exactly in JS

  // Hours: timer sessions clipped to the range, plus manual entries
  const sessions = await db('task_sessions').whereIn('user_id', ids).where('started_at', '<', new Date(end + DAY))
    .where((q) => q.whereNull('ended_at').orWhere('ended_at', '>=', loose)).select('user_id', 'started_at', 'ended_at');
  for (const s of sessions) {
    const a = toMs(s.started_at), b = s.ended_at == null ? nowMs : toMs(s.ended_at);
    const ms = Math.min(b, end) - Math.max(a, start);
    if (ms > 0) out.get(Number(s.user_id))!.hours += ms / 3600_000;
  }
  for (const l of await db('time_logs').whereIn('user_id', ids).whereNull('task_session_id').whereBetween('log_date', [from, to]).select('user_id', 'hours'))
    out.get(Number(l.user_id))!.hours += Number(l.hours) || 0;

  // Attendance and leave
  for (const d of await db('hr_attendance_daily').whereIn('user_id', ids).whereBetween('date', [from, to]).select('user_id', 'status', 'total_working_hours')) {
    const p = out.get(Number(d.user_id))!;
    if (d.status === 'absent') p.days_absent++; else { p.days_present++; if (d.status === 'late') p.days_late++; if (d.status === 'half_day') p.days_half++; }
    p.office_hours += Number(d.total_working_hours) || 0;
  }
  for (const l of await db('hr_leave_requests').whereIn('user_id', ids).where('status', 'approved').where('start_date', '<=', to).where('end_date', '>=', from).select('user_id', 'start_date', 'end_date')) {
    const a = String(l.start_date).slice(0, 10), b = String(l.end_date).slice(0, 10);
    out.get(Number(l.user_id))!.leave_days += weekdaysBetween(a > from ? a : from, b < to ? b : to);
  }

  // Ticket log: stages handed in, reviews decided, send-backs (charged to whoever holds the stage it went back to)
  const log = (await db('xlr8_ticket_log').whereIn('action', ['work_done', 'manager_approved', 'admin_approved', 'manager_declined', 'admin_declined'])
    .where('created_at', '>=', loose).select('task_id', 'actor_id', 'action', 'to_stage_idx', 'created_at')).filter((r: any) => inRange(toMs(r.created_at)));
  const backs = log.filter((r: any) => r.action.endsWith('_declined'));
  const holders = backs.length ? await db('task_assignees').whereIn('task_id', [...new Set(backs.map((b: any) => b.task_id))]).where('assignee_role', 'employee')
    .where((q) => q.whereNull('skipped').orWhere('skipped', 0)).select('task_id', 'user_id', 'stage_idx') : [];
  for (const r of log) {
    const actor = out.get(Number(r.actor_id));
    if (r.action === 'work_done') { if (actor) actor.stages_done++; continue; }
    if (actor) { actor.reviews++; if (r.action.endsWith('_declined')) actor.reviews_sent_back++; }
    if (r.action.endsWith('_declined') && r.to_stage_idx != null)
      for (const h of holders.filter((h: any) => h.task_id === r.task_id && Number(h.stage_idx) === Number(r.to_stage_idx))) { const p = out.get(Number(h.user_id)); if (p) p.sent_back++; }
  }

  // Tickets completed in the range that the person worked on
  const done = await db('task_assignees as ta').join('tasks as t', 't.id', 'ta.task_id').whereIn('ta.user_id', ids).where('ta.assignee_role', 'employee')
    .where('t.status', 'completed').where('t.completed_at', '>=', loose).select('ta.user_id', 't.id', 't.completed_at');
  const seen = new Set<string>();
  for (const r of done) if (inRange(toMs(r.completed_at)) && !seen.has(`${r.user_id}:${r.id}`)) { seen.add(`${r.user_id}:${r.id}`); out.get(Number(r.user_id))!.tickets_completed++; }

  // Stage plans finished in the range: on time, how late, start discipline, estimate vs actual, by kind of stage
  const plans = (await db('task_stage_plan as p').join('tasks as t', 't.id', 'p.task_id').whereIn('p.user_id', ids).whereNotNull('p.done_ms')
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
      if (Number(p.hours) > 0 && actual > 0) { person.est_hours += Number(p.hours); person.actual_hours += actual; k.est += Number(p.hours); k.actual += actual; }
    }
  }

  // Escalations confirmed or waiting (rejected ones were wrong)
  for (const e of await db('employee_escalations').whereIn('user_id', ids).whereNot('status', 'rejected').where('created_at', '>=', loose).select('user_id', 'created_at').catch(() => []))
    if (inRange(toMs(e.created_at))) out.get(Number(e.user_id))!.escalations++;

  // Workload right now (only meaningful when the range ends today)
  if (to >= istYmd(nowMs)) {
    const { tasks } = await employeeTasks(db, nowMs, null, ids);
    for (const [uid, list] of tasks) { const p = out.get(uid); if (!p) continue; p.open_now = list.filter((t) => t.open).length; p.overdue_now = list.filter((t) => t.overdue).length; }
  }
  for (const p of out.values()) { p.hours = Math.round(p.hours * 100) / 100; p.actual_hours = Math.round(p.actual_hours * 100) / 100; p.office_hours = Math.round(p.office_hours * 100) / 100; }
  return [...out.values()];
}

// Monthly series (oldest first) of the same counts for a group of people
export async function monthlyTrend(db: Knex, people: { id: number; name: string; role: string; pod: string | null }[], months = 6, nowMs = Date.now()) {
  const today = istYmd(nowMs); const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const out: { month: string; counts: Counts }[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1)); const e = new Date(Date.UTC(y, m - i, 0));
    const from = d.toISOString().slice(0, 10), to = e.toISOString().slice(0, 10) < today ? e.toISOString().slice(0, 10) : today;
    out.push({ month: from.slice(0, 7), counts: sumCounts(await personStats(db, people, from, to, nowMs)) });
  }
  return out;
}
