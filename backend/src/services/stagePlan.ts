// Stage plan: for each stage of a ticket, when its person should do the work and the time it must be done by, so the
// next stages and the ticket deadline still hold.
//
// How it is worked out (India time, 9 am–7 pm, Mon–Fri):
// 1. Forward pass. A stage is ready when the previous one hands over (after 6 pm: 9 am next working day, as the real
//    hand-over does). Its estimated hours are then taken from its person's FREE working time. Busy time is:
//    the windows already planned for their other open tickets (earlier promises are never disturbed), their older work
//    that has no plan (current ticket stages and plain tasks, laid out by deadline from now), and approved leave days.
//    Urgent tickets do not wait behind other work.
// 2. Slack. The working time left between the last stage's planned finish and the deadline is shared between the stages
//    in proportion to their hours: each stage's "finish by" is its planned finish plus its share so far, and the last
//    stage's is the deadline. When it does not fit, "finish by" is the planned finish and the plan says how short it is.
import { Knex } from 'knex';
import { handoverAt, workMinutesBetween as wmb, addWorkMinutes as awm, workSpans as spans, istYmd, istDayStart } from '../utils/workHours';
import { deadlineInstant } from './assignmentNotices';
import { toMs } from '../db';

type Db = Knex | any;
type Span = [number, number];
export interface StageInput { stage_idx: number; user_id: number | null; hours: number; name: string; due_ms?: number | null }
export interface PlannedStage extends StageInput { user_name?: string | null; start_ms: number; end_ms: number; due_ms: number; queued_min: number }
export interface Plan { stages: PlannedStage[]; finish_ms: number | null; deadline_ms: number | null; fits: boolean; short_min: number }

const HORIZON_DAYS = 120;
// Plans use the 9 am–6 pm working day. Lunch is taken some time between 1 and 3 pm, so that window counts at half
// speed (one hour of work in those two). Deadlines and overdue counting keep their own 9 am–7 pm rule.
const PLAN_END_MIN = 18 * 60;
const LUNCH = [13 * 60, 15 * 60];
const workSpans = (from: number, days: number) => spans(from, days, PLAN_END_MIN);
const workMinutesBetween = (a: number, b: number) => wmb(a, b, PLAN_END_MIN);
const addWorkMinutes = (a: number, m: number) => awm(a, m, PLAN_END_MIN);
// A free span split at the lunch window: [start, end, work per clock minute]
function pieces(s: number, e: number): [number, number, number][] {
  const day = istDayStart(s), ls = day + LUNCH[0] * 60_000, le = day + LUNCH[1] * 60_000;
  const a = Math.max(s, Math.min(e, ls)), b = Math.max(s, Math.min(e, le));
  return ([[s, a, 1], [a, b, 0.5], [b, e, 1]] as [number, number, number][]).filter(([x, y]) => y > x);
}
const CLOSED = ['completed', 'cancelled', 'draft'];
export const DEFAULT_STAGE_HOURS = { work: 1, review: 0.5 };

export async function ensureStagePlanSchema(db: Knex): Promise<void> {
  if (await db.schema.hasTable('task_stage_plan')) return;
  await db.schema.createTable('task_stage_plan', (t) => {
    t.increments('id').primary();
    t.integer('task_id').unsigned().notNullable().index();
    t.integer('stage_idx').notNullable();
    t.integer('user_id').unsigned().nullable().index();
    t.decimal('hours', 6, 2).notNullable().defaultTo(0);
    // Instants as epoch milliseconds: no time-zone conversion between SQLite and MySQL
    t.bigInteger('start_ms').notNullable();
    t.bigInteger('end_ms').notNullable();
    t.bigInteger('due_ms').notNullable();
    t.integer('queued_min').notNullable().defaultTo(0);
    t.bigInteger('done_ms').nullable();
    t.bigInteger('planned_ms').notNullable();
    t.unique(['task_id', 'stage_idx']);
  });
}

