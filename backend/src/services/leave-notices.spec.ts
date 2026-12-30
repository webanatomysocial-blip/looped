/// <reference types="node" />
// Leave requests on WhatsApp: admins get a private message for new requests and a 10:00 reminder while undecided; never older ones.
process.env.SQLITE_FILE = ':memory:';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initDB, getDB } from '../db';
import { enqueueLeaveNotices, markNoticesStart } from './assignmentNotices';
import { ensureHrSchema } from '../hr/schema';

const db = () => getDB(); const U: Record<string, number> = {};
const at = (s: string) => new Date(s);   // ISO with +05:30
before(async () => {
  await initDB(); const d = db(); await ensureHrSchema(d).catch(() => undefined);
  U.admin = (await d('users').insert({ name: 'Ada', email: 'ada@lv.test', password_hash: 'x', role: 'admin' }))[0];
  U.emp = (await d('users').insert({ name: 'Dhanush', email: 'dh@lv.test', password_hash: 'x', role: 'employee' }))[0];
  await d('assistant_identities').insert({ user_id: U.admin, channel: 'whatsapp', external_sender_id: '+919391283300', status: 'active', active_sender_key: 'whatsapp:+919391283300', active_user_key: `${U.admin}:whatsapp`, linked_via: 'admin', verified_at: new Date() });
});
after(async () => { await db().destroy(); });

test('leave: new requests after the start point reach admins; old ones never; reminder at 10:00 next working day while pending', async () => {
  const d = db(); const leave = (created: Date) => d('hr_leave_requests').insert({ user_id: U.emp, type: 'sick', start_date: '2030-11-25', end_date: '2030-11-25', days: 1, reason: 'Sore throat', status: 'pending', created_at: created }).then((r) => r[0]);
  const old = await leave(at('2030-11-24T20:00:00+05:30'));
  assert.equal(await enqueueLeaveNotices(d, at('2030-11-25T09:30:00+05:30')), 0, 'no start point yet: nothing');
  await markNoticesStart(d, at('2030-11-25T09:00:00+05:30'));
  const fresh = await leave(at('2030-11-25T09:40:00+05:30'));
  assert.equal(await enqueueLeaveNotices(d, at('2030-11-25T09:41:00+05:30')), 1);
  assert.equal(await enqueueLeaveNotices(d, at('2030-11-25T09:42:00+05:30')), 0, 'once');
  const rows = await d('whatsapp_outbox').where({ kind: 'leave' });
  assert.ok(rows.every((r: any) => JSON.parse(r.payload).leaveId === Number(fresh)), 'never the old request ' + old);
  assert.match(JSON.parse(rows[0].payload).text, /Dhanush/);
  assert.equal(await enqueueLeaveNotices(d, at('2030-11-26T09:59:00+05:30')), 0, 'before 10:00');
  assert.equal(await enqueueLeaveNotices(d, at('2030-11-26T10:01:00+05:30')), 1, 'morning reminder');
  await d('hr_leave_requests').where({ id: fresh }).update({ status: 'approved' });
  assert.equal(await enqueueLeaveNotices(d, at('2030-11-27T10:01:00+05:30')), 0, 'decided: no more');
});

test('absent: the next working morning at 10:00, people with no clock-in and no leave are told once; not before joining or the start point', async () => {
  const d = db(); const { enqueueAbsenceReminders } = await import('./assignmentNotices');
  const worked = (await d('users').insert({ name: 'Worked', email: 'w@lv.test', password_hash: 'x', role: 'employee' }))[0];
  const late = (await d('users').insert({ name: 'Newbie', email: 'n@lv.test', password_hash: 'x', role: 'employee' }))[0];
  await d('hr_employee_profiles').insert({ user_id: late, joining_date: '2030-12-03' });
  await d('hr_attendance_daily').insert({ user_id: worked, date: '2030-12-02', status: 'present', total_working_hours: 9 });
  await d('hr_leave_requests').where({ user_id: U.emp }).update({ status: 'approved', start_date: '2030-12-02', end_date: '2030-12-02' });
  const lone = (await d('users').insert({ name: 'Skipped', email: 's@lv.test', password_hash: 'x', role: 'employee' }))[0];
  // Monday 2 Dec 2030 missed; Tuesday 3 Dec 09:59 too early, 10:05 sends
  assert.equal(await enqueueAbsenceReminders(d, at('2030-12-03T09:59:00+05:30')), 0);
  assert.ok(await enqueueAbsenceReminders(d, at('2030-12-03T10:05:00+05:30')) >= 1);
  assert.equal(await enqueueAbsenceReminders(d, at('2030-12-03T11:00:00+05:30')), 0, 'once');
  assert.ok(await d('notifications').where({ user_id: lone }).where('message', 'like', '%marked absent%').first());
  for (const u of [worked, late, U.emp]) assert.ok(!(await d('notifications').where({ user_id: u }).where('message', 'like', '%marked absent%').first()));
});

