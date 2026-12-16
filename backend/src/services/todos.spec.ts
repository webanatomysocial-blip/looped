/// <reference types="node" />
// To-do alarms: sent once on WhatsApp to the linked owner, snooze links move the alarm and expire after use.
process.env.SQLITE_FILE = ':memory:';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.FRONTEND_URL = 'https://loop.test';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initDB, getDB } from '../db';
import * as T from './todos';
import { ensureAssistantSchema } from '../assistant/identityStore';
import { ensureOutboxSchema } from './assignmentNotices';

const db = () => getDB();
let uid = 0;
before(async () => {
  await initDB();
  await ensureAssistantSchema(db());
  await ensureOutboxSchema(db());
  [uid] = await db()('users').insert({ name: 'Asha K', email: 'todo@x.test', password_hash: 'x', role: 'employee' });
  await db()('assistant_identities').insert({ user_id: uid, channel: 'whatsapp', external_sender_id: '+919800000001', status: 'active',
    active_sender_key: 'whatsapp:+919800000001', active_user_key: `${uid}:whatsapp`, linked_via: 'admin', verified_at: new Date() });
});
after(() => db().destroy());

test('alarm goes out once, snooze link re-arms it and then expires', async () => {
  const t0 = new Date('2026-12-16T05:00:00Z');
  const todo = await T.createTodo(db(), uid, { title: 'Call the client', remind_at: t0.toISOString() });
  assert.equal(await T.runTodoAlarms(db(), new Date(t0.getTime() - 60_000)), 0, 'not before its time');
  assert.equal(await T.runTodoAlarms(db(), t0), 1);
  assert.equal(await T.runTodoAlarms(db(), new Date(t0.getTime() + 60_000)), 0, 'never twice');
  const row = await db()('whatsapp_outbox').where({ kind: 'todo' }).first();
  const p = JSON.parse(row.payload);
  assert.equal(p.to, '919800000001@s.whatsapp.net');
  assert.match(p.text, /Call the client/);
  const link = new URL(p.text.match(/https:\/\/loop\.test\/api\/public\/todo\/snooze\?\S+m=15\S*/)[0]);
  const q = Object.fromEntries(link.searchParams);
  const r = await T.snoozeFromLink(db(), q, t0);
  assert.equal(r.ok, true);
  assert.equal((await T.snoozeFromLink(db(), q, t0)).ok, false, 'used link no longer works');
  assert.equal((await T.snoozeFromLink(db(), { ...q, m: '60' }, t0)).ok, false, 'tampered link refused');
  assert.equal(await T.runTodoAlarms(db(), new Date(t0.getTime() + 15 * 60_000)), 1, 'rings again after the snooze');
  const listed = (await T.listTodos(db(), uid)).todos.find((x: any) => x.id === todo.id);
  assert.equal(listed.wa.status, 'pending', 'the alarm shows its WhatsApp status');
  await T.updateTodo(db(), uid, todo.id, { done: true });
  await assert.rejects(T.snoozeTodo(db(), uid, todo.id, 10), /already done/);
  await assert.rejects(T.updateTodo(db(), uid + 99, todo.id, { title: 'x' }), /not found/);
});
