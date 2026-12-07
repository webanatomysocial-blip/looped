/// <reference types="node" />
// HR step 2, masters: holidays, working-day overrides, office network, settings, and their import. Synthetic data only.
// SQLite in a temp folder by default; with DB_CLIENT=mysql ONLY the isolated test database (127.0.0.1:3399, *_test), emptied first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const MYSQL = process.env.DB_CLIENT === 'mysql';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-masters-'));
if (!MYSQL) process.env.SQLITE_FILE = path.join(dir, 'loop.db');
process.env.JWT_SECRET = 'hr-masters-test-secret';
process.env.DEMO_CREDENTIALS_FILE = path.join(dir, 'creds.txt');
const SYNC_SECRET = 'test-office-sync-secret';

import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { initDB, getDB } from '../db';
import { listenLocal } from '../testServer';
import { workingDayChecker, getHrSetting, importMasters, officeSyncAgent } from './masters';

const db = () => getDB();
const U: Record<string, number> = {};
let server: Server; let base = '';

async function mkUser(key: string, role: string) {
  const [id] = await db()('users').insert({ name: key, email: `${key}@masters.test`, password_hash: await bcrypt.hash('Secret-pass-1', 4), role });
  U[key] = Number(id);
}
const tok = async (key: string) => {
  const u = await db()('users').where({ id: U[key] }).first();
  return jwt.sign({ id: u.id, role: u.role, email: u.email, name: u.name, tv: Number(u.token_version ?? 0) }, process.env.JWT_SECRET!, { algorithm: 'HS256' });
};
const call = async (who: string | null, method: string, url: string, body?: object, headers: Record<string, string> = {}) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...headers, ...(who ? { Authorization: 'Bearer ' + await tok(who) } : {}) }, body: body ? JSON.stringify(body) : undefined });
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
  for (const [k, r] of [['admin', 'admin'], ['mgr', 'manager'], ['emp', 'employee'], ['client', 'client']]) await mkUser(k, r);
  const app = express();
  app.post('/api/hr-masters/office/sync-agent', express.raw({ type: '*/*', limit: '4kb' }), officeSyncAgent);   // as in server.ts
  app.use(express.json());
  app.use('/api/hr-masters', (await import('./masters')).default);
  server = await listenLocal(app); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.close(); await db()?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

test("settings start with HRMS's own values", async () => {
  assert.equal(await getHrSetting(db(), 'late_threshold'), '09:15:00');
  assert.equal(await getHrSetting(db(), 'half_day_hours'), '4.0');
  assert.equal(await getHrSetting(db(), 'auto_clock_out'), '21:00:00');
});

test('holidays: all staff read; admins and managers add, edit and delete; inputs validated', async () => {
  assert.equal((await call(null, 'GET', '/api/hr-masters/holidays')).status, 401);
  assert.equal((await call('client', 'GET', '/api/hr-masters/holidays')).status, 403);
  assert.equal((await call('emp', 'POST', '/api/hr-masters/holidays', { name: 'x', date: '2027-01-01' })).status, 403);
  const c = await call('mgr', 'POST', '/api/hr-masters/holidays', { name: 'New Year', date: '2027-01-01' });
  assert.equal(c.status, 201);
  assert.equal((await call('admin', 'POST', '/api/hr-masters/holidays', { name: 'Diwali', date: '2027-10-29', type: 'company', description: 'Office closed' })).status, 201);
  for (const bad of [{ date: '2027-01-02' }, { name: 'x', date: '01/02/2027' }, { name: 'x', date: '2027-01-02', type: 'festival' }]) {
    assert.equal((await call('admin', 'POST', '/api/hr-masters/holidays', bad)).status, 400, JSON.stringify(bad));
  }
  const list = (await call('emp', 'GET', '/api/hr-masters/holidays')).json;
  assert.deepEqual(list.map((h: any) => [h.name, h.date, h.type]), [['New Year', '2027-01-01', 'public'], ['Diwali', '2027-10-29', 'company']]);
  assert.equal((await call('emp', 'PUT', `/api/hr-masters/holidays/${c.json.id}`, { name: 'x' })).status, 403);
  assert.equal((await call('mgr', 'PUT', `/api/hr-masters/holidays/${c.json.id}`, { type: 'optional' })).status, 200);
  assert.equal((await db()('hr_holidays').where({ id: c.json.id }).first()).type, 'optional');
  assert.equal((await call('mgr', 'PUT', '/api/hr-masters/holidays/99999', { name: 'x' })).status, 404);
  assert.equal((await call('emp', 'DELETE', `/api/hr-masters/holidays/${c.json.id}`)).status, 403);
  assert.equal((await call('admin', 'DELETE', `/api/hr-masters/holidays/${c.json.id}`)).status, 200);
  assert.equal((await call('admin', 'DELETE', `/api/hr-masters/holidays/${c.json.id}`)).status, 404);
});

