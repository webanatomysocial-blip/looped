/// <reference types="node" />
// HR step 1: employees directory and HR profiles (HRMS data, Loop's rules). Synthetic data only.
// SQLite in a temp folder by default; with DB_CLIENT=mysql ONLY the isolated test database (127.0.0.1:3399, *_test), emptied first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const MYSQL = process.env.DB_CLIENT === 'mysql';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-emp-'));
if (!MYSQL) process.env.SQLITE_FILE = path.join(dir, 'loop.db');
process.env.JWT_SECRET = 'hr-emp-test-secret';
process.env.DEMO_CREDENTIALS_FILE = path.join(dir, 'creds.txt');
const TEST_KEY = Buffer.alloc(32, 7).toString('base64');   // test-only key
process.env.HR_DATA_KEY = TEST_KEY;

import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { initDB, getDB } from '../db';
import { placeholderGuard } from './placeholderGuard';
import { HR_PLACEHOLDER_ROLE, HR_SENSITIVE_FIELDS, ensureHrSchema } from './schema';
import { listenLocal } from '../testServer';
import { encryptSensitive, decryptSensitive } from './sensitive';
import { importProfiles } from './employees';

const db = () => getDB();
const U: Record<string, number> = {};
let server: Server; let base = '';

async function mkUser(key: string, role: string, extra: object = {}) {
  const [id] = await db()('users').insert({ name: key, email: `${key}@emp.test`, password_hash: await bcrypt.hash('Secret-pass-1', 4), role, ...extra });
  U[key] = Number(id);
}
const tok = async (key: string) => {
  const u = await db()('users').where({ id: U[key] }).first();
  return jwt.sign({ id: u.id, role: u.role, email: u.email, name: u.name, tv: Number(u.token_version ?? 0) }, process.env.JWT_SECRET!, { algorithm: 'HS256' });
};
const call = async (who: string | null, method: string, url: string, body?: object) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: 'Bearer ' + await tok(who) } : {}) }, body: body ? JSON.stringify(body) : undefined });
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
  await mkUser('admin', 'admin');
  await mkUser('mgr', 'manager');
  await mkUser('mgr2', 'manager');
  await mkUser('emp', 'employee');
  await mkUser('emp2', 'employee');
  await mkUser('client', 'client');
  await mkUser('ph', HR_PLACEHOLDER_ROLE, { deactivated_at: new Date() });
  await db()('hr_employee_profiles').insert([
    { user_id: U.emp, hr_manager_id: U.mgr, department: 'SEO', employee_code: 'E-1', sensitive_enc: encryptSensitive(U.emp, { pan: 'ABCDE1234F', bank_account_no: '111' }) },
    { user_id: U.emp2, hr_manager_id: U.mgr2, department: 'Ads', sensitive_enc: encryptSensitive(U.emp2, { pan: 'ZZZZZ9999Z' }) },
  ]);

  const app = express(); app.use(express.json());
  app.use('/api', placeholderGuard(getDB));
  app.use('/api/employees', (await import('./employees')).default);
  app.use('/api/users', (await import('../routes/users')).default);
  app.use('/api/auth', (await import('../routes/auth')).default);
  server = await listenLocal(app); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.close(); await db()?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

test('directory: staff only; employees see colleagues without sensitive fields, but all of their own', async () => {
  assert.equal((await call(null, 'GET', '/api/employees')).status, 401);
  assert.equal((await call('client', 'GET', '/api/employees')).status, 403, 'clients are not staff');
  const list = (await call('emp2', 'GET', '/api/employees')).json as any[];
  const names = list.map((e) => e.name);
  assert.ok(names.includes('emp') && names.includes('admin') && !names.includes('client') && !names.includes('ph'), names.join());
  const other = list.find((e) => e.name === 'emp');
  for (const f of HR_SENSITIVE_FIELDS) assert.ok(!(f in other), `colleague's ${f} hidden`);
  assert.equal(other.department, 'SEO'); assert.equal(other.manager_name, 'mgr'); assert.equal(other.employee_code, 'E-1');
  assert.ok(!('password_hash' in other) && !('monthly_salary' in other) && !('sensitive_enc' in other));
  assert.equal(list.find((e) => e.name === 'emp2').pan, 'ZZZZZ9999Z', 'own PAN visible');
  assert.equal((await call('emp2', 'GET', `/api/employees/${U.emp}`)).json.pan, undefined);
  assert.equal((await call('admin', 'GET', `/api/employees/${U.emp}`)).json.pan, 'ABCDE1234F', 'admin sees PAN');
  assert.equal((await call('mgr', 'GET', `/api/employees/${U.emp}`)).json.pan, '••••••234F', 'a manager sees only the last 4');
});

