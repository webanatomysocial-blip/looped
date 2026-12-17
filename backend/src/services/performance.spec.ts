/// <reference types="node" />
process.env.SQLITE_FILE = ':memory:';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initDB, getDB } from '../db';
import { personStats, sumCounts, performancePeople, monthlyTrend, attendanceDays, podCounts } from './performance';

const IST = (s: string) => Date.parse(`${s}+05:30`);
const db = () => getDB();
const U: Record<string, number> = {};

before(async () => {
  await initDB();
  const d = db();
  for (const [k, role, pod] of [['ana', 'employee', 'pod1'], ['ben', 'employee', 'pod1'], ['cy', 'employee', 'pod2'], ['mgr', 'manager', 'pod1'], ['boss', 'admin', null]] as const)
    U[k] = (await d('users').insert({ name: k, email: `${k}@perf.test`, password_hash: 'x', role, pod }))[0];
  const [p] = await d('projects').insert({ name: 'P', pod: 'pod1', created_by: U.boss, status: 'active' });
  const [tt] = await d('xlr8_ticket_types').insert({ name: 'T', stages: JSON.stringify([{ type: 'employee', category_name: 'Design' }, { type: 'employee', category_name: 'Video' }, { type: 'manager', reviewer: true }]) });
  const [t] = await d('tasks').insert({ title: 'Ticket', project_id: p, created_by: U.boss, status: 'completed', priority: 'medium', ticket_type_id: tt, completed_at: new Date(IST('2026-12-03T17:00:00')) });
  await d('task_assignees').insert([
    { task_id: t, user_id: U.ana, assignee_role: 'employee', stage_idx: 0, acceptance_status: 'accepted' },
    { task_id: t, user_id: U.ben, assignee_role: 'employee', stage_idx: 1, acceptance_status: 'accepted' },
    { task_id: t, user_id: U.mgr, assignee_role: 'manager', stage_idx: 2, acceptance_status: 'accepted' },
  ]);
  // Ana: 2h of timer on Mon 1 Dec, finished design on time. Ben: started video after his latest start and finished late.
  await d('task_sessions').insert([
    { task_id: t, user_id: U.ana, stage_idx: 0, started_at: new Date(IST('2026-12-01T10:00:00')), ended_at: new Date(IST('2026-12-01T12:00:00')), session_date: '2026-12-01' },
    { task_id: t, user_id: U.ben, stage_idx: 1, started_at: new Date(IST('2026-12-02T16:00:00')), ended_at: new Date(IST('2026-12-02T18:00:00')), session_date: '2026-12-02' },
  ]);
  await d('time_logs').insert({ task_id: t, project_id: p, user_id: U.cy, log_date: '2026-12-02', hours: 3 });
  await d('task_stage_plan').insert([
    { task_id: t, stage_idx: 0, user_id: U.ana, hours: 2, start_ms: IST('2026-12-01T09:00:00'), end_ms: IST('2026-12-01T11:00:00'), due_ms: IST('2026-12-01T15:00:00'), queued_min: 0, planned_ms: IST('2026-11-30T18:00:00'), done_ms: IST('2026-12-01T12:00:00') },
    { task_id: t, stage_idx: 1, user_id: U.ben, hours: 1, start_ms: IST('2026-12-02T09:00:00'), end_ms: IST('2026-12-02T10:00:00'), due_ms: IST('2026-12-02T11:00:00'), queued_min: 0, planned_ms: IST('2026-11-30T18:00:00'), done_ms: IST('2026-12-02T18:00:00') },
  ]);
  const log = (actor: number, action: string, at: string, to: number | null = null) => ({ task_id: t, actor_id: actor, actor_name: 'x', action, to_stage_idx: to, created_at: new Date(IST(at)) });
  await d('xlr8_ticket_log').insert([
    log(U.ana, 'work_done', '2026-12-01T12:00:00'), log(U.ben, 'work_done', '2026-12-02T15:00:00'),
    log(U.mgr, 'manager_declined', '2026-12-02T16:00:00', 1),   // sent back to Ben's stage
    log(U.ben, 'work_done', '2026-12-02T18:00:00'), log(U.mgr, 'manager_approved', '2026-12-03T10:00:00'),
    log(U.ana, 'work_done', '2026-11-20T12:00:00'),             // outside the range
  ]);
  await d('hr_attendance_daily').insert([
    { user_id: U.ana, date: '2026-12-01', status: 'present', total_working_hours: 8 },
    { user_id: U.ben, date: '2026-12-01', status: 'late', total_working_hours: 7 },
    { user_id: U.ben, date: '2026-12-02', status: 'absent', total_working_hours: 0 },
  ]);
  await d('hr_leave_requests').insert({ user_id: U.cy, type: 'sick', start_date: '2026-11-28', end_date: '2026-12-02', days: 3, reason: 'x', status: 'approved' });
});
after(async () => { await db().destroy(); });

