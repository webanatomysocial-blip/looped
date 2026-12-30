/// <reference types="node" />
// A work stage's holder sends the ticket back to an earlier stage.
process.env.SQLITE_FILE = ':memory:';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initDB, getDB } from '../db';
import { createTicket, acceptCurrentStage, markStageDone, sendBackFromWorkStage } from './xlr8';
const db = () => getDB(); const U: any = {};
before(async () => {
  await initDB(); const d = db();
  for (const k of ['a', 'b', 'c']) U[k] = (await d('users').insert({ name: k, email: `${k}@sb.t`, password_hash: 'x', role: 'employee', pod: 'pod1' }))[0];
  U.m = (await d('users').insert({ name: 'm', email: 'm@sb.t', password_hash: 'x', role: 'manager', pod: 'pod1' }))[0];
  U.P = (await d('projects').insert({ name: 'P', pod: 'pod1', created_by: U.m, status: 'active', manager_status: 'accepted' }))[0];
  for (const u of [U.a, U.b, U.c, U.m]) await d('project_members').insert({ project_id: U.P, user_id: u });
  U.T = (await d('xlr8_ticket_types').insert({ name: 'T', stages: JSON.stringify([{ type: 'employee', category_name: 'Writer' }, { type: 'employee', category_name: 'Manager' }]) }))[0];
});
after(() => db().destroy());
const who = (k: string) => ({ id: U[k], role: k === 'm' ? 'manager' : 'employee', name: k } as any);

test('the stage-2 person sends it back to stage 1 with a note; others cannot; a note is required; stage 1 has nothing to go back to', async () => {
  const r: any = await createTicket(db(), who('m'), { title: 'Calendar', project_id: U.P, ticket_type_id: U.T, stage_assignments: [{ stage_idx: 0, user_ids: [U.a], est_hours: 1 }, { stage_idx: 1, user_ids: [U.b], est_hours: 1 }] });
  await acceptCurrentStage(db(), who('b'), r.id).catch(() => {});
  await acceptCurrentStage(db(), who('a'), r.id);
  await assert.rejects(sendBackFromWorkStage(db(), who('a'), r.id, { comment: 'x' }), /first stage/);
  await markStageDone(db(), who('a'), r.id);
  let t = await db()('tasks').where({ id: r.id }).first();
  assert.equal(t.xlr8_stage_idx, 1); assert.equal(Number(t.xlr8_assignee_id), U.b);
  await assert.rejects(sendBackFromWorkStage(db(), who('c'), r.id, { comment: 'x' }), /Only the person/);
  await assert.rejects(sendBackFromWorkStage(db(), who('b'), r.id, { comment: ' ' }), /what needs to change/);
  await sendBackFromWorkStage(db(), who('b'), r.id, { comment: 'Add the Christmas posts', target_stage_idx: 0 });
  t = await db()('tasks').where({ id: r.id }).first();
  assert.equal(t.xlr8_stage_idx, 0); assert.equal(Number(t.xlr8_assignee_id), U.a); assert.equal(t.xlr8_status, 'in_progress');
  const log = await db()('xlr8_ticket_log').where({ task_id: r.id, action: 'sent_back' }).first();
  assert.equal(log.comment, 'Add the Christmas posts');
});

test('halt: a person on the ticket asks, the manager approves and holds it, then resumes with a new deadline', async () => {
  const x = await import('./xlr8');
  const r: any = await createTicket(db(), who('m'), { title: 'Halt me', project_id: U.P, ticket_type_id: U.T, stage_assignments: [{ stage_idx: 0, user_ids: [U.a], est_hours: 1 }, { stage_idx: 1, user_ids: [U.b], est_hours: 1 }] });
  await acceptCurrentStage(db(), who('a'), r.id);
  await assert.rejects(x.requestHalt(db(), who('a'), r.id, {}), /Choose why/);
  await assert.rejects(x.requestHalt(db(), who('a'), r.id, { reason: 'client_interference', note: '  ' }), /Write why/);
  await assert.rejects(x.requestHalt(db(), who('c'), r.id, { reason: 'client_interference', note: 'Needs a pause' }), /Only people/);
  const before0 = (await db()('tasks').where({ id: r.id }).first()).xlr8_status;
  await x.requestHalt(db(), who('a'), r.id, { reason: 'client_interference', note: 'Client paused' });
  await assert.rejects(x.decideHalt(db(), who('a'), r.id, { approve: true }), /pod/);
  await x.decideHalt(db(), who('m'), r.id, { approve: true });
  let t = await db()('tasks').where({ id: r.id }).first();
  assert.deepEqual([t.xlr8_status, t.status, Number(t.xlr8_assignee_id)], ['halted', 'on_hold', U.m]);
  await assert.rejects(x.resumeHalt(db(), who('m'), r.id, { due_date: '2020-01-01' }), /new deadline/);
  await x.resumeHalt(db(), who('m'), r.id, { due_date: '2099-01-10', due_time: '18:00' });
  t = await db()('tasks').where({ id: r.id }).first();
  assert.deepEqual([t.xlr8_status, Number(t.xlr8_assignee_id), String(t.due_date).slice(0, 10), t.halt], [before0, U.a, '2099-01-10', null]);
});