function merge(spans: Span[]): Span[] {
  const s = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Span[] = [];
  for (const sp of s) {
    const last = out[out.length - 1];
    if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]); else out.push([sp[0], sp[1]]);
  }
  return out;
}

function* freeSpans(fromMs: number, busy: Span[], off: Set<string>): Generator<Span> {
  for (const [s, e] of workSpans(fromMs, HORIZON_DAYS)) {
    if (off.has(istYmd(s))) continue;
    let cur = s;
    for (const [bs, be] of busy) {
      if (be <= cur) continue;
      if (bs >= e) break;
      if (bs > cur) yield [cur, bs];
      cur = be;
      if (cur >= e) break;
    }
    if (cur < e) yield [cur, e];
  }
}

// Takes `minutes` of free working time from `fromMs` on: [when the work starts, when it ends]. null: no room in the horizon
export function book(fromMs: number, minutes: number, busy: Span[], off: Set<string>): Span | null {
  let start: number | null = null;
  let left = Math.max(0, minutes) * 60_000;
  for (const [s, e] of freeSpans(fromMs, busy, off)) {
    for (const [a, b, rate] of pieces(s, e)) {
      if (start === null) start = a;
      if ((b - a) * rate >= left) return [start, a + Math.round(left / rate)];
      left -= (b - a) * rate;
    }
  }
  return null;
}

const ms = (v: any) => (v == null ? NaN : Number(v));
const ymd = (v: any) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);
const due = (t: any) => (t.due_date ? deadlineInstant(ymd(t.due_date), t.due_time ? String(t.due_time).slice(0, 5) : null) : null);

// A person's busy time from now: other tickets' planned windows, older unplanned work, approved leave
export async function personLoad(db: Db, userId: number, nowMs: number, excludeTaskId = 0): Promise<{ busy: Span[]; off: Set<string> }> {
  const fixed: Span[] = [];
  const planned = await db('task_stage_plan as p').join('tasks as t', 't.id', 'p.task_id')
    .where('p.user_id', userId).whereNot('p.task_id', excludeTaskId).whereNull('p.done_ms').where('p.end_ms', '>', nowMs)
    .whereNotIn('t.status', CLOSED).whereRaw('p.stage_idx >= COALESCE(t.xlr8_stage_idx, 0)')
    .select('p.start_ms', 'p.end_ms');
  for (const p of planned) fixed.push([Math.max(ms(p.start_ms), nowMs), ms(p.end_ms)]);

  // Work in hand with no live plan (made before plans existed, or already past its planned finish): its estimate, from now
  const legacy: { hours: number; due: number }[] = [];
  const tickets = await db('tasks as t').where('t.xlr8_assignee_id', userId).whereNotNull('t.ticket_type_id').whereNot('t.id', excludeTaskId)
    .whereIn('t.xlr8_status', ['pending_assignee', 'in_progress', 'pending_manager', 'pending_admin']).whereNotIn('t.status', CLOSED)
    .whereNotExists(function (this: any) {
      this.select(db.raw('1')).from('task_stage_plan as p').whereRaw('p.task_id = t.id').whereRaw('p.stage_idx = COALESCE(t.xlr8_stage_idx, 0)')
        .whereNull('p.done_ms').where('p.end_ms', '>', nowMs);
    })
    .leftJoin('task_assignees as a', function (this: any) { this.on('a.task_id', 't.id').on('a.user_id', 't.xlr8_assignee_id').on(db.raw('a.stage_idx = COALESCE(t.xlr8_stage_idx, 0)')); })
    .select('t.id', 't.due_date', 't.due_time', 't.xlr8_status', db.raw('MAX(a.est_hours) as est')).groupBy('t.id', 't.due_date', 't.due_time', 't.xlr8_status');
  for (const t of tickets) legacy.push({ hours: Number(t.est) || (t.xlr8_status === 'pending_manager' || t.xlr8_status === 'pending_admin' ? DEFAULT_STAGE_HOURS.review : DEFAULT_STAGE_HOURS.work), due: due(t) ?? Infinity });
  const plain = await db('tasks').whereNull('ticket_type_id').where('assigned_to', userId).whereNot('id', excludeTaskId)
    .whereIn('status', ['todo', 'in_progress']).where('estimated_hours', '>', 0).select('due_date', 'due_time', 'estimated_hours');
  for (const t of plain) legacy.push({ hours: Number(t.estimated_hours), due: due(t) ?? Infinity });

  const off = new Set<string>();
  const today = istYmd(nowMs);
  const leave = await db('hr_leave_requests').where({ user_id: userId, status: 'approved' }).where('end_date', '>=', today)
    // shortcut: half-day leave is not taken off; upgrade if half days start causing wrong plans
    .where((q: any) => q.whereNull('is_half_day').orWhere('is_half_day', false))
    .select('start_date', 'end_date').catch(() => [] as any[]);
  for (const l of leave) {
    for (let d = ymd(l.start_date), end = ymd(l.end_date), i = 0; d <= end && i < 90; i++) {
      off.add(d);
      d = new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    }
  }

  let busy = merge(fixed);
  for (const w of legacy.sort((a, b) => a.due - b.due)) {
    const span = book(nowMs, Math.round(w.hours * 60), busy, off);
    if (span) busy = merge([...busy, span]);
  }
  return { busy, off };
}

