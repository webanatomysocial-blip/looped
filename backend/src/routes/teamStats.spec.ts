// Team Capacity: every box's number and the list it opens are the same items (both come from the performance numbers)
process.env.SQLITE_FILE = ':memory:';
process.env.JWT_SECRET = 'test-secret';
delete process.env.NODE_ENV;

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { AddressInfo } from 'net';
import { initDB, getDB } from '../db';
import capacityRoutes from './capacity';
import { listenLocal } from '../testServer';

const IST = (s: string) => Date.parse(`${s}+05:30`);
const db = () => getDB();
const U: Record<string, any> = {};
let base = ''; let server: any;
const get = async (url: string) => {
  const token = jwt.sign({ id: U.boss.id, role: 'admin', email: 'b@ts.test', name: 'boss' }, 'test-secret', { algorithm: 'HS256' });
  const r = await fetch(base + url, { headers: { Authorization: `Bearer ${token}` } });
  return r.json();
};

before(async () => {
  await initDB();
  const d = db();
  for (const [k, role] of [['ana', 'employee'], ['ben', 'employee'], ['boss', 'admin']] as const)
    U[k] = { id: Number((await d('users').insert({ name: k, email: `${k}@ts.test`, password_hash: 'x', role, pod: 'pod1' }))[0]), role };
  const [p] = await d('projects').insert({ name: 'P', pod: 'pod1', created_by: U.boss.id, status: 'active' });
  const [tt] = await d('xlr8_ticket_types').insert({ name: 'T', stages: JSON.stringify([{ type: 'employee', category_name: 'Design' }, { type: 'employee', category_name: 'Video' }]) });
  const [t] = await d('tasks').insert({ title: 'Shared', project_id: p, created_by: U.boss.id, status: 'completed', ticket_type_id: tt, created_at: new Date(IST('2026-12-01T09:30:00')), completed_at: new Date(IST('2026-12-03T17:00:00')) });
  const [plain] = await d('tasks').insert({ title: 'Plain', project_id: p, created_by: U.boss.id, status: 'in_progress', assigned_to: U.ana.id, created_at: new Date(IST('2026-12-02T10:00:00')) });
  await d('task_assignees').insert([
    { task_id: t, user_id: U.ana.id, assignee_role: 'employee', stage_idx: 0, acceptance_status: 'accepted' },
    { task_id: t, user_id: U.ben.id, assignee_role: 'employee', stage_idx: 1, acceptance_status: 'accepted' },
    { task_id: plain, user_id: U.ana.id, assignee_role: 'employee', acceptance_status: 'accepted' },
  ]);
  await d('task_sessions').insert([
    { task_id: t, user_id: U.ana.id, stage_idx: 0, started_at: new Date(IST('2026-12-01T10:00:00')), ended_at: new Date(IST('2026-12-01T13:00:00')), session_date: '2026-12-01' },
    { task_id: plain, user_id: U.ana.id, started_at: new Date(IST('2026-12-02T10:00:00')), ended_at: new Date(IST('2026-12-02T11:00:00')), session_date: '2026-12-02' },
  ]);
  await d('task_stage_plan').insert({ task_id: t, stage_idx: 0, user_id: U.ana.id, hours: 2, start_ms: IST('2026-12-01T09:00:00'), end_ms: IST('2026-12-01T11:00:00'), due_ms: IST('2026-12-01T15:00:00'), queued_min: 0, planned_ms: IST('2026-11-30T18:00:00'), done_ms: IST('2026-12-01T13:00:00') });
  await d('xlr8_ticket_log').insert({ task_id: t, actor_id: U.boss.id, actor_name: 'boss', action: 'manager_declined', to_stage_idx: 1, comment: 'Redo the cut', created_at: new Date(IST('2026-12-02T16:00:00')) });
  await d('approvals').insert({ task_id: plain, title: 'Plain', project_id: p, submitted_by: U.ana.id, work_submitted_at: new Date(IST('2026-12-02T11:00:00')), rejected_at: new Date(IST('2026-12-02T12:00:00')), rejected_by: U.boss.id, rejection_notes: 'Wrong file' });
  await d('employee_escalations').insert([
    { user_id: U.ana.id, task_id: t, task_title: 'Shared', kind: 'acceptance', reason: 'Did not accept in time', event_key: 'e1', status: 'confirmed', created_at: new Date(IST('2026-12-02T09:00:00')) },
    { user_id: U.ana.id, task_id: t, task_title: 'Shared', kind: 'delayed', reason: 'x', event_key: 'e2', status: 'rejected', created_at: new Date(IST('2026-12-02T09:00:00')) },
  ]);
  const app = express(); app.use(express.json()); app.use('/api/capacity', capacityRoutes);
  server = await listenLocal(app); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.close(); await db().destroy(); });