test('working-day overrides: saving a date again updates its reason; managers only', async () => {
  assert.equal((await call('emp', 'POST', '/api/hr-masters/working-days', { date: '2027-03-06' })).status, 403);
  assert.equal((await call('mgr', 'POST', '/api/hr-masters/working-days', { date: '2027-03-06', reason: 'swap' })).status, 200);
  assert.equal((await call('admin', 'POST', '/api/hr-masters/working-days', { date: '2027-03-06', reason: 'swap for Holi' })).status, 200);
  const rows = (await call('emp', 'GET', '/api/hr-masters/working-days')).json;
  assert.equal(rows.length, 1); assert.equal(rows[0].reason, 'swap for Holi'); assert.equal(rows[0].created_by, U.mgr);
  assert.equal((await call('admin', 'POST', '/api/hr-masters/working-days', { date: 'Saturday' })).status, 400);
});

test("working-day rule: weekends off unless overridden, holidays off (HRMS's rule)", async () => {
  await db()('hr_holidays').insert({ name: 'Republic Day', date: '2027-01-26', type: 'public' });
  const isWorking = await workingDayChecker(db(), '2027-01-01', '2027-12-31');
  assert.equal(isWorking('2027-01-25'), true, 'Monday');
  assert.equal(isWorking('2027-01-26'), false, 'holiday on a Tuesday');
  assert.equal(isWorking('2027-01-30'), false, 'Saturday');
  assert.equal(isWorking('2027-01-31'), false, 'Sunday');
  assert.equal(isWorking('2027-03-06'), true, 'Saturday marked as a working day');
});

test('office network: managers see status and sync from the office; employees cannot', async () => {
  assert.equal((await call('emp', 'GET', '/api/hr-masters/office')).status, 403);
  assert.equal((await call('emp', 'POST', '/api/hr-masters/office/sync')).status, 403);
  assert.equal((await call('admin', 'GET', '/api/hr-masters/office')).json.status, 'stale', 'no office yet');
  const s1 = await call('mgr', 'POST', '/api/hr-masters/office/sync', undefined, { 'X-Forwarded-For': '198.51.100.99, 203.0.113.7' });
  assert.equal(s1.status, 200); assert.equal(s1.json.current_ip, '203.0.113.7'); assert.equal(s1.json.ip_changed, true); assert.equal(s1.json.sync_source, 'manager_manual');
  const s2 = await call('admin', 'POST', '/api/hr-masters/office/sync', undefined, { 'X-Forwarded-For': '203.0.113.7' });
  assert.equal(s2.json.ip_changed, false);
  const st = (await call('admin', 'GET', '/api/hr-masters/office')).json;
  assert.equal(st.status, 'healthy'); assert.equal(st.current_ip, '203.0.113.7'); assert.equal(st.last_sync_by, 'admin');
  assert.deepEqual(st.recent_syncs.map((r: any) => r.performed_by), ['admin', 'mgr']);
  assert.equal(Number((await db()('hr_office_locations').count("* as n").first() as any).n), 1, 'one office, updated in place');
});