export async function computePlan(db: Db, args: { stages: StageInput[]; deadlineMs: number | null; nowMs: number; urgent?: boolean; startMs?: number; excludeTaskId?: number }): Promise<Plan> {
  const loads = new Map<number, { busy: Span[]; off: Set<string> }>();
  const out: PlannedStage[] = [];
  let ready = Math.max(args.startMs ?? args.nowMs, args.nowMs);
  for (const st of args.stages) {
    let load = { busy: [] as Span[], off: new Set<string>() };
    if (st.user_id) {
      if (!loads.has(st.user_id)) loads.set(st.user_id, await personLoad(db, st.user_id, args.nowMs, args.excludeTaskId));
      load = loads.get(st.user_id)!;
    }
    const span = book(ready, Math.round(st.hours * 60), args.urgent ? [] : load.busy, load.off) ?? [ready, ready];
    out.push({ ...st, start_ms: span[0], end_ms: span[1], due_ms: span[1], due_ms_set: st.due_ms ?? null, queued_min: workMinutesBetween(ready, span[0]) } as any);
    ready = args.urgent ? span[1] : (handoverAt(span[1]) ?? span[1]);
  }
  // Queued behind their other work it would miss the deadline: it goes first (earliest deadline first), if that makes it fit
  if (!args.urgent && args.deadlineMs != null && out.length && out[out.length - 1].end_ms > args.deadlineMs) {
    const first = await computePlan(db, { ...args, urgent: true });
    if (first.fits) return first;
  }
  const finish = out.length ? out[out.length - 1].end_ms : null;
  const deadline = args.deadlineMs;
  let fits = true, short = 0;
  if (deadline != null && finish != null) {
    fits = finish <= deadline;
    if (fits) {
      const slack = workMinutesBetween(finish, deadline);
      const total = out.reduce((s, p) => s + p.hours, 0);
      let cum = 0;
      out.forEach((p, i) => {
        cum += p.hours;
        const share = total > 0 ? cum / total : (i + 1) / out.length;
        p.due_ms = i === out.length - 1 ? deadline : Math.min(deadline, addWorkMinutes(p.end_ms, Math.floor(slack * share)));
      });
    } else short = workMinutesBetween(deadline, finish);
  }
  // A finish-by set by hand for a stage wins over the worked-out one (never past the ticket deadline)
  for (const p of out as any[]) { if (p.due_ms_set) p.due_ms = deadline != null ? Math.min(p.due_ms_set, deadline) : p.due_ms_set; delete p.due_ms_set; }
  return { stages: out, finish_ms: finish, deadline_ms: deadline, fits, short_min: short };
}