test('per person: hours, stages, send-backs charged to the stage holder, plan on-time and start discipline, attendance, leave', async () => {
  const mine = new Set(Object.values(U));
  const people = (await performancePeople(db())).filter((p) => mine.has(p.id));   // initDB seeds its own users too
  assert.deepEqual(people.map((p) => p.id).sort(), [U.ana, U.ben, U.cy, U.mgr].sort(), 'employees and managers, never admins');
  const rows = await personStats(db(), people, '2026-12-01', '2026-12-05', IST('2026-12-06T12:00:00'));
  const r = (k: string) => rows.find((x) => x.id === U[k])!;
  assert.equal(r('ana').hours, 2); assert.equal(r('cy').hours, 3, 'manual entries count');
  assert.equal(r('ana').stages_done, 1, 'only stages handed in inside the range');
  assert.equal(r('ben').stages_done, 2);
  assert.equal(r('ben').sent_back, 1); assert.equal(r('ana').sent_back, 0);
  assert.equal(r('mgr').reviews, 2); assert.equal(r('mgr').reviews_sent_back, 1);
  assert.equal(r('ana').on_time, 1); assert.equal(r('ben').on_time, 0); assert.ok(r('ben').late_min > 0);
  assert.equal(r('ben').started_late, 1); assert.equal(r('ana').started_late, 0);
  assert.equal(r('ana').by_stage.Design.on_time, 1); assert.equal(r('ben').by_stage.Video.done, 1);
  assert.equal(r('ben').est_hours, 1); assert.equal(r('ben').actual_hours, 2, '2h against a 1h estimate');
  assert.equal(r('ana').tickets_completed, 1); assert.equal(r('mgr').tickets_completed, 0, 'reviewing is not working on it');
  assert.equal(r('ben').days_late, 1); assert.equal(r('ben').days_absent, 3, 'a short day plus Thu 3 and Fri 4 with no clock-in (Sat 5 is not a working day)'); assert.equal(r('ben').office_hours, 7);
  assert.equal(r('cy').days_absent, 2, 'leave days are never absent');
  assert.equal(r('cy').leave_days, 2, 'only the weekdays inside the range (Mon 1, Tue 2 Dec)');
  const total = sumCounts(rows);
  assert.equal(total.stages_done, 3); assert.equal(total.hours, 7);
});

test('monthly trend: one row per month, oldest first', async () => {
  const mine = new Set(Object.values(U));
  const people = (await performancePeople(db())).filter((p) => mine.has(p.id));
  const trend = await monthlyTrend(db(), people, 2, IST('2026-12-06T12:00:00'));
  assert.deepEqual(trend.map((m) => m.month), ['2026-11', '2026-12']);
  assert.equal(trend[0].counts.stages_done, 1); assert.equal(trend[1].counts.stages_done, 3);
});

test('attendance: holidays and days before joining are not working days; today is absent only once the workday is over', async () => {
  await db()('hr_holidays').insert({ name: 'Fest', date: '2026-12-04', type: 'public' });
  await db()('hr_employee_profiles').insert({ user_id: U.ana, joining_date: '2026-12-03' }).catch(async () => db()('hr_employee_profiles').where({ user_id: U.ana }).update({ joining_date: '2026-12-03' }));
  const days = await attendanceDays(db(), [{ id: U.ana }, { id: U.ben }], '2026-12-01', '2026-12-05', IST('2026-12-06T12:00:00'));
  const of = (u: number) => days.filter((d) => d.user_id === u).map((d) => `${d.date}:${d.status}`);
  assert.deepEqual(of(U.ana), ['2026-12-03:absent'], 'joined on the 3rd; the 4th is a holiday, the 5th a Saturday');
  assert.deepEqual(of(U.ben), ['2026-12-01:late', '2026-12-02:absent', '2026-12-03:absent']);
  const midday = await attendanceDays(db(), [{ id: U.ben }], '2026-12-07', '2026-12-07', IST('2026-12-07T12:00:00'));
  assert.equal(midday.length, 0, 'not absent before the workday ends');
  await db()('hr_holidays').where({ date: '2026-12-04' }).del();
  await db()('hr_employee_profiles').where({ user_id: U.ana }).del();
});

