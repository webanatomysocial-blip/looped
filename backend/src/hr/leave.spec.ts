/// <reference types="node" />
// HR step 4, leave: requests, two-stage approval, balances, comp-off, adjustments, and their import. Synthetic data only.
// SQLite in a temp folder by default; with DB_CLIENT=mysql ONLY the isolated test database (127.0.0.1:3399, *_test), emptied first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const MYSQL = process.env.DB_CLIENT === 'mysql';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-leave-'));
if (!MYSQL) process.env.SQLITE_FILE = path.join(dir, 'loop.db');
process.env.JWT_SECRET = 'hr-leave-test-secret';
process.env.DEMO_CREDENTIALS_FILE = path.join(dir, 'creds.txt');

import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { initDB, getDB } from '../db';
import { listenLocal } from '../testServer';
import { officeNow, addDays } from './attendance';
import { accrual, draw, drawOrder, sandwichDays, importLeave } from './leave';

const db = () => getDB();
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const L = '/api/hr-leave';
const U: Record<string, number> = {};
let server: Server; let base = '';

async function mkUser(key: string, role: string) {
  const [id] = await db()('users').insert({ name: key, email: `${key}@leave.test`, password_hash: await bcrypt.hash('Secret-pass-1', 4), role });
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
  for (const [k, r] of [['admin', 'admin'], ['mgr', 'manager'], ['mgr2', 'manager'], ['emp', 'employee'], ['emp2', 'employee'], ['newbie', 'employee'], ['client', 'client']]) await mkUser(k, r);
  const app = express();
  app.use(express.json());
  app.use('/api/hr-attendance', (await import('./attendance')).default);
  app.use('/api/hr-leave', (await import('./leave')).default);
  for (const k of ['mgr', 'mgr2', 'emp', 'emp2']) await db()('hr_employee_profiles').insert({ user_id: U[k], joining_date: '2024-05-01', hr_manager_id: k.startsWith('emp') ? U.mgr : null });
  await db()('hr_employee_profiles').insert({ user_id: U.newbie, joining_date: addDays(officeNow().date, -40) });
  server = await listenLocal(app); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.close(); await db()?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

const zero = () => ({ sl: 2, cl: 1, pl: 0, lop: 3, co: 0, used_sl: 0, used_cl: 0, used_pl: 0, used_lop: 0, used_co: 0 });
const req = (who: string, body: object) => call(who, 'POST', L + '/requests', { type: 'personal', reason: 'synthetic', ...body });

test('rules: accrual, probation, draw order, LOP spill, sandwich days', () => {
  assert.deepEqual(accrual('2024-05-01', '2026-12-04'), { each: 4, lop: 6, onProbation: false });     // before 2026: months of this year
  assert.deepEqual(accrual('2026-03-10', '2026-12-04'), { each: 2, lop: 3, onProbation: false });     // 8 months in, 5 after probation
  assert.equal(accrual('2026-11-01', '2026-12-04').onProbation, true);
  assert.deepEqual(drawOrder('sick', false), ['sl', 'cl', 'pl', 'lop']); assert.deepEqual(drawOrder('personal', true), ['lop', 'pl', 'cl', 'sl']);
  const b = draw(zero(), 5, drawOrder('sick', false));
  assert.deepEqual([b.used_sl, b.used_cl, b.used_pl, b.used_lop], [2, 1, 0, 2]);
  assert.equal(draw(zero(), 1, drawOrder('comp_off', false)).used_lop, 0);   // comp-off never spills into LOP
  const weekday = (d: string) => ![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay());
  assert.deepEqual(sandwichDays(new Set(['2026-11-06', '2026-11-09']), weekday, 2026), ['2026-11-07', '2026-11-08']);
});

test('requesting: probation, weekends, half days, combined balance; approvers notified', async () => {
  assert.match((await req('newbie', { start_date: '2027-01-11', end_date: '2027-01-11' })).json.error, /probation/);
  assert.equal((await req('emp', { start_date: '2027-01-09', end_date: '2027-01-10' })).status, 400);                         // Sat–Sun
  assert.equal((await req('emp', { start_date: '2027-01-11', end_date: '2027-01-12', is_half_day: true })).status, 400);
  assert.match((await req('emp', { start_date: '2027-01-11', end_date: '2027-02-05' })).json.error, /combined balance/);      // 20 days > 4+4+4+6
  assert.equal((await req('emp', { start_date: '2027-01-11', end_date: '2027-01-11', reason: '' })).status, 400);
  const r = await req('emp', { start_date: '2027-01-11', end_date: '2027-01-13' });
  assert.equal(r.status, 201); assert.equal(r.json.days, 3);
  const note = (k: string) => db()('notifications').where({ user_id: U[k] }).where('message', 'like', '%personal leave%').first();
  assert.ok(await note('admin')); assert.ok(await note('mgr')); assert.equal(await note('mgr2'), undefined);
});

test('two stages: the reporting manager first, then an admin; final approval draws the balance', async () => {
  const id = (await call('emp', 'GET', L + '/requests')).json.find((l: any) => l.start_date === '2027-01-11').id;
  assert.equal((await call('mgr2', 'PUT', `${L}/requests/${id}/decision`, { status: 'approved' })).status, 403);   // not their report
  assert.equal((await call('emp', 'PUT', `${L}/requests/${id}/decision`, { status: 'approved' })).status, 403);
  assert.equal((await call('mgr', 'PUT', `${L}/requests/${id}/decision`, { status: 'approved' })).json.status, 'manager_approved');
  assert.equal((await call('mgr', 'PUT', `${L}/requests/${id}/decision`, { status: 'approved' })).status, 409);
  assert.equal((await call('admin', 'PUT', `${L}/requests/${id}/decision`, { status: 'approved' })).json.status, 'approved');
  assert.equal((await call('admin', 'PUT', `${L}/requests/${id}/decision`, { status: 'rejected' })).status, 409);
  const bal = await db()('hr_leave_balances').where({ user_id: U.emp, year: 2027 }).first();
  assert.equal(Number(bal.used_cl), 3);
  const view = (await call('emp', 'GET', L + '/balances?year=2027')).json[0];
  assert.equal(view.remaining_cl, 1);
  // A manager's own leave goes to an admin
  const m = await req('mgr2', { start_date: '2027-01-14', end_date: '2027-01-14' });
  assert.equal((await call('mgr', 'PUT', `${L}/requests/${m.json.id}/decision`, { status: 'approved' })).status, 403);
  assert.equal((await call('admin', 'PUT', `${L}/requests/${m.json.id}/decision`, { status: 'rejected' })).status, 200);
});

test('changing and deleting: own pending only; balances rebuilt afterwards', async () => {
  const id = (await call('emp', 'GET', L + '/requests')).json.find((l: any) => l.start_date === '2027-01-11').id;
  assert.equal((await call('emp', 'DELETE', `${L}/requests/${id}`)).status, 403);                     // already approved
  const p = await req('emp2', { start_date: '2027-01-18', end_date: '2027-01-18' });
  assert.equal((await call('emp2', 'PUT', `${L}/requests/${p.json.id}`, { end_date: '2027-01-19' })).status, 200);
  assert.equal(Number((await db()('hr_leave_requests').where({ id: p.json.id }).first()).days), 2);
  assert.equal((await call('emp', 'DELETE', `${L}/requests/${p.json.id}`)).status, 403);             // someone else's
  assert.equal((await call('mgr', 'DELETE', `${L}/requests/${id}`)).status, 200);
  assert.equal(Number((await db()('hr_leave_balances').where({ user_id: U.emp, year: 2027 }).first()).used_cl), 0);
});

test('expired pending requests are rejected automatically', async () => {
  const [id] = await db()('hr_leave_requests').insert({ user_id: U.emp2, type: 'sick', start_date: '2026-10-05', end_date: '2026-10-05', days: 1, reason: 'x', created_at: new Date(2026, 9, 1) });
  await call('emp2', 'GET', L + '/requests');
  const r = await db()('hr_leave_requests').where({ id }).first();
  assert.equal(r.status, 'rejected'); assert.equal(r.status_detail, 'auto_rejected_expired');
});

test('comp-off: granted by managers for employees, then usable only up to what was granted', async () => {
  assert.equal((await call('mgr', 'POST', L + '/comp-off', { user_id: U.mgr2, work_date: '2027-01-02' })).status, 403);
  assert.equal((await call('mgr', 'POST', L + '/comp-off', { user_id: U.emp2, work_date: '2027-01-02', days: 2 })).status, 400);
  assert.equal((await call('mgr', 'POST', L + '/comp-off', { user_id: U.emp2, work_date: '2027-01-02' })).status, 201);
  assert.match((await req('emp2', { type: 'comp_off', start_date: '2027-01-25', end_date: '2027-01-26' })).json.error, /comp-off/);
  assert.equal((await req('emp2', { type: 'comp_off', start_date: '2027-01-25', end_date: '2027-01-25' })).status, 201);
  assert.equal((await call('emp2', 'GET', L + '/comp-off')).json[0].granted_by_name, 'mgr');
});

test('month adjustments: admins only; the balance moves by the difference', async () => {
  const body = { user_id: U.emp, year: 2027, month: 1, sl_days: 1, lop_days: 2, notes: 'synthetic' };
  assert.equal((await call('mgr', 'POST', L + '/adjustments', body)).status, 403);
  assert.equal((await call('admin', 'POST', L + '/adjustments', body)).status, 200);
  assert.equal((await call('admin', 'POST', L + '/adjustments', { ...body, sl_days: 1.5 })).status, 200);
  assert.equal(Number((await db()('hr_leave_balances').where({ user_id: U.emp, year: 2027 }).first()).used_sl), 1.5);
  assert.equal((await call('mgr', 'GET', L + '/adjustments?year=2027')).json.length, 1);
});

test('approved leave yesterday lifts the forgot-to-clock-out block', async () => {
  await db()('hr_office_locations').insert({ name: 'Main Office', public_ip: '127.0.0.1', latitude: 17.45, longitude: 78.38 });
  const y = addDays(officeNow().date, -1);
  await db()('hr_attendance_punches').insert({ user_id: U.emp2, date: y, time: '09:30:00', entry_type: 'in' });
  assert.equal((await call('emp2', 'POST', '/api/hr-attendance/clock-in', {})).status, 409);
  await db()('hr_leave_requests').insert({ user_id: U.emp2, type: 'sick', start_date: y, end_date: y, days: 0.5, reason: 'x', status: 'approved' });
  assert.equal((await call('emp2', 'POST', '/api/hr-attendance/clock-in', {})).status, 200);
});

test('import: mapped people only, stored values kept, HRMS admin labelled, re-run updates', async () => {
  await db()('hr_legacy_id_map').insert({ legacy_id: 801, user_id: U.emp2, match_method: 'email' });
  const src = {
    leave_requests: [{ id: 5001, employee_id: 801, type: 'casual', start_date: '2026-08-03', end_date: '2026-08-03', days: '1.00', reason: 'r', status: 'approved', is_unpaid: 0, approved_by: 1, manager_approved_by: null, manager_id: 999 },
      { id: 5002, employee_id: 999, type: 'sick', start_date: '2026-08-04', end_date: '2026-08-04', days: '1.00', reason: 'r', status: 'pending', is_unpaid: 0, approved_by: null, manager_approved_by: null, manager_id: null }],
    leave_balances: [{ id: 4001, employee_id: 801, year: 2026, quarter: 1, sl: '2.00', cl: '2.00', pl: '2.00', lop: '3.00', used_cl: '1.50' }],
    comp_off_grants: [{ id: 3001, employee_id: 801, work_date: '2026-08-01', days: '1.00', reason: null, granted_by: 1 }],
    leave_month_adjustments: [{ id: 2001, employee_id: 801, year: 2026, month: 8, lop_days: '1.00', sl_days: 0, cl_days: 0, pl_days: 0, notes: null, created_by: 999 }],
  };
  assert.deepEqual(await importLeave(db(), src), { requests: 1, balances: 1, comp_off: 1, adjustments: 1, skipped_unmapped: 1 });
  await importLeave(db(), src);
  assert.equal((await db()('hr_leave_requests').where({ legacy_id: 5001 })).length, 1);
  const l = (await call('emp2', 'GET', L + '/requests')).json.find((x: any) => x.legacy_id === 5001);
  assert.equal(l.type, 'casual'); assert.equal(l.approved_by_name, 'Admin (HRMS)'); assert.equal(l.manager_id, null);
  assert.equal(Number((await db()('hr_leave_balances').where({ legacy_id: 4001 }).first()).used_cl), 1.5);
  const adj = await db()('hr_leave_adjustments').where({ legacy_id: 2001 }).first();
  assert.equal(adj.created_by, null); assert.equal(adj.created_by_label, null);   // an unknown actor stays unknown
});