function stageLabel(st: any): string {
  if (st?.reviewer === true) return 'Manager review';
  if (st?.type === 'admin') return 'Admin review';
  return String(st?.category_name || 'Work');
}
const isReview = (st: any) => st?.reviewer === true || st?.type === 'admin' || st?.type === 'manager';

// Stages (from the ticket form or the ticket) that will run, with person and hours
export function stageInputs(stages: any[], byIdx: (i: number) => { user_id: number | null; hours: number; skipped: boolean; due_ms?: number | null } | null, fromIdx = 0): StageInput[] {
  const out: StageInput[] = [];
  for (let i = fromIdx; i < stages.length; i++) {
    const a = byIdx(i);
    if (a?.skipped) continue;
    out.push({ stage_idx: i, user_id: a?.user_id ?? null, hours: a?.hours && a.hours > 0 ? a.hours : (isReview(stages[i]) ? DEFAULT_STAGE_HOURS.review : DEFAULT_STAGE_HOURS.work), name: stageLabel(stages[i]), due_ms: a?.due_ms ?? null });
  }
  return out;
}

async function withNames(db: Db, plan: Plan): Promise<Plan> {
  const ids = [...new Set(plan.stages.map((s) => s.user_id).filter(Boolean))];
  const names = new Map<number, string>((ids.length ? await db('users').whereIn('id', ids).select('id', 'name') : []).map((u: any) => [Number(u.id), u.name]));
  plan.stages.forEach((s) => { s.user_name = s.user_id ? names.get(Number(s.user_id)) ?? null : null; });
  return plan;
}

// Preview for the ticket form: the same calculation, nothing saved
// The optional per-stage finish-by from the ticket form: "YYYY-MM-DDTHH:mm" in India time
export const stageDueMs = (sa: any): number | null => { const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(String(sa?.stage_due ?? '')); return m ? deadlineInstant(m[1], m[2]) : null; };
export async function previewPlan(db: Db, body: any, now = new Date()): Promise<Plan> {
  let stages: any[] = [];
  if (body?.custom_stages?.stages) stages = body.custom_stages.stages;
  else if (body?.ticket_type_id) {
    const tt = await db('xlr8_ticket_types').where({ id: Number(body.ticket_type_id) }).first('stages');
    stages = tt ? (typeof tt.stages === 'string' ? JSON.parse(tt.stages || '[]') : tt.stages ?? []) : [];
  }
  const sas = new Map<number, any>((Array.isArray(body?.stage_assignments) ? body.stage_assignments : []).map((sa: any) => [Number(sa.stage_idx), sa]));
  const inputs = stageInputs(stages, (i) => {
    const sa = sas.get(i);
    return sa ? { user_id: Array.isArray(sa.user_ids) && sa.user_ids.length ? Number(sa.user_ids[0]) : null, hours: Number(sa.est_hours) || 0, skipped: !!sa.skipped, due_ms: stageDueMs(sa) } : null;
  });
  const deadlineMs = body?.due_date ? deadlineInstant(String(body.due_date).slice(0, 10), body.due_time ? String(body.due_time).slice(0, 5) : null) : null;
  const plan = await withNames(db, await computePlan(db, { stages: inputs, deadlineMs, nowMs: now.getTime(), urgent: body?.priority === 'urgent' }));
  plan.stages.forEach((s: any) => { s.latest_start_ms = latestStart(s); });
  return plan;
}