test('each box equals its list, and the team counts a shared ticket once', async () => {
  const q = 'from=2026-12-01&to=2026-12-05';
  const perf = await get(`/api/capacity/performance?${q}`);
  const stats = await get(`/api/capacity/team-stats?${q}`);
  for (const who of ['ana', 'ben']) {
    const n = perf.people.find((p: any) => p.id === U[who].id), m = stats.members.find((x: any) => x.user_id === U[who].id);
    assert.equal(m.completed.length, n.tickets_completed, `${who}: tickets closed`);
    assert.equal(m.assigned.length, n.tickets_opened, `${who}: tickets opened`);
    assert.equal(m.reworks.length, n.sent_back, `${who}: reworks`);
    assert.equal(m.escalations.length, n.escalations, `${who}: escalations`);
    assert.equal(m.overtime.reduce((s: number, x: any) => s + x.over_seconds, 0), Math.round(n.extra_hours * 3600), `${who}: extra time`);
    assert.equal(m.capacity.logged_seconds, Math.round(n.hours * 3600), `${who}: hours`);
  }
  const ana = stats.members.find((x: any) => x.user_id === U.ana.id);
  assert.deepEqual([ana.completed.length, ana.assigned.length, ana.reworks.length, ana.escalations.length, ana.overtime.length], [1, 2, 1, 1, 1]);
  assert.equal(ana.reworks[0].reason, 'Wrong file');
  assert.equal(ana.overtime[0].over_seconds, 3600, 'planned 2h, took 3h');
  assert.equal(perf.company.counts.tickets_completed, 1, 'Shared was closed by both, but it is one ticket');
});

test('new changes are not a rework; a late ticket is blamed on whichever is higher, with the reason', async () => {
  const { delayBlame } = await import('../services/sendBacks');
  const t = (await db()('tasks').where({ title: 'Shared' }).first('id')).id;
  const at = (s: string) => new Date(IST(s));
  await db()('xlr8_ticket_log').insert([
    { task_id: t, actor_id: U.boss.id, actor_name: 'boss', action: 'manager_declined', to_stage_idx: 1, back_kind: 'new_changes', comment: 'Client wants a new logo', created_at: at('2026-12-03T10:00:00') },
    { task_id: t, actor_id: U.boss.id, actor_name: 'boss', action: 'admin_declined', to_stage_idx: 1, back_kind: 'new_changes', comment: 'One more size', created_at: at('2026-12-03T12:00:00') },
  ]);
  const perf = await get('/api/capacity/performance?from=2026-12-01&to=2026-12-05');
  assert.equal(perf.people.find((p: any) => p.id === U.ben.id).sent_back, 1, 'only the first send-back (rework) counts against Ben');
  const b = (await delayBlame(db(), t))!;
  assert.deepEqual(b.ids, [U.boss.id], '2 new changes vs 1 rework: whoever asked for the changes');
  assert.match(b.reason, /^Delayed by new changes: .*Asked for by boss/);
  await db()('xlr8_ticket_log').where({ task_id: t, back_kind: 'new_changes' }).delete();
  const r = (await delayBlame(db(), t))!;
  assert.deepEqual([r.ids, /^Delayed by rework/.test(r.reason)], [[U.ben.id], true], 'more reworks: the reworked stage holder');
  // Time comes first: one long new change beats a short rework; only the client asked, so nobody is flagged
  await db()('xlr8_ticket_log').insert({ task_id: t, actor_id: null, actor_name: 'client', action: 'client_declined', to_stage_idx: 1, from_stage_idx: 1, created_at: at('2026-12-04T09:00:00') });
  await db()('task_sessions').insert({ task_id: t, user_id: U.ben.id, stage_idx: 1, session_date: '2026-12-04', started_at: at('2026-12-04T10:00:00'), ended_at: at('2026-12-04T15:00:00') });
  const c = (await delayBlame(db(), t))!;
  assert.deepEqual([c.excused, /^Delayed by new changes/.test(c.reason)], [true, true], 'the client asked: not anyone\'s fault');
});
