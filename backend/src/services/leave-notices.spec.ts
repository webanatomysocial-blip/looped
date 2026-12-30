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
