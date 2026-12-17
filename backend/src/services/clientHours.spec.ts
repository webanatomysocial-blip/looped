/// <reference types="node" />
// Client hours: timer minutes summed per project and per ticket, clipped to the period, running timers to now.
process.env.SQLITE_FILE = ':memory:';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initDB, getDB } from '../db';
import { clientHours, projectTicketHours } from './clientHours';

const db = () => getDB();
let P = 0, U = 0, T1 = 0, T2 = 0;
const at = (s: string) => new Date(s);
before(async () => {
  await initDB();
  [U] = await db()('users').insert({ name: 'Asha', email: 'ch@x.test', password_hash: 'x', role: 'employee' });
  [P] = await db()('projects').insert({ name: 'Site build', status: 'active', created_by: U });
  [T1] = await db()('tasks').insert({ title: 'Home page', project_id: P, status: 'in_progress', created_by: U });
  [T2] = await db()('tasks').insert({ title: 'Blog', project_id: P, status: 'completed', created_by: U });
  await db()('task_sessions').insert([
    { task_id: T1, user_id: U, started_at: at('2026-12-10T04:00:00Z'), ended_at: at('2026-12-10T05:30:00Z'), session_date: '2026-12-10' },   // 1.5 h
    { task_id: T2, user_id: U, started_at: at('2026-12-10T06:00:00Z'), ended_at: at('2026-12-10T06:30:00Z'), session_date: '2026-12-10' },   // 0.5 h
    { task_id: T1, user_id: U, started_at: at('2026-12-11T18:00:00Z'), ended_at: at('2026-12-11T19:30:00Z'), session_date: '2026-12-11' },   // crosses IST midnight 23:30→01:00
    { task_id: T2, user_id: U, started_at: at('2026-12-12T05:00:00Z'), ended_at: null, session_date: '2026-12-12' },                          // running
  ]);
});
after(() => db().destroy());

test('sums every tracked minute per project and per ticket, clipped to the dates', async () => {
  const now = at('2026-12-12T06:00:00Z');
  const [p] = await clientHours(db(), '2026-12-10', '2026-12-11', now);
  assert.equal(p.project_id, P);
  assert.equal(p.seconds, 1.5 * 3600 + 0.5 * 3600 + 0.5 * 3600, 'only the 30 min before midnight IST on the 11th');
  assert.equal(p.tickets, 2);
  const [one] = await clientHours(db(), '2026-12-12', '2026-12-12', now);
  assert.equal(one.seconds, 3600 + 3600, 'the hour after midnight of the late session plus the running timer up to now');
  const tickets = await projectTicketHours(db(), P, '2026-12-10', '2026-12-12', now);
  assert.equal(tickets.reduce((s, t) => s + t.seconds, 0), 2 * 3600 + 1.5 * 3600 + 3600);
  assert.equal(tickets.find((t) => t.task_id === T2)!.running, true);
  await assert.rejects(clientHours(db(), '2026-12-12', '2026-12-01'), /valid date range/);
});

test('hand-entered time counts on its day; time already on a timer session is not counted twice', async () => {
  const [s] = await db()('task_sessions').where({ task_id: T1 }).orderBy('id').pluck('id');
  await db()('time_logs').insert([
    { task_id: T1, project_id: P, user_id: U, log_date: '2026-12-09', hours: 1.25 },                          // manual
    { task_id: T1, project_id: P, user_id: U, log_date: '2026-12-10', hours: 1.5, task_session_id: s },     // the timer's own log
  ]);
  const now = at('2026-12-14T06:00:00Z');
  const [p] = await clientHours(db(), '2026-12-09', '2026-12-09', now);
  assert.equal(p.seconds, 1.25 * 3600);
  const [d10] = await clientHours(db(), '2026-12-10', '2026-12-10', now);
  assert.equal(d10.seconds, 2 * 3600, 'sessions only, the linked log is not added again');
  const [t] = await projectTicketHours(db(), P, '2026-12-09', '2026-12-09', now);
  assert.deepEqual([t.task_id, t.seconds, t.running], [T1, 1.25 * 3600, false]);
});
