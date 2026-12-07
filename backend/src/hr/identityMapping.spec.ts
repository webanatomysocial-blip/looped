/// <reference types="node" />
// HRMS → Loop identity mapping on SYNTHETIC data only. SQLite by default (temporary file); with DB_CLIENT=mysql it runs
// ONLY against the isolated test database (127.0.0.1:3399, name ending _test), which it empties first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const MYSQL = process.env.DB_CLIENT === 'mysql';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-map-'));
if (!MYSQL) process.env.SQLITE_FILE = path.join(dir, 'loop.db');
process.env.JWT_SECRET = 'hr-map-test-secret';
process.env.DEMO_CREDENTIALS_FILE = path.join(dir, 'creds.txt');

import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { initDB, getDB } from '../db';
import { previewMapping, confirmMapping, createPlaceholder, recreateFormerEmployee, renderMappingReport, HrmsSource, MappingError } from './identityMapping';
import { HR_PLACEHOLDER_ROLE } from './schema';
import { SYNTHETIC_SOURCE } from './syntheticSource';
import { STAFF_ROLES } from '../assistant/identityStore';
import { canUsePage } from '../services/access';
import { listEmployeeLinking } from '../assistant/employeeLinking';
import { listenLocal } from '../testServer';

const db = () => getDB();
const U: Record<string, number> = {};
let server: Server; let base = '';

const SOURCE = SYNTHETIC_SOURCE;

async function mkUser(key: string, name: string, email: string, role: string) {
  const [id] = await db()('users').insert({ name, email, password_hash: await bcrypt.hash('Secret-pass-1', 4), role });
  U[key] = Number(id);
}
const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { if (e instanceof MappingError) return e.code; throw e; } };
const call = async (method: string, url: string, body?: object, token?: string) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) as any };
};
const tokenFor = async (id: number) => {
  const u = await db()('users').where({ id }).first();
  return jwt.sign({ id, role: u.role, email: u.email, name: u.name, tv: Number(u.token_version ?? 0) }, process.env.JWT_SECRET!, { algorithm: 'HS256' });
};