test('the person a send-back reaches can accept it, or reject it; the manager can cancel it and the ticket returns', async () => {
  const x = await import('./xlr8');
  const r: any = await createTicket(db(), who('m'), { title: 'Back and forth', project_id: U.P, ticket_type_id: U.T, stage_assignments: [{ stage_idx: 0, user_ids: [U.a], est_hours: 1 }, { stage_idx: 1, user_ids: [U.b], est_hours: 1 }] });
  await acceptCurrentStage(db(), who('b'), r.id).catch(() => {});
  await acceptCurrentStage(db(), who('a'), r.id);
  await markStageDone(db(), who('a'), r.id);
  await acceptCurrentStage(db(), who('b'), r.id).catch(() => {});
  await sendBackFromWorkStage(db(), who('b'), r.id, { comment: 'Again', target_stage_idx: 0, back_kind: 'new_changes' });
  const back = await db()('xlr8_ticket_log').where({ task_id: r.id, action: 'sent_back' }).orderBy('id', 'desc').first();
  await assert.rejects(x.disputeBack(db(), who('b'), r.id, back.id, { note: 'x' }), /Only the person/);
  await assert.rejects(x.disputeBack(db(), who('a'), r.id, back.id, {}), /why/);
  await x.disputeBack(db(), who('a'), r.id, back.id, { note: 'Out of scope' });
  await x.decideBack(db(), who('m'), r.id, back.id, { kind: 'cancel' });
  const t = await db()('tasks').where({ id: r.id }).first();
  assert.deepEqual([t.xlr8_stage_idx, Number(t.xlr8_assignee_id)], [1, U.b], 'back with the person who sent it');
  assert.equal((await db()('xlr8_ticket_log').where({ id: back.id }).first()).back_kind, 'cancelled');
});

test('halted, the manager changes the stage person, then resumes: the new person gets it, not the old one', async () => {
  const x = await import('./xlr8');
  const r: any = await createTicket(db(), who('m'), { title: 'Halt and edit', project_id: U.P, ticket_type_id: U.T, stage_assignments: [{ stage_idx: 0, user_ids: [U.a], est_hours: 1 }, { stage_idx: 1, user_ids: [U.b], est_hours: 1 }] });
  await x.requestHalt(db(), who('m'), r.id, { reason: 'priority_change', note: 'Needs a pause' });
  await x.decideHalt(db(), who('m'), r.id, { approve: true });
  await x.updateStageAssignments(db(), who('m'), r.id, { stage_assignments: [{ stage_idx: 0, user_ids: [U.c], est_hours: 1 }, { stage_idx: 1, user_ids: [U.m], est_hours: 1, is_reviewer: true }] });
  assert.equal((await db()('tasks').where({ id: r.id }).first()).xlr8_status, 'halted', 'editing stages keeps it halted');
  await x.resumeHalt(db(), who('m'), r.id, { due_date: '2099-01-10' });
  const t = await db()('tasks').where({ id: r.id }).first();
  assert.equal(Number(t.xlr8_assignee_id), U.c);
  assert.notEqual(t.xlr8_status, 'halted');
});

test('a new reviewer on the review stage the ticket is at gets it straight away', async () => {
  const x = await import('./xlr8');
  U.T2 = U.T2 ?? (await db()('xlr8_ticket_types').insert({ name: 'T2', stages: JSON.stringify([{ type: 'employee', category_name: 'Writer' }, { type: 'employee', category_name: 'Review', reviewer: true }]) }))[0];
  U.m2 = U.m2 ?? (await db()('users').insert({ name: 'm2', email: 'm2@sb.t', password_hash: 'x', role: 'manager', pod: 'pod1' }))[0];
  const r: any = await createTicket(db(), who('m'), { title: 'New reviewer', project_id: U.P, ticket_type_id: U.T2, stage_assignments: [{ stage_idx: 0, user_ids: [U.a], est_hours: 1 }, { stage_idx: 1, user_ids: [U.m], est_hours: 1 }] });
  await db()('tasks').where({ id: r.id }).update({ xlr8_stage_idx: 1, xlr8_status: 'pending_manager', xlr8_assignee_id: U.m, assigned_to: U.m });   // at the review stage
  await x.updateStageAssignments(db(), who('m'), r.id, { stage_assignments: [{ stage_idx: 0, user_ids: [U.a], est_hours: 1 }, { stage_idx: 1, user_ids: [U.m2], est_hours: 1 }] });
  assert.equal(Number((await db()('tasks').where({ id: r.id }).first()).xlr8_assignee_id), U.m2);
});