test('former employees: only admins and managers list them; placeholders appear there, never in the active list', async () => {
  assert.equal((await call('emp', 'GET', '/api/employees?status=inactive')).status, 403);
  assert.equal((await call('emp', 'GET', '/api/employees?status=all')).status, 403);
  assert.equal((await call('emp', 'GET', `/api/employees/${U.ph}`)).status, 404);
  const inactive = (await call('mgr', 'GET', '/api/employees?status=inactive')).json as any[];
  assert.deepEqual(inactive.map((e) => e.name), ['ph']);
  assert.equal(inactive[0].active, false);
  assert.equal((await call('admin', 'GET', '/api/employees?status=bogus')).status, 400);
});

test("editing (Loop's rule): admins edit anyone; managers edit employees only; employees nobody, themselves included", async () => {
  assert.equal((await call('emp', 'PUT', `/api/employees/${U.emp}`, { department: 'Hacked' })).status, 403);
  assert.equal((await call('mgr', 'PUT', `/api/employees/${U.mgr2}`, { department: 'Hacked' })).status, 403, 'not another manager');
  assert.equal((await call('mgr', 'PUT', `/api/employees/${U.admin}`, { department: 'Hacked' })).status, 403, 'not an admin');
  assert.equal((await call('mgr', 'PUT', `/api/employees/${U.emp2}`, { grade: 'L1' })).status, 200, 'any employee, not only direct reports');
  const ok = await call('mgr', 'PUT', `/api/employees/${U.emp}`, { department: 'Content', grade: 'L2', dob: '', joining_date: '2024-05-01', bank_details_verified: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const row = await db()('hr_employee_profiles').where({ user_id: U.emp }).first();
  assert.equal(row.department, 'Content'); assert.equal(row.grade, 'L2'); assert.equal(Boolean(row.bank_details_verified), true);
  assert.equal(decryptSensitive(U.emp, row.sensitive_enc).pan, 'ABCDE1234F', 'fields not sent are untouched');
  assert.equal((await call('admin', 'PUT', `/api/employees/${U.emp2}`, { work_location: 'Hyderabad' })).status, 200);
  assert.equal((await call('admin', 'PUT', `/api/employees/${U.ph}`, { department: 'x' })).status, 404, 'placeholders are history only');
  assert.equal((await call('admin', 'PUT', `/api/employees/${U.client}`, { department: 'x' })).status, 404, 'clients have no HR profile');
});

test('validation: dates, duplicate employee ID, reporting manager must be an active admin or manager', async () => {
  assert.equal((await call('admin', 'PUT', `/api/employees/${U.emp2}`, { dob: '12/05/1990' })).status, 400);
  assert.equal((await call('admin', 'PUT', `/api/employees/${U.emp2}`, { employee_code: 'E-1' })).status, 409);
  assert.equal((await call('admin', 'PUT', `/api/employees/${U.emp2}`, { hr_manager_id: U.emp })).status, 400, 'an employee is not a manager');
  assert.equal((await call('admin', 'PUT', `/api/employees/${U.emp2}`, { hr_manager_id: U.emp2 })).status, 400, 'not themself');
  assert.equal((await call('admin', 'PUT', `/api/employees/${U.emp2}`, {})).status, 400, 'nothing to update');
  assert.equal((await call('admin', 'PUT', `/api/employees/${U.emp2}`, { hr_manager_id: U.mgr })).status, 200);
});

test('adding: managers create employees only (never admins) and can then fill in that new hire\'s profile', async () => {
  assert.equal((await call('mgr', 'POST', '/api/users', { name: 'Sneaky', email: 'sneaky@emp.test', password: 'Secret-pass-123', role: 'admin' })).status, 403);
  const c = await call('mgr', 'POST', '/api/users', { name: 'New Hire', email: 'new@emp.test', password: 'Secret-pass-123', role: 'employee' });
  assert.equal(c.status, 201);
  const p = await call('mgr', 'PUT', `/api/employees/${c.json.id}`, { hr_manager_id: U.mgr, department: 'SEO' });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.equal(p.json.joining_date && String(p.json.joining_date).slice(0, 10), new Date().toISOString().slice(0, 10), 'HRMS default: joining date today');
  assert.equal((await call('mgr2', 'PUT', `/api/employees/${c.json.id}`, { grade: 'x' })).status, 200, 'any manager may manage employees');
});

test('deactivation: admin only; signs them out, blocks login and reset, hides them from staff lists; reactivation restores', async () => {
  assert.equal((await call('mgr', 'POST', `/api/users/${U.emp2}/deactivate`)).status, 403);
  const oldToken = await tok('emp2');
  assert.equal((await call('admin', 'POST', `/api/users/${U.emp2}/deactivate`)).status, 200);
  const r = await fetch(base + '/api/employees', { headers: { Authorization: 'Bearer ' + oldToken } });
  assert.equal(r.status, 401, 'existing session rejected');
  const login = await call(null, 'POST', '/api/auth/login', { email: 'emp2@emp.test', password: 'Secret-pass-1' });
  assert.equal(login.status, 403); assert.equal(login.json.code, 'ACCOUNT_DEACTIVATED');
  assert.ok(!(await call('admin', 'GET', '/api/employees')).json.some((e: any) => e.id === U.emp2));
  assert.ok((await call('admin', 'GET', '/api/employees?status=inactive')).json.some((e: any) => e.id === U.emp2));
  assert.ok(!(await call('admin', 'GET', '/api/users')).json.some((e: any) => e.id === U.emp2), 'not in pickers');
  assert.ok(await db()('hr_employee_profiles').where({ user_id: U.emp2 }).first(), 'HR history kept');
  assert.equal((await call('admin', 'POST', `/api/users/${U.admin}/deactivate`)).status, 400, 'not yourself');
  assert.equal((await call('admin', 'POST', `/api/users/${U.emp2}/reactivate`)).status, 200);
  assert.equal((await call(null, 'POST', '/api/auth/login', { email: 'emp2@emp.test', password: 'Secret-pass-1' })).status, 200);
});

test('a profile table from an earlier build gains the new columns without losing rows', async () => {
  await db().schema.alterTable('hr_employee_profiles', (t) => { t.dropColumn('work_location'); });
  await ensureHrSchema(db());
  const cols = Object.keys(await db()('hr_employee_profiles').columnInfo());
  assert.ok(cols.includes('work_location'));
  assert.equal(decryptSensitive(U.emp, (await db()('hr_employee_profiles').where({ user_id: U.emp }).first()).sensitive_enc).pan, 'ABCDE1234F');
});

test('sensitive fields: encrypted at rest, bound to the person, never in the audit log, never cached', async () => {
  const put = await call('admin', 'PUT', `/api/employees/${U.emp}`, { pan: 'QWERT5678Y', bank_account_no: '9988776655', dob: '1990-05-12', address: '1 Main St' });
  assert.equal(put.status, 200); assert.equal(put.json.pan, 'QWERT5678Y'); assert.equal(put.json.dob, '1990-05-12');
  assert.equal(put.json.sensitive_enc, undefined, 'ciphertext never leaves the server');
  const raw = await db()('hr_employee_profiles').where({ user_id: U.emp }).first();
  const dump = JSON.stringify(raw);
  for (const v of ['QWERT5678Y', '9988776655', '1990-05-12', '1 Main St', 'ABCDE1234F']) assert.ok(!dump.includes(v), `${v} not stored in plain text`);
  assert.match(raw.sensitive_enc, /^v1\./);
  // A blob copied onto someone else's row does not decrypt
  assert.throws(() => decryptSensitive(U.emp2, raw.sensitive_enc));
  const logs = JSON.stringify(await db()('audit_log').select());
  assert.ok(!logs.includes('QWERT5678Y') && !logs.includes('9988776655'), 'audit log holds field names only');
  assert.ok(logs.includes('bank_account_no'), 'which fields changed is audited');
  const r = await fetch(base + '/api/employees', { headers: { Authorization: 'Bearer ' + await tok('admin') } });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal((await call('admin', 'PUT', `/api/employees/${U.emp}`, { dob: '12-05-1990' })).status, 400);
});

test('missing or wrong key: 503, and nothing is overwritten', async () => {
  const before = (await db()('hr_employee_profiles').where({ user_id: U.emp }).first()).sensitive_enc;
  try {
    for (const k of ['', Buffer.alloc(16, 1).toString('base64'), Buffer.alloc(32, 9).toString('base64'), process.env.JWT_SECRET!]) {
      process.env.HR_DATA_KEY = k;
      assert.equal((await call('admin', 'GET', `/api/employees/${U.emp}`)).status, 503, `read with key "${k.slice(0, 6)}"`);
      assert.equal((await call('admin', 'PUT', `/api/employees/${U.emp}`, { pan: 'OVERWRITE1' })).status, 503);
    }
    assert.equal((await db()('hr_employee_profiles').where({ user_id: U.emp }).first()).sensitive_enc, before, 'stored data unchanged');
    // Employees viewing colleagues never need the key: no sensitive fields are decrypted for them
    process.env.HR_DATA_KEY = '';
    assert.equal((await call('emp2', 'GET', `/api/employees/${U.emp}`)).status, 200);
  } finally { process.env.HR_DATA_KEY = TEST_KEY; }
  assert.equal((await call('admin', 'GET', `/api/employees/${U.emp}`)).json.pan, 'QWERT5678Y');
});

test('import: HRMS user fields fill mapped profiles; personal fields merged encrypted; blanks never overwrite', async () => {
  const fresh = (await db()('users').insert({ name: 'Imported', email: 'imported@emp.test', password_hash: 'x', role: 'employee' }))[0];
  await db()('hr_legacy_id_map').insert([{ legacy_id: 1101, user_id: fresh, match_method: 'email' }, { legacy_id: 1102, user_id: U.mgr, match_method: 'email' }]);
  await db()('hr_employee_profiles').insert({ user_id: fresh, work_location: 'Hyderabad', sensitive_enc: encryptSensitive(Number(fresh), { phone: '900', uan: 'U-1' }) });
  const rows = [{ id: 1101, msil_id: 'MS-77', department: 'SEO', position: 'Analyst', work_location: '', joining_date: '2025-02-03', manager_id: 1102, bank_details_verified: 1,
    pan: 'ABCDE1234F', phone: '', dob: '1995-06-07 00:00:00' }, { id: 1199, department: 'gone' }];
  assert.deepEqual(await importProfiles(db(), rows), { profiles: 1, skipped_unmapped: 1, manager_unmapped: 0, code_conflicts: [] });
  const p = await db()('hr_employee_profiles').where({ user_id: fresh }).first();
  assert.equal(p.employee_code, 'MS-77'); assert.equal(p.designation, 'Analyst'); assert.equal(p.work_location, 'Hyderabad');
  assert.equal(String(p.joining_date).slice(0, 10) === '2025-02-03' || new Date(p.joining_date).getFullYear() === 2025, true);
  assert.equal(p.hr_manager_id, U.mgr); assert.ok(p.bank_details_verified);
  assert.ok(!String(p.sensitive_enc).includes('ABCDE'));
  assert.deepEqual(decryptSensitive(Number(fresh), p.sensitive_enc), { phone: '900', uan: 'U-1', pan: 'ABCDE1234F', dob: '1995-06-07' });
});

// Profile setup: self-fill only empty fields, strict formats, completion list
test('profile setup: a person fills in and corrects their own details, never job fields; formats checked', async () => {
  const before = (await call('emp', 'GET', '/api/employees/me/completion')).json;
  assert.equal(before.complete, false);
  assert.ok(before.missing.some((m: any) => m.key === 'avatar') && before.missing.some((m: any) => m.key === 'doc:PAN card (front)'));
  assert.ok(!before.missing.some((m: any) => m.key === 'pan'), 'PAN already on file');
  assert.equal((await call('emp', 'PUT', '/api/employees/me/profile', { aadhaar: '1234' })).status, 400, 'bad Aadhaar refused');
  assert.equal((await call('emp', 'PUT', '/api/employees/me/profile', { bank_ifsc: 'HDFC1234567' })).status, 400, 'bad IFSC refused');
  await db()('hr_employee_profiles').where({ user_id: U.emp }).update({ bank_details_verified: true });
  const jobBefore = (await db()('hr_employee_profiles').where({ user_id: U.emp }).first()).employee_code;
  await call('emp', 'PUT', '/api/employees/me/profile', { address: '1 Test Street' });
  assert.ok((await db()('hr_employee_profiles').where({ user_id: U.emp }).first()).bank_details_verified, 'other edits leave the bank check alone');
  const r = await call('emp', 'PUT', '/api/employees/me/profile', { pan: 'QQQQQ1111Q', aadhaar: '2345 6789 0123', bank_ifsc: 'hdfc0001234', employee_code: 'HACK', bank_details_verified: true });
  assert.equal(r.status, 200);
  const row = await db()('hr_employee_profiles').where({ user_id: U.emp }).first();
  const s = decryptSensitive(U.emp, row.sensitive_enc);
  const panBefore = 'QQQQQ1111Q';
  assert.equal(s.pan, panBefore, 'the person can correct a value already on file');
  assert.equal(s.address, '1 Test Street', 'fields not sent stay as they were');
  assert.equal(row.employee_code, jobBefore, 'job fields are never changed here');
  assert.ok(!row.bank_details_verified, 'changed bank details need checking again');
  assert.equal((await call('emp', 'PUT', '/api/employees/me/profile', { pan: '' })).status, 400, 'required details cannot be emptied');
  assert.equal((await call('emp', 'PUT', '/api/employees/me/profile', { address: '' })).status, 200, 'optional ones can');
  assert.equal(s.aadhaar, '234567890123'); assert.equal(s.bank_ifsc, 'HDFC0001234');
  // A manager's form sending back masked values never overwrites the real ones
  await call('mgr', 'PUT', `/api/employees/${U.emp}`, { pan: '••••••5678Y', department: 'SEO' });
  assert.equal(decryptSensitive(U.emp, (await db()('hr_employee_profiles').where({ user_id: U.emp }).first()).sensitive_enc).pan, panBefore);
});

test('profile setup overview: admins only, one row per active staff member with what is missing', async () => {
  assert.equal((await call('mgr', 'GET', '/api/employees/setup-overview')).status, 403);
  assert.equal((await call('emp', 'GET', '/api/employees/setup-overview')).status, 403);
  const rows = (await call('admin', 'GET', '/api/employees/setup-overview')).json as any[];
  const emp = rows.find((r) => r.name === 'emp');
  assert.ok(emp && Array.isArray(emp.missing) && Array.isArray(emp.docs) && typeof emp.total === 'number');
  assert.ok(!rows.some((r) => r.name === 'client' || r.name === 'ph'), 'no clients or deactivated people');
  assert.ok(!('sensitive_enc' in emp) && !('pan' in emp), 'no ID numbers in the overview');
});
