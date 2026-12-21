/// <reference types="node" />
// Stage plan: work windows from each person's free time, hand-overs after 6 pm wait for 9 am, slack shared by hours,
// earlier promises are not disturbed, urgent work skips the queue, and the stage nudges.
process.env.SQLITE_FILE = ':memory:';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initDB, getDB } from '../db';
import { book, computePlan, previewPlan } from './stagePlan';
import { createTicket, acceptCurrentStage, markStageDone, takeHeldNow } from './xlr8';
import { delaySummary, delayCauseText, planSegments } from './stagePlan';
import { enqueueStagePlanNotices } from './assignmentNotices';
import { addWorkMinutes, workMinutesBetween } from '../utils/workHours';

const db = () => getDB(); const U: any = {};
const IST = (s: string) => Date.parse(`${s}+05:30`);
// A weekday at least two weeks ahead, so the ticket deadline is always valid
const farDay = () => { const d = new Date(Date.now() + 15 * 86_400_000); while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

before(async () => {
  await initDB(); const d = db();
  for (const k of ['a', 'b']) U[k] = (await d('users').insert({ name: k.toUpperCase() + ' Person', email: `${k}@sp.t`, password_hash: 'x', role: 'employee', pod: 'pod1' }))[0];
  U.m = (await d('users').insert({ name: 'M', email: 'm@sp.t', password_hash: 'x', role: 'manager', pod: 'pod1' }))[0];
  U.P = (await d('projects').insert({ name: 'P', pod: 'pod1', created_by: U.m, status: 'active', manager_status: 'accepted' }))[0];
  for (const u of [U.a, U.b, U.m]) await d('project_members').insert({ project_id: U.P, user_id: u });
  U.T = (await d('xlr8_ticket_types').insert({ name: 'T', stages: JSON.stringify([{ type: 'employee', category_name: 'Design' }, { type: 'employee', category_name: 'Build' }]) }))[0];
  await d('assistant_identities').insert({ user_id: U.a, channel: 'whatsapp', external_sender_id: '+919000000001', status: 'active', active_sender_key: 'whatsapp:+919000000001', active_user_key: `${U.a}:whatsapp`, linked_via: 'admin', verified_at: new Date() });
});
after(() => db().destroy());
const mgr = { id: 0, role: 'manager', name: 'M' } as any;
const ticket = (stages: { u: string; h: number }[], extra: any = {}) => createTicket(db(), { ...mgr, id: U.m }, {
  title: `T${Math.random()}`, project_id: U.P, ticket_type_id: U.T, due_date: farDay(), due_time: '17:00',
  stage_assignments: stages.map((s, i) => ({ stage_idx: i, user_ids: [U[s.u]], est_hours: s.h })), ...extra,
}) as Promise<any>;
const planOf = async (id: number) => (await db()('task_stage_plan').where({ task_id: id }).orderBy('stage_idx')).map((r: any) => ({ ...r, start_ms: Number(r.start_ms), end_ms: Number(r.end_ms), due_ms: Number(r.due_ms) }));

test('working time helpers: adding working minutes skips nights and weekends', () => {
  assert.equal(addWorkMinutes(IST('2026-12-11T18:00:00'), 120), IST('2026-12-14T10:00:00'));
  assert.equal(addWorkMinutes(IST('2026-12-07T19:00:00'), 0), IST('2026-12-07T19:00:00'));
  assert.equal(workMinutesBetween(IST('2026-12-07T17:00:00'), addWorkMinutes(IST('2026-12-07T17:00:00'), 600)), 600);
});

test('booking takes free time only (9 am–6 pm, 1–3 pm at half speed): busy windows, nights, weekends and leave are skipped', () => {
  const busy: [number, number][] = [[IST('2026-12-07T09:00:00'), IST('2026-12-07T12:00:00')]];
  // Mon: 12–1 (1h) + 1–3 (1h of work) + 3–6 (3h) = 5h; the other 3h on Tue 9–12
  assert.deepEqual(book(IST('2026-12-07T09:00:00'), 480, busy, new Set()), [IST('2026-12-07T12:00:00'), IST('2026-12-08T12:00:00')]);
  assert.deepEqual(book(IST('2026-12-07T09:00:00'), 480, busy, new Set(['2026-12-08'])), [IST('2026-12-07T12:00:00'), IST('2026-12-09T12:00:00')]);
  // Friday after 6 pm: Monday morning
  assert.deepEqual(book(IST('2026-12-11T18:00:00'), 120, [], new Set()), [IST('2026-12-14T09:00:00'), IST('2026-12-14T11:00:00')]);
  // An hour's work started at 1 pm ends at 3 pm (lunch fits in somewhere)
  assert.deepEqual(book(IST('2026-12-14T13:00:00'), 60, [], new Set()), [IST('2026-12-14T13:00:00'), IST('2026-12-14T15:00:00')]);
});

test('plan: stages run back to back, slack is shared by hours, the last finish-by is the deadline', async () => {
  const stages = [{ stage_idx: 0, user_id: null, hours: 2, name: 'A' }, { stage_idx: 1, user_id: null, hours: 2, name: 'B' }];
  const now = IST('2026-12-07T15:00:00');
  const p = await computePlan(db(), { stages, deadlineMs: IST('2026-12-09T18:00:00'), nowMs: now });
  assert.equal(p.fits, true);
  assert.deepEqual(p.stages.map((s) => [s.start_ms, s.end_ms]), [[now, IST('2026-12-07T17:00:00')], [IST('2026-12-07T17:00:00'), IST('2026-12-08T10:00:00')]]);
  // 17 hours of slack (Tue 10–6, Wed 9–6), half of the hours are stage A's: 8h 30m after Mon 5 pm is Tue 4:30 pm
  assert.equal(p.stages[0].due_ms, IST('2026-12-08T16:30:00'));
  assert.equal(p.stages[1].due_ms, IST('2026-12-09T18:00:00'));
});

test('plan: a stage ending at 6 pm hands over at 9 am; a plan that cannot make the deadline says by how much', async () => {
  const stages = [{ stage_idx: 0, user_id: null, hours: 3, name: 'A' }, { stage_idx: 1, user_id: null, hours: 2, name: 'B' }];
  const p = await computePlan(db(), { stages, deadlineMs: IST('2026-12-08T10:00:00'), nowMs: IST('2026-12-07T15:00:00') });
  assert.equal(p.stages[0].end_ms, IST('2026-12-07T18:00:00'));
  assert.equal(p.stages[1].start_ms, IST('2026-12-08T09:00:00'));
  assert.equal(p.fits, false);
  assert.equal(p.short_min, 60);
});

test('a new ticket is planned around the windows already promised to the same person; urgent goes first', async () => {
  const t1 = await ticket([{ u: 'a', h: 4 }, { u: 'b', h: 2 }]);
  const p1 = await planOf(t1.id);
  assert.equal(p1.length, 2);
  assert.ok(p1[1].start_ms >= p1[0].end_ms, 'stage 2 starts after stage 1');
  assert.equal(p1[1].due_ms, Date.parse(`${farDay()}T17:00:00+05:30`), 'the last finish-by is the ticket deadline (with its time)');
  assert.ok(p1[0].due_ms <= p1[1].due_ms);

  const t2 = await ticket([{ u: 'a', h: 3 }]);
  const p2 = await planOf(t2.id);
  assert.ok(p2[0].start_ms >= p1[0].end_ms, 'A works on the second ticket after the first one');
  assert.ok(p2[0].queued_min > 0);

  const t3 = await ticket([{ u: 'a', h: 1 }], { priority: 'urgent' });
  const p3 = await planOf(t3.id);
  assert.ok(p3[0].start_ms < p1[0].end_ms, 'urgent work does not wait behind the queue');
  for (const id of [t2.id, t3.id]) await db()('tasks').where({ id }).update({ status: 'cancelled' });

  // Handing the stage in stamps it done; the ticket keeps the due time it was given
  assert.equal((await db()('tasks').where({ id: t1.id }).first()).due_time, '17:00');
  await acceptCurrentStage(db(), { id: U.b, role: 'employee', name: 'B' } as any, t1.id).catch(() => {});
  await acceptCurrentStage(db(), { id: U.a, role: 'employee', name: 'A' } as any, t1.id);
  await markStageDone(db(), { id: U.a, role: 'employee', name: 'A' } as any, t1.id);
  const after1 = await planOf(t1.id);
  assert.ok(after1[0].done_ms, 'stage 1 done');
  assert.equal(after1[1].done_ms, null);
});

test('stage nudges: a private start reminder when the timer has not started, and one when the finish-by time has passed', async () => {
  const t = await ticket([{ u: 'a', h: 2 }]);
  await db()('tasks').where({ id: t.id }).update({ xlr8_status: 'in_progress', xlr8_assignee_id: U.a });
  // 2h stage due 4 pm: lunch 1–3 counts half, so the latest start is 1 pm. 12 pm: nothing; 1:10 pm: start; 1:40 pm: delay
  const now = new Date(IST('2026-12-14T13:10:00'));
  await db()('task_stage_plan').where({ task_id: t.id }).update({ start_ms: IST('2026-12-14T11:00:00'), end_ms: IST('2026-12-14T13:00:00'), due_ms: IST('2026-12-14T16:00:00'), hours: 2, planned_ms: IST('2026-12-14T08:00:00') });
  await enqueueStagePlanNotices(db(), new Date(IST('2026-12-14T12:00:00')));
  assert.equal(await db()('whatsapp_outbox').where('event_key', 'like', `pstart:${t.id}:%`).first(), undefined, 'not before the latest start');
  await enqueueStagePlanNotices(db(), now);
  const start = await db()('whatsapp_outbox').where('event_key', 'like', `pstart:${t.id}:%`).first();
  assert.ok(start, 'start nudge queued');
  assert.match(JSON.parse(start.payload).text, /start your stage/);
  await enqueueStagePlanNotices(db(), now);
  assert.equal((await db()('whatsapp_outbox').where('event_key', 'like', `pstart:${t.id}:%`)).length, 1, 'sent once');
  assert.equal(await db()('whatsapp_outbox').where('event_key', 'like', `pdelay:${t.id}:%`).first(), undefined, 'no delay warning yet');
  await enqueueStagePlanNotices(db(), new Date(IST('2026-12-14T13:40:00')));
  const delay = await db()('whatsapp_outbox').where('event_key', 'like', `pdelay:${t.id}:%`).first();
  assert.ok(delay, 'delay warning 30 min after the latest start');
  assert.match(JSON.parse(delay.payload).text, /will now miss its finish-by time/);

  await enqueueStagePlanNotices(db(), new Date(IST('2026-12-14T17:30:00')));
  const late = await db()('whatsapp_outbox').where('event_key', 'like', `plate:${t.id}:%`).first();
  assert.ok(late, 'late notice queued');
  assert.match(JSON.parse(late.payload).text, /1h 30m working time ago/);
  // Outside working hours nothing is queued
  await db()('whatsapp_outbox').where('event_key', 'like', `p%:${t.id}:%`).delete();
  assert.equal(await enqueueStagePlanNotices(db(), new Date(IST('2026-12-14T21:00:00'))), 0);
});

test('form preview: same calculation with names, skipped stages left out, nothing saved', async () => {
  const before = await db()('task_stage_plan').count({ n: '*' }).first();
  const p = await previewPlan(db(), { ticket_type_id: U.T, due_date: farDay(), due_time: '17:00',
    stage_assignments: [{ stage_idx: 0, user_ids: [], est_hours: 0, skipped: true }, { stage_idx: 1, user_ids: [U.b], est_hours: 1.5 }] });
  assert.equal(p.stages.length, 1);
  assert.equal(p.stages[0].name, 'Build');
  assert.equal(p.stages[0].user_name, 'B Person');
  assert.equal(p.stages[0].hours, 1.5);
  assert.ok(p.stages[0].end_ms > p.stages[0].start_ms);
  assert.equal(p.fits, true);
  assert.deepEqual(await db()('task_stage_plan').count({ n: '*' }).first(), before);
});

test('held after 6 pm: the next person can take it now; others cannot', async () => {
  const t = await ticket([{ u: 'a', h: 1 }, { u: 'b', h: 1 }]);
  await acceptCurrentStage(db(), { id: U.b, role: 'employee', name: 'B' } as any, t.id).catch(() => {});
  await acceptCurrentStage(db(), { id: U.a, role: 'employee', name: 'A' } as any, t.id);
  await db()('tasks').where({ id: t.id }).update({ xlr8_status: 'held', xlr8_hold_until: new Date(Date.now() + 3_600_000), xlr8_assignee_id: null });
  await assert.rejects(takeHeldNow(db(), { id: U.a, role: 'employee', name: 'A' } as any, t.id), /next stage/);
  await takeHeldNow(db(), { id: U.b, role: 'employee', name: 'B' } as any, t.id);
  const row = await db()('tasks').where({ id: t.id }).first();
  assert.equal(row.xlr8_stage_idx, 1);
  assert.equal(Number(row.xlr8_assignee_id), U.b);
  assert.equal(row.xlr8_hold_until, null);
  await assert.rejects(takeHeldNow(db(), { id: U.b, role: 'employee', name: 'B' } as any, t.id), /not waiting/);
});

test('delay summary: the stage that lost the time is named, a later stage that only received it late is not', async () => {
  const t = await ticket([{ u: 'a', h: 2 }, { u: 'b', h: 2 }]);
  const H = 3_600_000;
  const d0 = IST('2026-12-14T12:00:00'), d1 = IST('2026-12-15T12:00:00');
  await db()('task_stage_plan').where({ task_id: t.id, stage_idx: 0 }).update({ due_ms: d0, done_ms: d0 + 4 * H });      // A: 4h late
  await db()('task_stage_plan').where({ task_id: t.id, stage_idx: 1 }).update({ due_ms: d1, done_ms: null });
  await db()('tasks').where({ id: t.id }).update({ xlr8_stage_idx: 1, xlr8_status: 'in_progress', xlr8_assignee_id: U.b });
  // B is now 5h past their finish-by: 4h came from A, 1h is B's own
  const s = (await delaySummary(db(), t.id, d1 + 5 * H))!;
  assert.deepEqual(s.rows.map((r) => [r.late_min, r.received_late_min, r.own_min]), [[240, 0, 240], [300, 240, 60]]);
  assert.equal(delayCauseText(s), 'Stage 1 Design (A Person) +4h; Stage 2 Build (B Person) +1h');
  // B only received it late and has not added to it: B is not named
  const s2 = (await delaySummary(db(), t.id, d1 + 4 * H))!;
  assert.deepEqual(s2.causes.map((c) => c.user_name), ['A Person']);
});

test('custom stages (an edited ticket type): stored as a private stage set, people, checklists and plan per stage', async () => {
  const stages = [
    { type: 'employee', category_id: 1, category_name: 'Design', checklist: [{ text: 'Brief read' }] },
    { type: 'employee', category_id: 2, category_name: 'Build' },
    { type: 'employee', category_id: 9, category_name: 'Pod Manager', reviewer: true },
  ];
  const r: any = await createTicket(db(), { ...mgr, id: U.m }, {
    title: 'Custom', project_id: U.P, due_date: farDay(), due_time: '17:00',
    custom_stages: { name: 'T (edited)', stages, final_approval: { adminRequired: true } },
    stage_assignments: [{ stage_idx: 0, user_ids: [U.a], est_hours: 1 }, { stage_idx: 1, user_ids: [U.b], est_hours: 2 }, { stage_idx: 2, user_ids: [U.m], est_hours: 0.5 }],
  });
  const t = await db()('tasks').where({ id: r.id }).first();
  const tt = await db()('xlr8_ticket_types').where({ id: t.ticket_type_id }).first();
  assert.ok(tt.is_custom, 'its own hidden stage set');
  assert.deepEqual(JSON.parse(tt.stages).map((s: any) => s.category_name), ['Design', 'Build', 'Pod Manager']);
  assert.equal(JSON.parse(tt.stages)[2].reviewer, true);
  const people = await db()('task_assignees').where({ task_id: r.id }).orderBy('stage_idx').select('stage_idx', 'user_id');
  assert.deepEqual(people.map((p: any) => [p.stage_idx, p.user_id]), [[0, U.a], [1, U.b], [2, U.m]]);
  assert.ok((await db()('task_checklist').where({ task_id: r.id, stage_idx: 0 })).some((c: any) => c.text === 'Brief read'));
  assert.equal((await planOf(r.id)).length, 3, 'every stage gets a plan');
});


test('a plan window becomes one calendar block per working day', () => {
  // Wed 9 Dec 2026, 4 pm IST → Thu 10 Dec, 11:30 am IST: 2h on Wed (to 6 pm), 2.5h on Thu
  const s = Date.parse('2026-12-09T16:00:00+05:30'), e = Date.parse('2026-12-10T11:30:00+05:30');
  assert.deepEqual(planSegments({ start_ms: s, end_ms: e }), [{ day: '2026-12-09', startH: 16, hours: 2 }, { day: '2026-12-10', startH: 9, hours: 2.5 }]);
  assert.deepEqual(planSegments({ start_ms: e, end_ms: s }), []);
});

test('a ticket due today goes ahead of the person\'s other work instead of being planned for tomorrow', async () => {
  const tid = (await db()('tasks').insert({ title: 'Long job', project_id: U.P, created_by: U.m, assigned_to: U.b, status: 'todo', estimated_hours: 8, due_date: '2026-12-20' }))[0];
  const now = IST('2026-12-07T10:00:00');
  const p = await computePlan(db(), { stages: [{ stage_idx: 0, user_id: U.b, hours: 1, name: 'A' }], deadlineMs: IST('2026-12-07T18:00:00'), nowMs: now });
  assert.deepEqual([p.fits, p.stages[0].start_ms], [true, now], 'starts now, today');
  const later = await computePlan(db(), { stages: [{ stage_idx: 0, user_id: U.b, hours: 1, name: 'A' }], deadlineMs: IST('2026-12-10T18:00:00'), nowMs: now });
  assert.ok(later.stages[0].start_ms > now, 'a later deadline still waits its turn');
  await db()('tasks').where({ id: tid }).delete();
});

test('a stage finish-by set at creation is kept as that stage\'s deadline; empty stages are worked out as before', async () => {
  const d = farDay();
  const r = await ticket([{ u: 'a', h: 1 }, { u: 'b', h: 1 }], { stage_assignments: [{ stage_idx: 0, user_ids: [U.a], est_hours: 1, stage_due: `${d}T12:30` }, { stage_idx: 1, user_ids: [U.b], est_hours: 1 }] });
  const p = await planOf(r.id);
  assert.equal(p[0].due_ms, Date.parse(`${d}T12:30:00+05:30`));
  assert.equal(p[1].due_ms, Date.parse(`${d}T17:00:00+05:30`), 'last stage: the ticket deadline');
});