test('heartbeat agent: signed raw body accepted; missing secret, bad signature or old timestamp refused', async () => {
  const body = '{"agent":"office\\/pc-1"}';   // PHP json_encode escapes "/": the exact bytes are what is signed
  const send = (ts: string, sig: string, b = body) => fetch(base + '/api/hr-masters/office/sync-agent', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Office-Sync-Timestamp': ts, 'X-Office-Sync-Signature': sig, 'X-Forwarded-For': '198.51.100.9' }, body: b });
  const now = String(Math.floor(Date.now() / 1000));
  const sign = (ts: string, b = body) => crypto.createHmac('sha256', SYNC_SECRET).update(ts + b).digest('hex');
  delete process.env.OFFICE_SYNC_SECRET;
  assert.equal((await send(now, sign(now))).status, 401, 'no secret configured');
  process.env.OFFICE_SYNC_SECRET = SYNC_SECRET;
  try {
    assert.equal((await send(now, 'f'.repeat(64))).status, 401, 'wrong signature');
    assert.equal((await send(now, sign(now), '{"agent":"other"}')).status, 401, 'body changed after signing');
    const old = String(Math.floor(Date.now() / 1000) - 300);
    assert.equal((await send(old, sign(old))).status, 401, 'replayed old request');
    const ok = await send(now, sign(now));
    assert.equal(ok.status, 200);
    const j: any = await ok.json();
    assert.equal(j.sync_source, 'cron_agent'); assert.equal(j.current_ip, '198.51.100.9');
  } finally { delete process.env.OFFICE_SYNC_SECRET; }
  assert.equal((await call('admin', 'GET', '/api/hr-masters/office')).json.recent_syncs[0].performed_by, 'Heartbeat Agent');
});

test('import: idempotent by HRMS id, users through the identity map, Loop rows for the same date adopted', async () => {
  await db()('hr_legacy_id_map').insert({ legacy_id: 501, user_id: U.mgr, match_method: 'email' });
  await db()('hr_working_day_overrides').insert({ date: '2026-11-07', reason: 'entered in Loop' });
  const src = {
    holidays: [{ id: 25, name: 'New Year', date: new Date(2026, 0, 1), type: 'public', description: '' },
      { id: 38, name: 'Office Holiday', date: '2026-10-19', type: 'company', description: 'Company holiday' }],
    working_day_overrides: [{ id: 1, date: '2026-11-07', reason: 'Worked for Diwali', created_by: 501 }, { id: 2, date: '2026-11-14', reason: null, created_by: 999 }],
    office_locations: [{ id: 1, name: 'Main Office', public_ip: '192.0.2.10', latitude: '17.45032800', longitude: '78.38740000', radius_meters: 200, is_active: 1, last_sync_at: '2026-09-23 09:10:20', sync_source: 'manager_manual' }],
    attendance_rules: [{ id: 1, rule_key: 'late_threshold', rule_value: '09:30:00', description: 'Late after' }],
  };
  const snap = async () => ({
    h: await db()('hr_holidays').whereNotNull('legacy_id').orderBy('legacy_id').select('legacy_id', 'name', 'type'),
    w: await db()('hr_working_day_overrides').orderBy('date').select('date', 'reason', 'created_by', 'legacy_id'),
    o: (await db()('hr_office_locations').where({ legacy_id: 1 }).select('public_ip', 'radius_meters')),
  });
  assert.deepEqual(await importMasters(db(), src), { holidays: 2, working_day_overrides: 2, office_locations: 1, settings: 1 });
  const first = await snap();
  await importMasters(db(), src);
  assert.deepEqual(await snap(), first, 'a second run changes nothing');
  assert.deepEqual(first.h.map((h: any) => h.name), ['New Year', 'Office Holiday']);
  const ny = await db()('hr_holidays').where({ legacy_id: 25 }).first();
  assert.equal(String(ny.date).slice(0, 10) === '2026-01-01' || (ny.date instanceof Date && ny.date.getDate() === 1), true, 'a Date from mysql2 keeps its calendar day');
  const w = first.w.filter((r: any) => r.legacy_id != null);
  assert.equal(w.length, 2);
  assert.equal((await db()('hr_working_day_overrides').where({ legacy_id: 1 }).first()).reason, 'Worked for Diwali', 'Loop row for the same date adopted');
  assert.equal((await db()('hr_working_day_overrides').where({ legacy_id: 1 }).first()).created_by, U.mgr, 'HRMS user resolved through the identity map');
  assert.equal((await db()('hr_working_day_overrides').where({ legacy_id: 2 }).first()).created_by, null, 'unmapped HRMS user stays empty');
  assert.equal(Number((await db()('hr_working_day_overrides').where({ date: '2026-11-07' }).count("* as n").first() as any).n), 1);
  assert.equal(await getHrSetting(db(), 'late_threshold'), '09:30:00');
  assert.equal(Number(first.o[0].radius_meters), 200);
});