before(async () => {
  if (MYSQL) {
    const host = process.env.DB_HOST, port = Number(process.env.DB_PORT), name = process.env.DB_NAME || '';
    if (host !== '127.0.0.1' || port !== 3399 || !/_test$/.test(name)) throw new Error('refused: not the isolated MySQL test database');
    const c = await require('mysql2/promise').createConnection({ host, port, user: process.env.DB_USER, password: process.env.DB_PASS, database: name });
    await c.query('SET FOREIGN_KEY_CHECKS=0');
    for (const t of (await c.query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'"))[0]) await c.query('DROP TABLE IF EXISTS `' + Object.values(t)[0] + '`');
    for (const t of (await c.query('SHOW TRIGGERS'))[0]) await c.query('DROP TRIGGER IF EXISTS `' + t.Trigger + '`');
    await c.query('SET FOREIGN_KEY_CHECKS=1'); await c.end();
  }
  await initDB();
  await mkUser('admin', 'Map Admin', 'map-admin@loop.test', 'admin');
  await mkUser('asha', 'Asha Rao', 'asha@co.test', 'employee');
  await mkUser('ravi', 'Ravi Kumar', 'ravi.kumar@gmail.test', 'employee');
  await mkUser('priya', 'Priya Shah', 'priya@co.test', 'manager');
  await mkUser('neha', 'Neha Gupta', 'neha@co.test', 'employee');
  await mkUser('bob', 'Bob Client', 'bob@co.test', 'client');
  await mkUser('emp', 'Plain Employee', 'plain@loop.test', 'employee');
  const app = express(); app.use(express.json());
  app.use('/api/auth', (await import('../routes/auth')).default);
  app.use('/api/users', (await import('../routes/users')).default);
  server = await listenLocal(app); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.close(); await db()?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

test('preview suggests, flags conflicts and gaps, and writes nothing', async () => {
  const usersBefore = Number((await db()('users').count('* as n').first() as any).n);
  const rows = await previewMapping(db(), SOURCE);
  const st = Object.fromEntries(rows.map((r) => [r.legacy_id, r.status]));
  assert.deepEqual(st, {
    101: 'conflict',            // Asha suggested for two HRMS ids (101 and the second Asha 112)
    102: 'suggested',           // same name, different email: only a suggestion
    103: 'suggested',           // same email and name
    104: 'unmatched',           // missing in Loop
    105: 'conflict', 106: 'conflict', // shared HRMS email
    107: 'placeholder_needed', 108: 'no_action', 109: 'conflict', 110: 'placeholder_needed',
    111: 'unmatched',           // a Loop client is never suggested
    112: 'conflict', 113: 'placeholder_needed',
  });
  const r102 = rows.find((r) => r.legacy_id === 102)!;
  assert.deepEqual(r102.suggestions.map((s) => [s.user_id, s.reasons]), [[U.ravi, ['same name']]]);
  assert.deepEqual(rows.find((r) => r.legacy_id === 103)!.suggestions[0].reasons, ['same email', 'same name']);
  assert.equal(rows.find((r) => r.legacy_id === 110)!.hrms_state, 'orphan');
  assert.match(rows.find((r) => r.legacy_id === 109)!.issues.join(), /appears 2 times/);
  assert.equal(Number((await db()('hr_legacy_id_map').count('* as n').first() as any).n), 0, 'preview never maps');
  assert.equal(Number((await db()('users').count('* as n').first() as any).n), usersBefore, 'preview creates no users');
});

test('confirmation: explicit admin verification only; repeat is a no-op', async () => {
  assert.equal(await confirmMapping(db(), SOURCE, { legacyId: 103, userId: U.priya, method: 'email', verifiedBy: U.admin }), 'created');
  assert.equal(await confirmMapping(db(), SOURCE, { legacyId: 103, userId: U.priya, method: 'email', verifiedBy: U.admin }), 'unchanged');
  // Different emails for the same person: never by email, only manual with a note
  assert.equal(await code(confirmMapping(db(), SOURCE, { legacyId: 102, userId: U.ravi, method: 'email', verifiedBy: U.admin })), 'email_mismatch');
  assert.equal(await code(confirmMapping(db(), SOURCE, { legacyId: 102, userId: U.ravi, method: 'manual', verifiedBy: U.admin })), 'note_required');
  assert.equal(await confirmMapping(db(), SOURCE, { legacyId: 102, userId: U.ravi, method: 'manual', verifiedBy: U.admin, note: 'Confirmed with Ravi: personal Gmail used in Loop' }), 'created');
  assert.equal(await code(confirmMapping(db(), SOURCE, { legacyId: 101, userId: U.asha, method: 'email', verifiedBy: U.emp })), 'not_admin');
  const m = await db()('hr_legacy_id_map').where({ legacy_id: 103 }).first();
  assert.equal(Number(m.verified_by), U.admin); assert.ok(m.verified_at); assert.equal(m.match_method, 'email');
});

test('duplicate and conflicting mappings are refused', async () => {
  assert.equal(await code(confirmMapping(db(), SOURCE, { legacyId: 104, userId: U.priya, method: 'manual', verifiedBy: U.admin, note: 'trying a taken user' })), 'user_already_mapped');
  assert.equal(await code(confirmMapping(db(), SOURCE, { legacyId: 103, userId: U.asha, method: 'manual', verifiedBy: U.admin, note: 'remap attempt here' })), 'legacy_already_mapped');
  assert.equal(await code(confirmMapping(db(), SOURCE, { legacyId: 109, userId: U.emp, method: 'manual', verifiedBy: U.admin, note: 'duplicate legacy id' })), 'duplicate_legacy_id');
  assert.equal(await code(confirmMapping(db(), SOURCE, { legacyId: 111, userId: U.bob, method: 'email', verifiedBy: U.admin })), 'invalid_user');
  assert.equal(await code(confirmMapping(db(), SOURCE, { legacyId: 104, userId: 999999, method: 'manual', verifiedBy: U.admin, note: 'no such user here' })), 'invalid_user');
  assert.equal(await code(confirmMapping(db(), SOURCE, { legacyId: 999, userId: U.emp, method: 'manual', verifiedBy: U.admin, note: 'unknown legacy id' })), 'unknown_legacy_id');
  // The database itself refuses a second row even if the checks were bypassed
  await assert.rejects(db()('hr_legacy_id_map').insert({ legacy_id: 104, user_id: U.priya, match_method: 'manual' }));
  const rows = await previewMapping(db(), SOURCE);
  assert.equal(rows.find((r) => r.legacy_id === 103)!.status, 'mapped');
  assert.equal(rows.find((r) => r.legacy_id === 102)!.mapped_user_id, U.ravi);
});

test('placeholders: only for deleted employees with history; atomic and repeatable', async () => {
  assert.equal(await code(createPlaceholder(db(), SOURCE, { legacyId: 104, verifiedBy: U.admin })), 'employee_active');
  assert.equal(await code(createPlaceholder(db(), SOURCE, { legacyId: 108, verifiedBy: U.admin })), 'no_history');
  assert.equal(await code(createPlaceholder(db(), SOURCE, { legacyId: 103, verifiedBy: U.admin })), 'employee_active');
  assert.equal(await code(createPlaceholder(db(), SOURCE, { legacyId: 107, verifiedBy: U.emp })), 'not_admin');
  const a = await createPlaceholder(db(), SOURCE, { legacyId: 107, verifiedBy: U.admin, note: 'left 2025' });
  const b = await createPlaceholder(db(), SOURCE, { legacyId: 107, verifiedBy: U.admin });
  assert.deepEqual([a.result, b.result, b.userId], ['created', 'unchanged', a.userId]);
  const orphan = await createPlaceholder(db(), SOURCE, { legacyId: 110, verifiedBy: U.admin });
  U.ph = a.userId; U.orphan = orphan.userId;
  const u = await db()('users').where({ id: a.userId }).first();
  assert.equal(u.role, HR_PLACEHOLDER_ROLE);
  assert.match(u.name, /former employee, HRMS archive/);
  assert.match(u.email, /@placeholder\.invalid$/);
  assert.ok(!u.password_hash.startsWith('$2'), 'not a bcrypt hash');
  assert.equal(await bcrypt.compare('', u.password_hash), false);
  assert.equal(await bcrypt.compare(u.password_hash, u.password_hash), false);
  assert.match((await db()('users').where({ id: orphan.userId }).first()).name, /^HRMS employee #110 /);
  assert.ok(await db()('hr_employee_profiles').where({ user_id: a.userId }).first(), 'profile kept for history');
  assert.ok((await db()('users').where({ id: a.userId }).first()).deactivated_at, 'placeholder is a deactivated account');
  const map = await db()('hr_legacy_id_map').where({ legacy_id: 107 }).first();
  assert.equal(map.match_method, 'placeholder'); assert.ok(Boolean(map.is_placeholder));
});

test('interrupted placeholder creation leaves nothing behind; rerun completes once', async () => {
  const email = 'hrms-legacy-113@placeholder.invalid';
  if (MYSQL) await db().raw("CREATE TRIGGER hr_fail BEFORE INSERT ON hr_employee_profiles FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'simulated crash'");
  else await db().raw("CREATE TRIGGER hr_fail BEFORE INSERT ON hr_employee_profiles BEGIN SELECT RAISE(ABORT, 'simulated crash'); END");
  await assert.rejects(createPlaceholder(db(), SOURCE, { legacyId: 113, verifiedBy: U.admin }), /simulated crash/);
  await db().raw('DROP TRIGGER hr_fail');
  assert.equal(await db()('users').where({ email }).first(), undefined, 'no half-made user');
  assert.equal(await db()('hr_legacy_id_map').where({ legacy_id: 113 }).first(), undefined, 'no half-made mapping');
  const r1 = await createPlaceholder(db(), SOURCE, { legacyId: 113, verifiedBy: U.admin });
  const r2 = await createPlaceholder(db(), SOURCE, { legacyId: 113, verifiedBy: U.admin });
  assert.deepEqual([r1.result, r2.result], ['created', 'unchanged']);
  assert.equal(Number((await db()('users').where({ email }).count('* as n').first() as any).n), 1);
});

test('placeholders cannot log in, reset a password, use a token, or appear as staff', async () => {
  const ph = await db()('users').where({ id: U.ph }).first();
  const login = await call('POST', '/api/auth/login', { email: ph.email, password: 'anything-at-all' });
  assert.equal(login.status, 401);
  const realLogin = await call('POST', '/api/auth/login', { email: 'plain@loop.test', password: 'Secret-pass-1' });
  assert.equal(realLogin.status, 200, 'ordinary login unchanged');
  const forgot = await call('POST', '/api/auth/forgot-password', { email: ph.email });
  assert.equal(forgot.status, 200, 'same generic answer as for any address');
  assert.equal(Number((await db()('password_resets').where({ user_id: U.ph }).count('* as n').first() as any).n), 0, 'no reset link made, no email');
  // Even a correctly signed token for a placeholder is refused
  assert.equal((await call('GET', '/api/auth/me', undefined, await tokenFor(U.ph))).status, 401);
  assert.equal((await call('GET', '/api/auth/me', undefined, await tokenFor(U.emp))).status, 200, 'ordinary token unchanged');
  // Not listed as a user/assignee, not staff, no pages, no WhatsApp link list entry
  const list = await call('GET', '/api/users', undefined, await tokenFor(U.admin));
  assert.equal(list.status, 200);
  const ids = list.json.map((u: any) => Number(u.id));
  assert.ok(!ids.includes(U.ph) && !ids.includes(U.orphan), 'placeholders hidden from the user list');
  for (const k of ['admin', 'asha', 'ravi', 'priya', 'neha', 'bob', 'emp']) assert.ok(ids.includes(U[k]), `${k} still listed`);
  assert.ok(!STAFF_ROLES.includes(HR_PLACEHOLDER_ROLE));
  assert.equal(await canUsePage(db(), { id: U.ph, role: HR_PLACEHOLDER_ROLE } as any, '/dashboard'), false);
  assert.ok(!(await listEmployeeLinking(db())).some((r: any) => Number(r.id ?? r.user_id) === U.ph));
  assert.equal(await db()('assistant_identities').where({ user_id: U.ph }).first(), undefined, 'no WhatsApp identity');
});

test('real HRMS data stays disabled until the backups are verified', async () => {
  const real: HrmsSource = { ...SOURCE, origin: 'restored_backup' };
  assert.equal(await code(previewMapping(db(), real)), 'real_import_disabled');
  assert.equal(await code(confirmMapping(db(), real, { legacyId: 101, userId: U.asha, method: 'email', verifiedBy: U.admin })), 'real_import_disabled');
  assert.equal(await code(createPlaceholder(db(), real, { legacyId: 107, verifiedBy: U.admin })), 'real_import_disabled');
  if (process.env.HR_PRINT_REPORT) console.log('\n' + renderMappingReport(await previewMapping(db(), SOURCE)) + '\n');
});

test('recreating someone deleted from Loop: a named, deactivated employee who cannot log in; repeatable; refused when the email is in use', async () => {
  const src: HrmsSource = { origin: 'synthetic', employees: [
    { legacy_id: 900, name: 'Former Person ', email: 'Former.Person@Example.test', active: true, employee_code: 'E-900' },
    { legacy_id: 901, name: 'No Email', email: null, active: false },
  ], historyCounts: { 900: 12 } };
  const note = 'left the company; deleted from Loop, owner asked to recreate';
  assert.equal(await code(recreateFormerEmployee(db(), src, { legacyId: 900, verifiedBy: U.emp, note })), 'not_admin');
  assert.equal(await code(recreateFormerEmployee(db(), src, { legacyId: 900, verifiedBy: U.admin, note: 'short' })), 'note_required');
  assert.equal(await code(recreateFormerEmployee(db(), src, { legacyId: 901, verifiedBy: U.admin, note })), 'no_email');
  assert.equal(await code(recreateFormerEmployee(db(), src, { legacyId: 999, verifiedBy: U.admin, note })), 'unknown_legacy_id');
  const a = await recreateFormerEmployee(db(), src, { legacyId: 900, verifiedBy: U.admin, note });
  assert.equal(a.result, 'created');
  const u = await db()('users').where({ id: a.userId }).first();
  assert.equal(u.name, 'Former Person'); assert.equal(u.email, 'former.person@example.test'); assert.equal(u.role, 'employee');
  assert.ok(u.deactivated_at, 'deactivated'); assert.match(u.password_hash, /^!disabled:/);
  assert.equal(await bcrypt.compare('anything', u.password_hash).catch(() => false), false, 'no password works');
  const map = await db()('hr_legacy_id_map').where({ legacy_id: 900 }).first();
  assert.equal(Number(map.user_id), a.userId); assert.equal(map.match_method, 'manual'); assert.equal(Boolean(map.is_placeholder), false); assert.equal(map.note, note);
  assert.equal((await db()('hr_employee_profiles').where({ user_id: a.userId }).first()).employee_code, 'E-900');
  assert.deepEqual(await recreateFormerEmployee(db(), src, { legacyId: 900, verifiedBy: U.admin, note }), { userId: a.userId, result: 'unchanged' });
  // Someone whose email already has a Loop account is mapped to it, not recreated
  const src2: HrmsSource = { origin: 'synthetic', employees: [{ legacy_id: 902, name: 'Dup', email: u.email.toUpperCase(), active: true }], historyCounts: {} };
  assert.equal(await code(recreateFormerEmployee(db(), src2, { legacyId: 902, verifiedBy: U.admin, note })), 'email_in_use');
  // HRMS stores a blank employee code as '': several such people must not clash on the unique code
  const blanks: HrmsSource = { origin: 'synthetic', employees: [903, 904].map((id) => ({ legacy_id: id, name: `Blank ${id}`, email: `blank${id}@example.test`, active: false, employee_code: '' })), historyCounts: {} };
  for (const id of [903, 904]) assert.equal((await recreateFormerEmployee(db(), blanks, { legacyId: id, verifiedBy: U.admin, note })).result, 'created');
});