// Plans a live ticket from its current stage on and saves it (earlier stages keep their rows as history).
// Called when the ticket starts, and when its people, hours, deadline or priority change, or it is sent back.
export async function saveTicketPlan(db: Db, taskId: number, now = new Date()): Promise<void> {
  const t = await db('tasks').where({ id: taskId }).first();
  if (!t?.ticket_type_id || ['draft', 'pending_approval', 'completed', 'cancelled'].includes(t.status)) return;
  const tt = await db('xlr8_ticket_types').where({ id: t.ticket_type_id }).first('stages');
  const stages: any[] = tt ? (typeof tt.stages === 'string' ? JSON.parse(tt.stages || '[]') : tt.stages ?? []) : [];
  const held = t.xlr8_status === 'held';
  const cur = Number(t.xlr8_stage_idx ?? 0);
  const fromIdx = held ? cur + 1 : cur;
  const rows = await db('task_assignees').where({ task_id: taskId });
  const inputs = stageInputs(stages, (i) => {
    const r = rows.filter((x: any) => Number(x.stage_idx) === i);
    if (!r.length) return i === cur && t.xlr8_assignee_id ? { user_id: Number(t.xlr8_assignee_id), hours: 0, skipped: false } : null;
    const person = r.find((x: any) => x.user_id != null && !x.skipped && x.acceptance_status !== 'declined');
    return {
      user_id: person ? Number(person.user_id) : (i === cur && t.xlr8_assignee_id ? Number(t.xlr8_assignee_id) : null),
      hours: Math.max(0, ...r.map((x: any) => Number(x.est_hours) || 0)),
      skipped: r.every((x: any) => !!x.skipped),
      due_ms: r.map((x: any) => Number(x.stage_due_ms) || 0).find(Boolean) || null,
    };
  }, fromIdx);
  const startMs = held && t.xlr8_hold_until ? toMs(t.xlr8_hold_until) : now.getTime();
  const plan = await computePlan(db, { stages: inputs, deadlineMs: due(t), nowMs: now.getTime(), startMs, urgent: t.priority === 'urgent', excludeTaskId: taskId });
  await db('task_stage_plan').where({ task_id: taskId }).where('stage_idx', '>=', fromIdx).delete();
  if (plan.stages.length) {
    await db('task_stage_plan').insert(plan.stages.map((p) => ({
      task_id: taskId, stage_idx: p.stage_idx, user_id: p.user_id, hours: p.hours, start_ms: p.start_ms, end_ms: p.end_ms, due_ms: p.due_ms,
      queued_min: p.queued_min, planned_ms: now.getTime(),
    })));
  }
}

// Never lets a planning problem break the ticket action that triggered it
export async function replan(db: Db, taskId: number): Promise<void> {
  try { await saveTicketPlan(db, taskId); } catch (e: any) { console.error('[stage-plan] could not plan ticket', taskId, e?.message); }
}

// A stage's work is handed in: kept on its plan row (late or on time)
export async function markPlanDone(db: Db, taskId: number, beforeIdx: number, now = Date.now()): Promise<void> {
  await db('task_stage_plan').where({ task_id: taskId }).where('stage_idx', '<', beforeIdx).whereNull('done_ms').update({ done_ms: now }).catch(() => {});
}

export async function ticketPlan(db: Db, taskId: number): Promise<any[]> {
  return db('task_stage_plan as p').leftJoin('users as u', 'u.id', 'p.user_id').where('p.task_id', taskId).orderBy('p.stage_idx')
    .select('p.stage_idx', 'p.user_id', 'u.name as user_name', 'p.hours', 'p.start_ms', 'p.end_ms', 'p.due_ms', 'p.done_ms', 'p.queued_min')
    .then((rows: any[]) => rows.map((r) => ({ ...r, latest_start_ms: latestStart(r) })))
    .catch(() => [] as any[]);
}

