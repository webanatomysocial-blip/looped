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