test('pod totals: members attendance, plus all work on the pod projects (a pod2 helper on a pod1 project counts for pod1)', async () => {
  const mine = new Set(Object.values(U));
  const all = (await performancePeople(db())).filter((p) => mine.has(p.id));
  const now = IST('2026-12-06T12:00:00');
  const rows = await personStats(db(), all, '2026-12-01', '2026-12-05', now);
  const pod1 = podCounts(rows.filter((r) => r.pod === 'pod1'), await personStats(db(), all, '2026-12-01', '2026-12-05', now, 'pod1'));
  const pod2 = podCounts(rows.filter((r) => r.pod === 'pod2'), await personStats(db(), all, '2026-12-01', '2026-12-05', now, 'pod2'));
  assert.equal(pod1.hours, 7, "cy's 3h on the pod1 project counts for pod1");
  assert.equal(pod2.hours, 0, 'and not for pod2');
  assert.equal(pod2.leave_days, 2, "cy's leave stays with cy's own pod");
  assert.equal(pod1.days_absent, rows.filter((r) => r.pod === 'pod1').reduce((n, r) => n + r.days_absent, 0));
});

test('tickets opened, extra time over estimate, average login/logout and the daily series', async () => {
  const d = db();
  const t = (await d('tasks').first('id')).id;
  await d('tasks').where({ id: t }).update({ created_at: new Date(IST('2026-12-01T09:30:00')) });
  await d('hr_attendance_daily').where({ user_id: U.ana, date: '2026-12-01' }).update({ first_clock_in: '09:10:00', last_clock_out: '18:40:00' });
  await d('hr_attendance_daily').where({ user_id: U.ben, date: '2026-12-01' }).update({ first_clock_in: '09:50:00', last_clock_out: '19:10:00' });
  const rows = await personStats(d, await performancePeople(d), '2026-12-01', '2026-12-05', IST('2026-12-06T12:00:00'));
  const ana = rows.find((r) => r.id === U.ana)!, ben = rows.find((r) => r.id === U.ben)!;
  assert.equal(ana.tickets_opened, 1); assert.equal(ben.tickets_opened, 1);
  assert.equal(ana.extra_hours, 0); assert.equal(ben.extra_hours, 1, 'Ben: 1h estimate, 2h spent');
  assert.equal(ana.in_min / ana.in_days, 9 * 60 + 10); assert.equal(ben.out_min / ben.out_days, 19 * 60 + 10);
  assert.equal(ana.daily['2026-12-01'].h, 2); assert.equal(ana.daily['2026-12-01'].opened, 1); assert.equal(ana.daily['2026-12-03'].closed, 1);
  assert.equal(ana.daily['2026-12-01'].office, 8);
});

test('group totals count a shared ticket once; skipped people are not on it; stray stored statuses; open clock-in today', async () => {
  const d = db();
  const people = await performancePeople(d);
  const rows = await personStats(d, people, '2026-12-01', '2026-12-05', IST('2026-12-06T12:00:00'));
  const pair = rows.filter((r) => r.id === U.ana || r.id === U.ben);
  assert.equal(pair.reduce((n, r) => n + r.tickets_completed, 0), 2, 'each of them closed it');
  assert.equal(sumCounts(pair).tickets_completed, 1, 'but it is one ticket for the team');
  assert.equal(sumCounts(pair).tickets_opened, 1);
  // a skipped stage holder is not counted on the ticket
  const t = (await d('tasks').first('id')).id;
  await d('task_assignees').insert({ task_id: t, user_id: U.cy, assignee_role: 'employee', stage_idx: 1, acceptance_status: 'accepted', skipped: 1 });
  const cy = (await personStats(d, people, '2026-12-01', '2026-12-05', IST('2026-12-06T12:00:00'))).find((r) => r.id === U.cy)!;
  assert.equal(cy.tickets_completed, 0);
  await d('task_assignees').where({ task_id: t, user_id: U.cy }).delete();
  // stored values in other spellings; a clocked-in person's open session counts up to now
  await d('hr_attendance_daily').insert([
    { user_id: U.ana, date: '2026-12-08', status: 'Late', total_working_hours: 0, first_clock_in: '09:40:00' },
    { user_id: U.ben, date: '2026-12-08', status: 'leave', total_working_hours: 0 },
  ]);
  await d('hr_attendance_punches').insert({ user_id: U.ana, date: '2026-12-08', time: '09:40:00', entry_type: 'in' });
  const days = await attendanceDays(d, [{ id: U.ana }, { id: U.ben }], '2026-12-08', '2026-12-08', IST('2026-12-08T11:40:00'));
  const a = days.find((x) => x.user_id === U.ana)!, b = days.find((x) => x.user_id === U.ben)!;
  assert.deepEqual([a.status, a.hours, b.status], ['late', 2, 'leave']);
});