test('halt request: with a pod manager to decide (their clock), reminded hourly, after 2 working hours or with the pod managers on leave any manager can decide, or with the pod managers on leave, any manager can decide', async () => {
  const x = await import('./xlr8');
  const d = db();
  U.om = (await d('users').insert({ name: 'om', email: 'om@sb.t', password_hash: 'x', role: 'manager', pod: 'pod2' }))[0];
  const m2 = { id: U.om, role: 'manager', name: 'om' } as any;
  const mon10 = Date.parse('2030-11-25T10:00:00+05:30');   // a Monday
  const ask = async (title: string) => {
    const r: any = await createTicket(d, who('m'), { title, project_id: U.P, ticket_type_id: U.T, stage_assignments: [{ stage_idx: 0, user_ids: [U.a], est_hours: 1 }, { stage_idx: 1, user_ids: [U.b], est_hours: 1 }] });
    await acceptCurrentStage(d, who('a'), r.id);
    await x.requestHalt(d, who('a'), r.id, { reason: 'requirements_unclear', note: 'Needs a pause' });
    const h = JSON.parse((await d('tasks').where({ id: r.id }).first()).halt);
    await d('tasks').where({ id: r.id }).update({ halt: JSON.stringify({ ...h, at: mon10 }) });
    return r.id;
  };
  const halt = async (id: number) => JSON.parse((await d('tasks').where({ id }).first()).halt ?? 'null');

  const id = await ask('Halt no answer');
  const held = await d('tasks').where({ id }).first();
  const pod1m = (await d('users').where({ role: 'manager', pod: 'pod1' }).pluck('id')).map(Number);
  assert.ok(pod1m.includes(Number(held.xlr8_assignee_id)), 'the ticket waits with a pod manager');
  assert.equal(Number(JSON.parse(held.halt).holder.xlr8_assignee_id), U.a);
  await assert.rejects(markStageDone(d, who('a'), id), /not in progress by you|halt/);
  const dm = Number(held.xlr8_assignee_id);
  if (!(await d('assistant_identities').where({ user_id: dm }).first())) await d('assistant_identities').insert({ user_id: dm, channel: 'whatsapp', external_sender_id: '+919391283322', status: 'active', active_sender_key: 'whatsapp:+919391283322', active_user_key: `${dm}:whatsapp`, linked_via: 'admin', verified_at: new Date() });
  assert.equal(await x.escalateHaltRequests(d, mon10 + 100 * 60_000), 0, 'not yet');
  assert.ok(await d('whatsapp_outbox').where({ task_id: id }).where('event_key', 'like', 'halt:remind1:%').first(), 'the deciding manager is reminded after an hour');
  await assert.rejects(x.decideHalt(d, m2, id, { approve: true }), /pod/, 'another pod cannot decide before the hand-over');
  assert.equal(await x.escalateHaltRequests(d, mon10 + 121 * 60_000), 1);
  assert.equal(await x.escalateHaltRequests(d, mon10 + 180 * 60_000), 0, 'handed over once');
  assert.match((await halt(id)).escalated_why, /no manager answered within 120 working minutes/);
  assert.ok(await d('notifications').where({ user_id: U.om }).where('message', 'like', '%Halt me%').first() === undefined);
  assert.ok(await d('notifications').where({ user_id: U.om }).where('message', 'like', '%Halt no answer%').first(), 'the other pod manager is told');
  await x.decideHalt(d, m2, id, { approve: true });
  assert.equal(Number((await d('tasks').where({ id }).first()).xlr8_assignee_id), U.om, 'it waits with the manager who took it');
  await x.resumeHalt(d, m2, id, { due_date: '2099-01-10' });
  assert.equal(await halt(id), null, 'and that manager can resume it');

  const id3 = await ask('Halt turned down');
  await x.decideHalt(d, who('m'), id3, { approve: false });
  assert.equal(Number((await d('tasks').where({ id: id3 }).first()).xlr8_assignee_id), U.a, 'turned down: back with the person on the stage');

  const id2 = await ask('Halt on leave');
  const pod1 = await d('users').where({ role: 'manager', pod: 'pod1' }).pluck('id');
  await d('hr_leave_requests').insert({ user_id: pod1[0], type: 'vacation', start_date: '2030-11-25', end_date: '2030-11-26', days: 2, reason: 'x', status: 'approved' });
  if (pod1.length > 1) assert.equal(await x.escalateHaltRequests(d, mon10 + 60_000), 0, 'one pod manager still at work: wait');
  for (const m of pod1.slice(1)) await d('hr_leave_requests').insert({ user_id: m, type: 'sick', start_date: '2030-11-25', end_date: '2030-11-25', days: 1, reason: 'x', status: 'approved' });
  assert.equal(await x.escalateHaltRequests(d, mon10 + 60_000), 1, 'at once when every pod manager is on leave');
  assert.match((await halt(id2)).escalated_why, /on leave/);
  assert.ok(!(await d('notifications').where({ user_id: U.m }).where('message', 'like', '%Halt on leave%needs a decision%').first()), 'not to the manager on leave');
});

