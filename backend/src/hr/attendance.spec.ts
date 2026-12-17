/// <reference types="node" />
// HR step 3, attendance: clock in/out, day rule, corrections, work from home, and their import. Synthetic data only.
// SQLite in a temp folder by default; with DB_CLIENT=mysql ONLY the isolated test database (127.0.0.1:3399, *_test), emptied first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const MYSQL = process.env.DB_CLIENT === 'mysql';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-attendance-'));
if (!MYSQL) process.env.SQLITE_FILE = path.join(dir, 'loop.db');
process.env.JWT_SECRET = 'hr-attendance-test-secret';
process.env.DEMO_CREDENTIALS_FILE = path.join(dir, 'creds.txt');

import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { initDB, getDB } from '../db';
import { listenLocal } from '../testServer';
import { summarise, officeNow, addDays, inCidr, importAttendance, repairLateDays } from './attendance';
import { clientIp } from './masters';

const db = () => getDB();
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const A = '/api/hr-attendance';
const U: Record<string, number> = {};
let server: Server; let base = '';

async function mkUser(key: string, role: string) {
  const [id] = await db()('users').insert({ name: key, email: `${key}@attendance.test`, password_hash: await bcrypt.hash('Secret-pass-1', 4), role });
  U[key] = Number(id);
}
const tok = async (key: string) => {
  const u = await db()('users').where({ id: U[key] }).first();
  return jwt.sign({ id: u.id, role: u.role, email: u.email, name: u.name, tv: Number(u.token_version ?? 0) }, process.env.JWT_SECRET!, { algorithm: 'HS256' });
};
const call = async (who: string | null, method: string, url: string, body?: object, headers: Record<string, string> = {}) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'User-Agent': DESKTOP, ...headers, ...(who ? { Authorization: 'Bearer ' + await tok(who) } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

before(async () => {
  if (MYSQL) {
    const host = process.env.DB_HOST, port = Number(process.env.DB_PORT), name = process.env.DB_NAME || '';
    if (host !== '127.0.0.1' || port !== 3399 || !/_test$/.test(name)) throw new Error('refused: not the isolated MySQL test database');
    const c = await require('mysql2/promise').createConnection({ host, port, user: process.env.DB_USER, password: process.env.DB_PASS, database: name });
    await c.query('SET FOREIGN_KEY_CHECKS=0');
    for (const t of (await c.query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'"))[0]) await c.query('DROP TABLE IF EXISTS `' + Object.values(t)[0] + '`');
    await c.query('SET FOREIGN_KEY_CHECKS=1'); await c.end();
  }
  await initDB();
  for (const [k, r] of [['admin', 'admin'], ['mgr', 'manager'], ['mgr2', 'manager'], ['emp', 'employee'], ['emp2', 'employee'], ['remote', 'employee'], ['client', 'client']]) await mkUser(k, r);
  const app = express();
  app.use(express.json());
  app.use('/api/hr-attendance', (await import('./attendance')).default);
  server = await listenLocal(app); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.close(); await db()?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

const rules = { lateAfter: '09:15:00', halfDayHours: 4, capOut: '21:00:00' };
const P = (...pairs: string[]) => pairs.map((t, i) => ({ entry_type: i % 2 ? 'out' : 'in', time: t }));

test('day rule: HRMS statuses, late minute, 21:00 cap, open session', () => {
  assert.equal(summarise(P('09:15:59', '18:30:00'), rules).status, 'present');
  assert.equal(summarise(P('09:16:00', '18:30:00'), rules).status, 'late');
  assert.equal(summarise(P('09:00:00', '15:00:00'), rules).status, 'half_day');      // 6 h
  assert.equal(summarise(P('09:00:00', '12:00:00'), rules).status, 'absent');        // 3 h, finished
  assert.equal(summarise(P('09:30:00'), rules).status, 'late');                      // still in: late kept
  const capped = summarise(P('12:00:00', '23:30:00'), rules);
  assert.equal(capped.last_clock_out, '21:00:00'); assert.equal(capped.total_working_hours, 9);
  assert.equal(summarise(P('09:00:00', '13:00:00', '14:00:00', '18:00:00'), rules).total_working_hours, 8);
});

test('client IP: a forged X-Forwarded-For entry is ignored; CIDR match', () => {
  const req = (peer: string, xff?: string) => ({ socket: { remoteAddress: peer }, headers: xff ? { 'x-forwarded-for': xff } : {} }) as any;
  assert.equal(clientIp(req('127.0.0.1', '1.2.3.4, 203.0.113.9')), '203.0.113.9');   // the proxy's own entry
  assert.equal(clientIp(req('198.51.100.7', '203.0.113.9')), '198.51.100.7');         // not via a local proxy: header ignored
  assert.ok(inCidr('203.0.113.77', '203.0.113.0/24')); assert.ok(!inCidr('203.0.114.1', '203.0.113.0/24')); assert.ok(!inCidr('::1', '0.0.0.0/0'));
});

test('clock in/out: refused without an office, from mobile, twice; office IP works and builds the day', async () => {
  let r = await call('emp', 'POST', A + '/clock-in', {});
  assert.equal(r.status, 403); assert.match(r.json.error, /not configured/);
  await db()('hr_office_locations').insert({ name: 'Main Office', public_ip: '127.0.0.1', latitude: 17.45, longitude: 78.38 });
  r = await call('emp', 'POST', A + '/clock-in', {}, { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)' });
  assert.equal(r.status, 403); assert.match(r.json.error, /mobile/);
  r = await call('emp', 'POST', A + '/clock-in', {});
  assert.equal(r.status, 200); assert.equal(r.json.verification_method, 'office_ip');
  assert.equal((await call('emp', 'POST', A + '/clock-in', {})).status, 409);
  assert.equal((await call('emp', 'GET', A + '/today')).json.clocked_in, true);
  r = await call('emp', 'POST', A + '/clock-out', {});
  assert.equal(r.status, 200);
  assert.equal((await call('emp', 'POST', A + '/clock-out', {})).status, 409);
  const punches = await db()('hr_attendance_punches').where({ user_id: U.emp }).orderBy('id');
  assert.deepEqual(punches.map((p: any) => p.entry_type), ['in', 'out']); assert.equal(punches[0].session_id, punches[1].session_id);
  assert.ok(await db()('hr_attendance_daily').where({ user_id: U.emp, date: officeNow().date }).first());
});

test('forgot to clock out yesterday does not block clock-in; a correction rewrites that day', async () => {
  const y = addDays(officeNow().date, -1);
  await db()('hr_attendance_punches').insert({ user_id: U.emp2, date: y, time: '09:40:00', entry_type: 'in' });
  let r = await call('emp2', 'POST', A + '/clock-in', {});
  assert.equal(r.status, 200, 'no longer blocked by yesterday');
  r = await call('emp2', 'POST', A + '/corrections', { date: y, first_clock_in: '09:40', last_clock_out: '18:40', reason: 'forgot' });
  assert.equal(r.status, 201); assert.equal(r.json.total_working_hours, 9);
  assert.equal((await call('emp2', 'POST', A + '/corrections', { date: y })).status, 409);              // one pending per date
  assert.equal((await call('emp2', 'POST', A + '/corrections', { date: addDays(officeNow().date, 2) })).status, 400);   // future
  assert.equal((await call('emp', 'PUT', A + '/corrections/' + r.json.id, { status: 'approved' })).status, 403);   // employees cannot decide
  assert.equal((await call('mgr', 'PUT', A + '/corrections/' + r.json.id, { status: 'approved' })).status, 200);
  assert.equal((await call('mgr', 'PUT', A + '/corrections/' + r.json.id, { status: 'rejected' })).status, 409);   // decided once
  const day = await db()('hr_attendance_daily').where({ user_id: U.emp2, date: y }).first();
  assert.equal(day.status, 'present'); assert.equal(day.last_clock_out, '18:40:00');
  assert.deepEqual((await db()('hr_attendance_punches').where({ user_id: U.emp2, date: y }).orderBy('id')).map((p: any) => p.entry_type), ['in', 'out']);
  assert.ok(await db()('notifications').where({ user_id: U.emp2 }).first());
});

test('managers decide only for employees (Loop rule); admins for anyone', async () => {
  const r = await call('mgr2', 'POST', A + '/corrections', { date: addDays(officeNow().date, -3) });
  assert.equal((await call('mgr', 'PUT', A + '/corrections/' + r.json.id, { status: 'approved' })).status, 403);
  assert.equal((await call('admin', 'PUT', A + '/corrections/' + r.json.id, { status: 'rejected' })).status, 200);
  const d = { user_id: U.admin, date: '2026-11-02', status: 'present', first_clock_in: '09:00', last_clock_out: '18:00', total_working_hours: 9 };
  assert.equal((await call('mgr', 'PUT', A + '/days', d)).status, 403);
  assert.equal((await call('mgr', 'PUT', A + '/days', { ...d, user_id: U.emp })).status, 200);
  assert.equal((await db()('hr_attendance_punches').where({ user_id: U.emp, date: '2026-11-02' })).length, 2);
});

test('who sees which days: employees their own, managers everyone but admins', async () => {
  await db()('hr_attendance_daily').insert({ user_id: U.admin, date: '2026-11-03', status: 'present' });
  const mine = (await call('emp2', 'GET', A + '/days')).json;
  assert.ok(mine.length && mine.every((d: any) => d.user_id === U.emp2));
  const all = (await call('mgr', 'GET', A + '/days')).json;
  assert.ok(all.some((d: any) => d.user_id === U.emp) && !all.some((d: any) => d.user_id === U.admin));
  assert.equal((await call('client', 'GET', A + '/days')).status, 403);
});

test('work from home: weekends refused, overlap refused, approval pre-fills days and exempts clock-in from the office check', async () => {
  assert.equal((await call('remote', 'POST', A + '/wfh', { start_date: '2026-11-07', end_date: '2026-11-08' })).status, 400);   // Sat–Sun
  const today = officeNow().date;
  const r = await call('remote', 'POST', A + '/wfh', { start_date: addDays(today, -6), end_date: addDays(today, 6), reason: 'synthetic' });
  assert.equal(r.status, 201);
  assert.equal((await call('remote', 'POST', A + '/wfh', { start_date: today, end_date: today })).status, 409);
  await db()('hr_office_locations').update({ public_ip: '198.51.100.1' });   // the test client is no longer "in the office"
  assert.equal((await call('remote', 'POST', A + '/clock-in', {})).status, 403);
  assert.equal((await call('mgr', 'PUT', A + '/wfh/' + r.json.id, { status: 'approved' })).status, 200);
  assert.equal((await db()('hr_attendance_daily').where({ user_id: U.remote })).length, r.json.days);
  const c = await call('remote', 'POST', A + '/clock-in', {});
  assert.equal(c.status, 200); assert.equal(c.json.verification_method, 'wfh');
  assert.equal((await call('remote', 'DELETE', A + '/wfh/' + r.json.id)).status, 403);   // no longer pending
  await db()('hr_office_locations').update({ public_ip: '127.0.0.1' });
});

test('import: mapped people only, stored values kept, HRMS admin labelled, re-run updates', async () => {
  await db()('hr_legacy_id_map').insert({ legacy_id: 701, user_id: U.emp2, match_method: 'email' });
  const src = {
    attendance: [{ id: 9001, employee_id: 701, date: new Date(2026, 9, 5), time: '09:01:00', entry_type: 'in', session_id: 's1' },
      { id: 9002, employee_id: 999, date: '2026-10-05', time: '09:00:00', entry_type: 'in' }],
    daily_attendance_summary: [{ id: 8001, employee_id: 701, date: '2026-10-05', status: 'on_leave', first_clock_in: '09:01:00', last_clock_out: null, total_working_hours: '7.50' }],
    attendance_regularisations: [{ id: 7001, employee_id: 701, date: '2026-10-06', reason: 'r', first_clock_in: '09:00:00', last_clock_out: '18:00:00', total_working_hours: '9.00', status: 'approved' }],
    wfh_requests: [{ id: 6001, employee_id: 701, start_date: '2026-10-07', end_date: '2026-10-08', days: 2, reason: null, status: 'approved', approved_by: 1 }],
  };
  assert.deepEqual(await importAttendance(db(), src), { punches: 1, days: 1, corrections: 1, wfh: 1, skipped_unmapped: 1 });
  await importAttendance(db(), src);
  assert.equal((await db()('hr_attendance_punches').where({ legacy_id: 9001 })).length, 1);
  const day = await db()('hr_attendance_daily').where({ legacy_id: 8001 }).first();
  assert.equal(day.status, 'on_leave'); assert.equal(Number(day.total_working_hours), 7.5);   // never recomputed
  const w = (await call('emp2', 'GET', A + '/wfh')).json.find((x: any) => x.legacy_id === 6001);
  assert.equal(w.approved_by, null); assert.equal(w.approved_by_name, 'Admin (HRMS)');
});

test('late is decided by the earliest clock-in, whatever order the punches were saved in', async () => {
  // saved out of order: the 09:05 in was added after the 10:00 one
  assert.equal(summarise([{ entry_type: 'in', time: '10:00:00' }, { entry_type: 'out', time: '18:30:00' }, { entry_type: 'in', time: '09:05:00' }, { entry_type: 'out', time: '09:55:00' }], rules).status, 'present');
  // stored rows wrongly marked late are re-decided; a truly late day stays late
  await db()('hr_attendance_daily').insert([
    { user_id: U.remote, date: '2026-10-05', status: 'late', first_clock_in: '09:10:00', last_clock_out: '18:30:00', total_working_hours: 9 },
    { user_id: U.remote, date: '2026-10-06', status: 'late', first_clock_in: '10:00:00', last_clock_out: '18:30:00', total_working_hours: 8.5 },
    { user_id: U.remote, date: '2026-10-07', status: 'late', first_clock_in: '10:00:00', last_clock_out: '18:30:00', total_working_hours: 8.5 },
  ]);
  await db()('hr_attendance_punches').insert({ user_id: U.remote, date: '2026-10-07', time: '09:02:00', entry_type: 'in' });
  assert.equal(await repairLateDays(db()), 2);
  const st = Object.fromEntries((await db()('hr_attendance_daily').where({ user_id: U.remote }).whereBetween('date', ['2026-10-05', '2026-10-07']).select('date', 'status')).map((r: any) => [String(r.date).slice(0, 10), r.status]));
  assert.deepEqual(st, { '2026-10-05': 'present', '2026-10-06': 'late', '2026-10-07': 'present' });
  assert.equal(await repairLateDays(db()), 0);
});
