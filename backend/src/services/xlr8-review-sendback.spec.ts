/// <reference types="node" />
// A reviewer's send-back is one step: the ticket moves back and the review closes together, or nothing changes.
process.env.SQLITE_FILE = ':memory:';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initDB, getDB } from '../db';
import { createTicket, acceptCurrentStage, markStageDone, reviewTicket } from './xlr8';
const db = () => getDB(); const U: any = {};
before(async () => {
  await initDB(); const d = db();
  for (const k of ['s', 'mu']) U[k] = (await d('users').insert({ name: k, email: `${k}@rsb.t`, password_hash: 'x', role: 'employee', pod: 'pod1' }))[0];
  U.p = (await d('users').insert({ name: 'p', email: 'p@rsb.t', password_hash: 'x', role: 'manager', pod: 'pod1' }))[0];
  U.P = (await d('projects').insert({ name: 'P', pod: 'pod1', created_by: U.p, status: 'active', manager_status: 'accepted' }))[0];
  for (const u of [U.s, U.mu, U.p]) await d('project_members').insert({ project_id: U.P, user_id: u });
  U.T = (await d('xlr8_ticket_types').insert({ name: 'T', stages: JSON.stringify([{ type: 'employee', category_name: 'Writer' }, { type: 'employee', category_name: 'Review', reviewer: true }, { type: 'employee', category_name: 'Lead', reviewer: true }]) }))[0];
});
after(() => db().destroy());
const who = (k: string) => ({ id: U[k], role: k === 'p' ? 'manager' : 'employee', name: k } as any);
const inReview = async () => {
  const r: any = await createTicket(db(), who('p'), { title: 'X', project_id: U.P, ticket_type_id: U.T, stage_assignments: [
    { stage_idx: 0, user_ids: [U.s], est_hours: 1 }, { stage_idx: 1, user_ids: [U.mu], est_hours: 1, is_reviewer: true }, { stage_idx: 2, user_ids: [U.p], est_hours: 1, is_reviewer: true }] });
  await acceptCurrentStage(db(), who('s'), r.id);
  await markStageDone(db(), who('s'), r.id);
  return r.id as number;
};

test('employee reviewer sends back: the ticket goes to the writer, the review closes, a second click does nothing', async () => {
  const id = await inReview();
  assert.equal((await db()('tasks').where({ id }).first()).xlr8_status, 'pending_manager');
  await reviewTicket(db(), who('mu'), id, { action: 'decline', comment: 'redo', target_stage_idx: 0 });
  const t = await db()('tasks').where({ id }).first();
  assert.deepEqual([t.xlr8_status, t.xlr8_stage_idx, Number(t.xlr8_assignee_id), t.status], ['in_progress', 0, U.s, 'in_progress']);
  assert.equal((await db()('approvals').where({ task_id: id }).whereNotIn('status', ['approved', 'rejected'])).length, 0);
  await assert.rejects(reviewTicket(db(), who('mu'), id, { action: 'decline', comment: 'again', target_stage_idx: 0 }), /not pending manager review/);
});

test('a send-back to a stage that is not allowed changes nothing: still in review, review still open', async () => {
  const id = await inReview();
  await assert.rejects(reviewTicket(db(), who('mu'), id, { action: 'decline', comment: 'redo', target_stage_idx: 2 }), /can no longer be sent back/);
  const t = await db()('tasks').where({ id }).first();
  assert.deepEqual([t.xlr8_status, Number(t.xlr8_assignee_id)], ['pending_manager', U.mu]);
  assert.equal((await db()('approvals').where({ task_id: id, status: 'pending_manager' })).length, 1, 'review still open');
  // and it can still be sent back properly
  await reviewTicket(db(), who('mu'), id, { action: 'decline', comment: 'redo' });
  assert.equal((await db()('tasks').where({ id }).first()).xlr8_status, 'in_progress');
});

test('an unnamed manager review counts as "mine" for that pod\'s manager (as on the dashboard), not for another pod\'s', async () => {
  const { listTasks } = await import('./tasks');
  const other = (await db()('users').insert({ name: 'q', email: 'q@rsb.t', password_hash: 'x', role: 'manager', pod: 'pod2' }))[0];
  const r: any = await createTicket(db(), who('p'), { title: 'Unnamed review', project_id: U.P, ticket_type_id: U.T, stage_assignments: [
    { stage_idx: 0, user_ids: [U.s], est_hours: 1 }, { stage_idx: 1, user_ids: [], est_hours: 1, is_reviewer: true }, { stage_idx: 2, user_ids: [], est_hours: 1, is_reviewer: true }] });
  await acceptCurrentStage(db(), who('s'), r.id);
  await markStageDone(db(), who('s'), r.id);
  const t = await db()('tasks').where({ id: r.id }).first();
  assert.deepEqual([t.xlr8_status, t.xlr8_assignee_id], ['pending_manager', null]);
  const rowFor = async (a: any) => ((await listTasks(db(), a)) as any[]).find((x) => x.id === r.id);
  assert.equal((await rowFor(who('p'))).awaiting_my_review, true);
  assert.equal((await rowFor({ id: other, role: 'manager', name: 'q' })).awaiting_my_review, false);
});
