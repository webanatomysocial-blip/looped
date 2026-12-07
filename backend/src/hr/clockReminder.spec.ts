/// <reference types="node" />
// Clock-in reminder: who gets it, when, and only once. Synthetic data, SQLite in a temp folder.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-remind-'));
process.env.SQLITE_FILE = path.join(dir, 'loop.db');
process.env.DEMO_CREDENTIALS_FILE = path.join(dir, 'creds.txt');

import { initDB, getDB } from '../db';
import { sendClockInReminders } from './clockReminder';

const db = () => getDB();
const U: Record<string, number> = {};
before(async () => {
  await initDB();
  await db()('hr_settings').where({ key: 'clock_in_reminder' }).update({ value: '09:00:00' });   // off by default
  for (const [k, role] of [['admin', 'admin'], ['in', 'employee'], ['away', 'employee'], ['late', 'employee'], ['mgr', 'manager']]) {
    const [id] = await db()('users').insert({ name: k, email: `${k}@remind.test`, password_hash: 'x', role }); U[k] = Number(id);
  }
  await db()('hr_attendance_punches').insert({ user_id: U.in, date: '2026-12-08', time: '08:50:00', entry_type: 'in' });
  await db()('hr_leave_requests').insert({ user_id: U.away, type: 'sick', start_date: '2026-12-08', end_date: '2026-12-08', days: 1, reason: 'x', status: 'approved' });
});
after(async () => { await db()?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

const notified = async () => (await db()('notifications').where('message', 'like', '%not clocked in yet%').pluck('user_id')).map(Number).sort();

test('only staff not clocked in and not on leave, on a working day, once', async () => {
  assert.equal(await sendClockInReminders(db(), { date: '2026-12-08', time: '08:30:00' }, false), 0);   // before 09:00
  assert.equal(await sendClockInReminders(db(), { date: '2026-12-12', time: '09:05:00' }, false), 0);   // Saturday
  assert.ok(await sendClockInReminders(db(), { date: '2026-12-08', time: '09:05:00' }, false) >= 2);
  const got = await notified();
  assert.ok(got.includes(U.late) && got.includes(U.mgr));
  assert.ok(!got.includes(U.in) && !got.includes(U.away) && !got.includes(U.admin));   // clocked in, on leave, admin
  assert.equal(await sendClockInReminders(db(), { date: '2026-12-08', time: '09:30:00' }, false), 0);   // already sent today
  await db()('hr_settings').where({ key: 'clock_in_reminder' }).update({ value: '' });
  assert.equal(await sendClockInReminders(db(), { date: '2026-12-09', time: '09:05:00' }, false), 0);   // switched off
});