test('halted: the holder gets one list each working morning from 10:00, with bell; nothing when none are halted', async () => {
  const d = db(); const { enqueueHaltedReminders } = await import('./assignmentNotices');
  const halt = JSON.stringify({ state: 'halted', reason: 'waiting_on_client', approved_by: U.admin, approved_at: Date.parse('2030-12-02T11:00:00+05:30') });
  const [t] = await d('tasks').insert({ title: 'Brand video', created_by: U.emp, status: 'on_hold', xlr8_status: 'halted', xlr8_assignee_id: U.admin, halt });
  assert.equal(await enqueueHaltedReminders(d, at('2030-12-04T09:50:00+05:30')), 0, 'before 10:00');
  assert.equal(await enqueueHaltedReminders(d, at('2030-12-04T10:05:00+05:30')), 1);
  assert.equal(await enqueueHaltedReminders(d, at('2030-12-04T12:00:00+05:30')), 0, 'once a day');
  const row = await d('whatsapp_outbox').where({ kind: 'halted' }).first();
  assert.match(JSON.parse(row.payload).text, /Brand video \(halted 1 day\)/);
  assert.ok(await d('notifications').where({ user_id: U.admin }).where('message', 'like', '%halted ticket%Brand video%').first());
  assert.equal(await enqueueHaltedReminders(d, at('2030-12-07T10:05:00+05:30')), 0, 'Saturday: not a working day');
  await d('tasks').where({ id: t }).update({ xlr8_status: 'in_progress', halt: null });
  assert.equal(await enqueueHaltedReminders(d, at('2030-12-05T10:05:00+05:30')), 0, 'resumed: nothing');
});

test('quiet period: until notices_quiet_until only interview, video evaluation and leave messages stay; the rest is dropped', async () => {
  const d = db(); const { processOutbox } = await import('./assignmentNotices');
  const now = at('2030-12-31T10:00:00+05:30');
  await d('whatsapp_outbox').where({ status: 'pending' }).update({ status: 'cancelled' });
  for (const kind of ['deadline', 'reminder', 'escalation', 'interview', 'leave', 'video_eval']) await d('whatsapp_outbox').insert({ event_key: `q:${kind}`, kind, task_id: 0, status: 'pending', payload: JSON.stringify({ text: 'x' }), next_attempt_at: now, created_at: now });
  await d('assistant_settings').insert({ name: 'notices_quiet_until', value: String(Date.parse('2031-01-04T09:00:00+05:30')) });
  await processOutbox(d, { isConnected: () => false } as any, now);
  const st = Object.fromEntries((await d('whatsapp_outbox').where('event_key', 'like', 'q:%').select('kind', 'status', 'last_error')).map((r: any) => [r.kind, r.status]));
  assert.deepEqual(st, { deadline: 'cancelled', reminder: 'cancelled', escalation: 'cancelled', interview: 'pending', leave: 'pending', video_eval: 'pending' });
  await d('whatsapp_outbox').insert({ event_key: 'q:after', kind: 'deadline', task_id: 0, status: 'pending', payload: JSON.stringify({ text: 'x' }), next_attempt_at: now, created_at: now });
  await processOutbox(d, { isConnected: () => false } as any, at('2031-01-04T09:01:00+05:30'));
  assert.equal((await d('whatsapp_outbox').where({ event_key: 'q:after' }).first()).status, 'pending', 'after the quiet period: sent as usual');
});