test('pod managers on leave today: another pod manager may decide, or pass it to the admins', async () => {
  const d = db(); const x = await import('./xlr8'); const { canManageTask } = await import('./access');
  const om = { id: U.om, role: 'manager', name: 'om' } as any;
  const r: any = await createTicket(d, { id: U.m, role: 'manager', name: 'm' } as any, { title: 'Cover me', project_id: U.P, ticket_type_id: U.T, stage_assignments: [{ stage_idx: 0, user_ids: [U.a], est_hours: 1 }] });
  const id = Number(r.id ?? r.task?.id ?? r);
  assert.equal(await canManageTask(d, om, id), false, 'pod1 managers at work: not pod2\'s call');
  await assert.rejects(x.passToAdmins(d, om, id, {}));
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  for (const m of await d('users').where({ role: 'manager', pod: 'pod1' }).pluck('id'))
    await d('hr_leave_requests').insert({ user_id: m, type: 'sick', start_date: today, end_date: today, days: 1, reason: 'x', status: 'approved' });
  assert.equal(await canManageTask(d, om, id), true, 'covering while pod1 is away');
  await x.passToAdmins(d, om, id, { note: 'please decide' });
  const admin = await d('users').where({ role: 'admin' }).first('id');
  assert.ok(await d('notifications').where({ user_id: admin.id }).where('message', 'like', '%passed the decision on "Cover me"%').first());
});

test('edit & create: the employee who asked is credited as creator and never has to accept their own stage', async () => {
  const d = db();
  const [req] = await d('tasks').insert({ title: 'Asked for', project_id: U.P, created_by: U.a, status: 'pending_approval', crosspod_pods: '["pod1"]', ticket_type_id: U.T, xlr8_status: 'pending_approval' });
  const r: any = await createTicket(d, { id: U.m, role: 'manager', name: 'm' } as any, { title: 'Asked for', project_id: U.P, ticket_type_id: U.T, replaces_id: req,
    stage_assignments: [{ stage_idx: 0, user_ids: [U.a], est_hours: 1 }, { stage_idx: 1, user_ids: [U.b], est_hours: 1 }] });
  const id = Number(r.id ?? r.task?.id ?? r);
  assert.equal(Number((await d('tasks').where({ id }).first()).created_by), U.a, 'credited to the requester');
  assert.equal((await d('task_assignees').where({ task_id: id, user_id: U.a }).first()).acceptance_status, 'accepted');
  assert.equal((await d('task_assignees').where({ task_id: id, user_id: U.b }).first()).acceptance_status, 'pending', 'others still accept');
});

test('halts: listed for admins and the ticket managers, and each decider gets a WhatsApp message', async () => {
  const d = db(); const x = await import('./xlr8');
  const admin = await d('users').where({ role: 'admin' }).first('id');
  await d('assistant_identities').insert({ user_id: admin.id, channel: 'whatsapp', external_sender_id: '+919391283311', status: 'active', active_sender_key: 'whatsapp:+919391283311', active_user_key: `${admin.id}:whatsapp`, linked_via: 'admin', verified_at: new Date() });
  const r: any = await createTicket(d, { id: U.m, role: 'manager', name: 'm' } as any, { title: 'Halt list', project_id: U.P, ticket_type_id: U.T, stage_assignments: [{ stage_idx: 0, user_ids: [U.a], est_hours: 1 }] });
  const id = Number(r.id ?? r.task?.id ?? r);
  await x.requestHalt(d, { id: U.a, role: 'employee', name: 'a' } as any, id, { reason: 'waiting_on_client', note: 'Needs a pause' });
  const msg = await d('whatsapp_outbox').where({ kind: 'halt', task_id: id }).first();
  assert.ok(msg && /Halt requested/.test(JSON.parse(msg.payload).text), 'the admin is messaged');
  assert.ok((await x.listHalts(d, { id: admin.id, role: 'admin' } as any)).some((t) => t.id === id));
  assert.ok((await x.listHalts(d, { id: U.m, role: 'manager' } as any)).some((t) => t.id === id), "the ticket's manager");
  await assert.rejects(x.listHalts(d, { id: U.a, role: 'employee' } as any));
});
