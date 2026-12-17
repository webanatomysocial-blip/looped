// Hours tracked per project (and client): every timer minute (task_sessions) in the period, running timers up to now,
// plus time entered by hand (time_logs with no session), the same hours Team Capacity counts.
// Sessions crossing the period edges count only the part inside it. Days are India time.
import { Knex } from 'knex';
import { toMs } from '../db';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function range(from: string, to: string) {
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || to < from) throw Object.assign(new Error('Pick a valid date range'), { status: 400 });
  const start = new Date(`${from}T00:00:00+05:30`);
  const end = new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 86_400_000);
  return { start, end };
}
const secs = (s: any, start: Date, end: Date, now: Date) => {
  const a = Math.max(toMs(s.started_at), start.getTime());
  const b = Math.min(s.ended_at ? toMs(s.ended_at) : now.getTime(), end.getTime());
  return b > a ? Math.round((b - a) / 1000) : 0;
};
const sessions = (db: Knex, start: Date, end: Date) => db('task_sessions as s').join('tasks as t', 't.id', 's.task_id')
  .where('s.started_at', '<', new Date(end.getTime() + 86_400_000)).where((q) => q.whereNull('s.ended_at').orWhere('s.ended_at', '>', new Date(start.getTime() - 86_400_000)));   // widened: stored times may be server-local; clipped exactly in secs()
// Hand-entered time: whole hours on its day
const manual = (db: Knex, from: string, to: string) => db('time_logs as l').join('tasks as t', 't.id', 'l.task_id').whereNull('l.task_session_id').whereBetween('l.log_date', [from, to]);

export async function clientHours(db: Knex, from: string, to: string, now = new Date()) {
  const { start, end } = range(from, to);
  const rows = await sessions(db, start, end).whereNotNull('t.project_id').select('t.project_id', 's.task_id', 's.user_id', 's.started_at', 's.ended_at');
  const logs = await manual(db, from, to).whereNotNull('t.project_id').select('t.project_id', 'l.task_id', 'l.user_id', 'l.hours');
  const by = new Map<number, { seconds: number; tickets: Set<number>; people: Set<number> }>();
  for (const r of [...rows, ...logs]) {
    const n = r.hours != null ? Math.round(Number(r.hours) * 3600) : secs(r, start, end, now); if (!n) continue;
    const p = by.get(r.project_id) ?? { seconds: 0, tickets: new Set(), people: new Set() };
    p.seconds += n; p.tickets.add(r.task_id); p.people.add(r.user_id); by.set(r.project_id, p);
  }
  if (!by.size) return [];
  const projects = await db('projects as p').leftJoin('client_companies as c', 'c.id', 'p.client_company_id').whereIn('p.id', [...by.keys()])
    .select('p.id', 'p.name', 'p.status', 'c.id as client_id', 'c.name as client_name');
  return projects.map((p: any) => { const x = by.get(p.id)!; return { project_id: p.id, project_name: p.name, status: p.status, client_id: p.client_id, client_name: p.client_name ?? null, seconds: x.seconds, tickets: x.tickets.size, people: x.people.size }; })
    .sort((a, b) => b.seconds - a.seconds);
}

export async function projectTicketHours(db: Knex, projectId: number, from: string, to: string, now = new Date()) {
  const { start, end } = range(from, to);
  const rows = await sessions(db, start, end).join('users as u', 'u.id', 's.user_id').where('t.project_id', projectId)
    .select('s.task_id', 't.title', 't.status', 't.xlr8_status', 't.ticket_type_id', 's.user_id', 'u.name as user_name', 's.started_at', 's.ended_at');
  const logs = await manual(db, from, to).join('users as u', 'u.id', 'l.user_id').where('t.project_id', projectId)
    .select('l.task_id', 't.title', 't.status', 't.xlr8_status', 't.ticket_type_id', 'l.user_id', 'u.name as user_name', 'l.hours');
  const by = new Map<number, any>();
  for (const r of [...rows, ...logs]) {
    const n = r.hours != null ? Math.round(Number(r.hours) * 3600) : secs(r, start, end, now); if (!n) continue;
    const t = by.get(r.task_id) ?? { task_id: r.task_id, title: r.title, status: r.ticket_type_id ? r.xlr8_status ?? r.status : r.status, seconds: 0, people: {} as Record<string, number>, running: false };
    t.seconds += n; t.people[r.user_name] = (t.people[r.user_name] ?? 0) + n; if (r.hours == null && !r.ended_at) t.running = true; by.set(r.task_id, t);
  }
  return [...by.values()].map((t) => ({ ...t, people: Object.entries(t.people).map(([name, seconds]) => ({ name, seconds })).sort((a: any, b: any) => b.seconds - a.seconds) }))
    .sort((a, b) => b.seconds - a.seconds);
}
