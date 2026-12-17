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