// A person's planned stages still to do, soonest first (dashboard)
export async function myPlan(db: Db, userId: number): Promise<any[]> {
  const rows = await db('task_stage_plan as p').join('tasks as t', 't.id', 'p.task_id').leftJoin('projects as pr', 'pr.id', 't.project_id')
    .where('p.user_id', userId).whereNull('p.done_ms').whereNotIn('t.status', CLOSED)
    .whereRaw('p.stage_idx >= COALESCE(t.xlr8_stage_idx, 0)')
    .orderBy('p.start_ms').limit(20)
    .select('p.task_id', 'p.stage_idx', 'p.hours', 'p.start_ms', 'p.end_ms', 'p.due_ms', 'p.queued_min', 't.title', 't.xlr8_stage_idx', 't.xlr8_status', 't.xlr8_hold_until', 't.priority', 'pr.name as project_name');
  // A ticket held after 6 pm that comes to this person next: they may take it now
  const { heldNextPeople } = await import('./xlr8');
  for (const r of rows) {
    r.latest_start_ms = latestStart(r);
    r.take_now = r.xlr8_status === 'held' && (await heldNextPeople(db, { id: r.task_id, ticket_type_id: (await db('tasks').where({ id: r.task_id }).first('ticket_type_id'))?.ticket_type_id, xlr8_stage_idx: r.xlr8_stage_idx })).includes(Number(userId))
      && !rows.some((o: any) => o.task_id === r.task_id && o.stage_idx < r.stage_idx);
  }
  return rows;
}

const IST: Intl.DateTimeFormatOptions = { timeZone: 'Asia/Kolkata' };
export const fmtWhen = (m: number) => new Date(m).toLocaleString('en-IN', { ...IST, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
// "Tue 9 Dec, 11:00 am – 2:00 pm · finish by Tue 9 Dec, 4:30 pm"
// The latest a stage can start and still be done by its finish-by time (its hours of working time before it)
export function latestStart(p: { start_ms: any; due_ms: any; hours: any }): number {
  const s = Number(p.start_ms), d = Number(p.due_ms), min = Math.round(Number(p.hours) * 60);
  let lo = s, hi = d;
  for (let i = 0; i < 40 && hi - lo > 60_000; i++) {
    const mid = Math.floor((lo + hi) / 2);
    const end = book(mid, min, [], new Set())?.[1] ?? Infinity;
    if (end <= d) lo = mid; else hi = mid;
  }
  return lo;
}
// A planned window as calendar blocks: one per India working day it covers (9 am–6 pm), start hour and length
export function planSegments(p: { start_ms: any; end_ms: any }): { day: string; startH: number; hours: number }[] {
  const s = Number(p.start_ms), e = Number(p.end_ms), out: { day: string; startH: number; hours: number }[] = [];
  if (!(e > s)) return out;
  for (const [a0, b0] of workSpans(s, 60)) {
    if (a0 >= e) break;
    const a = Math.max(a0, s), b = Math.min(b0, e);
    if (b <= a) continue;
    const d = new Date(a + 5.5 * 3600_000);
    out.push({ day: istYmd(a), startH: d.getUTCHours() + Math.round(d.getUTCMinutes() / 15) / 4, hours: Math.round(((b - a) / 3600_000) * 100) / 100 });
  }
  return out;
}
export const workDur = (h: number) => { const m = Math.round(h * 60); return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`; };
// "start any time between Wed 9 Dec, 5:16 pm and Thu 10 Dec, 3:36 pm (about 2h of work) and finish by Thu 10 Dec, 5:36 pm"
// Short form for the group message: "2h · start by Thu 3:36 pm · done by Thu 5:36 pm"
const fmtShort = (m: number) => new Date(m).toLocaleString('en-IN', { ...IST, weekday: 'short', hour: 'numeric', minute: '2-digit' });
export function shortPlanLine(p: { start_ms: any; due_ms: any; hours: any }): string {
  return `${workDur(Number(p.hours))} · start by ${fmtShort(latestStart(p))} · done by ${fmtShort(Number(p.due_ms))}`;
}
export function planLine(p: { start_ms: any; due_ms: any; hours: any }): string {
  return `start any time between ${fmtWhen(Number(p.start_ms))} and ${fmtWhen(latestStart(p))} (about ${workDur(Number(p.hours))} of work) and finish by ${fmtWhen(Number(p.due_ms))}`;
}

// ── Delay summary: where a late ticket lost its time ──
// Each stage is measured against its own "finish by". A stage that received the ticket late carries that lateness in;
// only the extra lateness it added is its own. So the person holding a late ticket is not blamed for the time lost
// before it reached them, and the stage that actually lost the time is named. Working minutes only (9–7, Mon–Fri).
export interface DelayRow { stage_idx: number; name: string; user_id: number | null; user_name: string | null; due_ms: number; done_ms: number | null; received_late_min: number; late_min: number; own_min: number; state: 'done' | 'working' | 'not_reached' }
export interface DelaySummary { late_min: number; deadline_ms: number | null; rows: DelayRow[]; causes: DelayRow[]; sent_back: { actor_name: string | null; comment: string | null; at: string; action: string }[] }
const SENT_BACK = ['sent_back', 'manager_declined', 'admin_declined', 'client_rejected'];

export async function delaySummary(db: Db, taskId: number, nowMs = Date.now()): Promise<DelaySummary | null> {
  const t = await db('tasks').where({ id: taskId }).first();
  if (!t?.ticket_type_id) return null;
  const plan = await ticketPlan(db, taskId);
  if (!plan.length) return null;
  const tt = await db('xlr8_ticket_types').where({ id: t.ticket_type_id }).first('stages');
  const stages: any[] = tt ? (typeof tt.stages === 'string' ? JSON.parse(tt.stages || '[]') : tt.stages ?? []) : [];
  const cur = Number(t.xlr8_stage_idx ?? 0);
  const finished = t.status === 'completed';
  const deadline = due(t);
  const endMs = finished && t.completed_at ? toMs(t.completed_at) : nowMs;
  const rows: DelayRow[] = [];
  let carried = 0;
  for (const p of plan) {
    const idx = Number(p.stage_idx);
    const dueMs = Number(p.due_ms);
    const done = p.done_ms != null ? Number(p.done_ms) : null;
    const base = { stage_idx: idx, name: stageLabel(stages[idx]), user_id: p.user_id ? Number(p.user_id) : null, user_name: p.user_name ?? null, due_ms: dueMs, done_ms: done };
    const working = done == null && !finished && idx === cur && t.xlr8_status !== 'held';
    if (done == null && !working) { rows.push({ ...base, received_late_min: carried, late_min: 0, own_min: 0, state: 'not_reached' }); continue; }
    const late = wmb(dueMs, done ?? nowMs);
    rows.push({ ...base, received_late_min: carried, late_min: late, own_min: late - carried, state: done == null ? 'working' : 'done' });
    carried = late;
  }
  const log = await db('xlr8_ticket_log').where({ task_id: taskId }).whereIn('action', SENT_BACK).orderBy('id').select('actor_name', 'comment', 'created_at', 'action').catch(() => [] as any[]);
  return {
    late_min: deadline != null ? wmb(deadline, endMs) : 0,
    deadline_ms: deadline,
    rows,
    causes: rows.filter((r) => r.own_min > 0).sort((a, b) => b.own_min - a.own_min),
    sent_back: log.map((l: any) => ({ actor_name: l.actor_name ?? null, comment: l.comment ?? null, at: String(l.created_at), action: String(l.action) })),
  };
}

const hm = (min: number) => { const h = Math.floor(min / 60), m = min % 60; return h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`; };
// "Stage 1 Design (Asha) +4h; Stage 2 Build (Ravi) +1h" — for overdue messages; null when no stage added delay
export function delayCauseText(s: DelaySummary | null): string | null {
  if (!s?.causes.length) return null;
  return s.causes.map((c) => `Stage ${c.stage_idx + 1} ${c.name}${c.user_name ? ` (${c.user_name})` : ''} +${hm(c.own_min)}`).join('; ');
}
