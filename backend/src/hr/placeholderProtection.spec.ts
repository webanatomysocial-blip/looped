/// <reference types="node" />
// Placeholder protection across ordinary admin/manager APIs, and the admin-only HR identity routes. Synthetic data only.
// SQLite by default; with DB_CLIENT=mysql ONLY the isolated test database (127.0.0.1:3399, *_test), emptied first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const MYSQL = process.env.DB_CLIENT === 'mysql';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-guard-'));
if (!MYSQL) process.env.SQLITE_FILE = path.join(dir, 'loop.db');
process.env.JWT_SECRET = 'hr-guard-test-secret';
process.env.DEMO_CREDENTIALS_FILE = path.join(dir, 'creds.txt');
// The HR identity API is off by default; this suite switches on its development-only mode explicitly
process.env.NODE_ENV = 'test'; process.env.HR_IDENTITY_SANDBOX = '1';
const probeUploads = path.join(dir, 'uploads');

import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { initDB, getDB } from '../db';
import { placeholderGuard } from './placeholderGuard';
import { mappingReportCsv, REAL_IMPORT_ENABLED } from './identityMapping';
import { HR_PLACEHOLDER_ROLE } from './schema';
import { listenLocal } from '../testServer';

const db = () => getDB();
const U: Record<string, number> = {};
let server: Server; let base = '';

async function mkUser(key: string, name: string, email: string, role: string) {
  const [id] = await db()('users').insert({ name, email, password_hash: await bcrypt.hash('Secret-pass-1', 4), role });
  U[key] = Number(id);
}
const tok = async (key: string) => {
  const u = await db()('users').where({ id: U[key] }).first();
  return jwt.sign({ id: u.id, role: u.role, email: u.email, name: u.name, tv: Number(u.token_version ?? 0) }, process.env.JWT_SECRET!, { algorithm: 'HS256' });
};
const call = async (who: string | null, method: string, url: string, body?: object) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: 'Bearer ' + await tok(who) } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* csv */ }
  return { status: r.status, json, text, headers: r.headers };
};
const blocked = (r: { status: number; json: any }) => r.status === 403 && r.json?.code === 'HR_PLACEHOLDER';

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
  await mkUser('admin', 'Guard Admin', 'guard-admin@loop.test', 'admin');
  await mkUser('mgr', 'Guard Manager', 'guard-mgr@loop.test', 'manager');
  await mkUser('emp', 'Guard Employee', 'guard-emp@loop.test', 'employee');
  // The synthetic dataset's Loop side
  await mkUser('asha', 'Asha Rao', 'asha@co.test', 'employee');
  await mkUser('ravi', 'Ravi Kumar', 'ravi.kumar@gmail.test', 'employee');
  await mkUser('priya', 'Priya Shah', 'priya@co.test', 'manager');
  await mkUser('neha', 'Neha Gupta', 'neha@co.test', 'employee');
  await db()('users').where({ id: U.mgr }).update({ pod: 'A' });
  await db()('users').where({ id: U.emp }).update({ pod: 'A' });

  const app = express(); app.use(express.json());
  app.use('/api', placeholderGuard(getDB));
  app.use('/api/hr', (await import('./routes')).default);
  app.use('/api/auth', (await import('../routes/auth')).default);
  app.use('/api/users', (await import('../routes/users')).default);
  app.use('/api/tasks', (await import('../routes/tasks')).default);
  app.use('/api/projects', (await import('../routes/projects')).default);
  app.use('/api/internal-chat', (await import('../routes/internal-chat')).default);
  app.use('/api/calendar', (await import('../routes/calendar')).default);
  app.use('/api/assets', (await import('../routes/assets')).default);
  app.post('/api/probe', (_req, res) => { res.json({ reached: true }); });   // stands in for any other write route
  // Same pattern as the real upload routes (multer, then the guard), storing in this test's temp folder
  app.post('/api/probe-upload', (await import('multer')).default({ dest: probeUploads }).single('file'), placeholderGuard(getDB), (_req, res) => { res.json({ reached: true }); });
  server = await listenLocal(app); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // Placeholders exist only through the HR process
  const ph = await call('admin', 'POST', '/api/hr/identity/placeholder', { legacy_id: 107, note: 'left in 2025' });
  assert.equal(ph.status, 200, JSON.stringify(ph.json));
  U.ph = ph.json.userId;
});
after(async () => { server?.close(); await db()?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

test('admin cannot convert, re-role, re-password, re-permission, delete or reactivate a placeholder', async () => {
  const before = await db()('users').where({ id: U.ph }).first();
  for (const [method, url, body] of [
    ['PUT', `/api/users/${U.ph}`, { role: 'employee', password: 'Brand-new-pass-9' }],
    ['PUT', `/api/users/${U.ph}`, { name: 'Reactivated' }],
    ['PUT', `/api/users/${U.ph}/pages`, { pages: ['/dashboard', '/tasks'] }],
    ['POST', `/api/users/${U.ph}/revoke-sessions`, {}],
    ['DELETE', `/api/users/${U.ph}`, { confirm_name: before.name }],
  ] as const) {
    assert.ok(blocked(await call('admin', method, url, body)), `${method} ${url}`);
  }
  assert.ok(blocked(await call('mgr', 'PUT', `/api/users/${U.ph}`, { role: 'employee' })), 'manager too');
  const afterRow = await db()('users').where({ id: U.ph }).first();
  assert.deepEqual(afterRow, before, 'placeholder row untouched');
  assert.equal(await db()('user_page_permissions').where({ user_id: U.ph }).first(), undefined);
});

test('nobody can create a placeholder or turn an employee into one outside the HR process', async () => {
  assert.ok(blocked(await call('admin', 'POST', '/api/users', { name: 'Sneaky', email: 'sneaky@loop.test', password: 'Secret-pass-123', role: HR_PLACEHOLDER_ROLE })));
  assert.ok(blocked(await call('admin', 'PUT', `/api/users/${U.emp}`, { role: HR_PLACEHOLDER_ROLE })));
  assert.equal((await db()('users').where({ id: U.emp }).first()).role, 'employee');
  assert.equal(await db()('users').where({ email: 'sneaky@loop.test' }).first(), undefined);
});

test('a placeholder cannot be assigned work, added to projects/chats, or picked as manager, approver or WhatsApp link', async () => {
  const p = U.ph;
  for (const [url, body] of [
    ['/api/tasks', { title: 'x', project_id: 1, assigned_to: p }],
    ['/api/tasks', { title: 'x', project_id: 1, assignee_ids: [U.emp, p] }],
    ['/api/tasks', { title: 'x', project_id: 1, working_person_id: p }],
    ['/api/tasks', { title: 'x', project_id: 1, task_manager_id: p }],
    ['/api/projects', { name: 'x', member_ids: [p] }],
    ['/api/internal-chat', { name: 'x', member_ids: [String(p)] }],
    ['/api/calendar/recurring', { title: 'x', recurrence_type: 'daily', start_date: '2026-12-03', assigned_to: p }],
    ['/api/probe', { stage_assignees: [{ stage_idx: 0, user_id: p }] }],        // XLR8 stage assignment
    ['/api/probe', { approver_ids: [p] }],
    ['/api/probe', { recipient_ids: [p] }],                                    // email / notification recipients
    ['/api/probe', { loop_user_id: p, sender_key: 'whatsapp:+910000000000' }], // WhatsApp sender approval
    ['/api/probe', { user_id: String(p) }],
  ] as const) {
    assert.ok(blocked(await call('admin', 'POST', url, body)), `${url} ${JSON.stringify(body)}`);
  }
  assert.equal(await db()('task_assignees').where({ user_id: p }).first(), undefined);
  assert.equal(await db()('project_members').where({ user_id: p }).first(), undefined);
  // Same requests naming a real employee are not touched by the guard
  assert.equal((await call('admin', 'POST', '/api/probe', { stage_assignees: [{ stage_idx: 0, user_id: U.emp }], loop_user_id: U.emp })).status, 200);
});

test('normal employee administration still works', async () => {
  const r = await call('admin', 'PUT', `/api/users/${U.emp}`, { name: 'Guard Employee Renamed', password: 'Another-pass-77' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const row = await db()('users').where({ id: U.emp }).first();
  assert.equal(row.name, 'Guard Employee Renamed');
  assert.ok(await bcrypt.compare('Another-pass-77', row.password_hash));
  assert.equal((await call('mgr', 'PUT', `/api/users/${U.emp}`, { name: 'Guard Employee' })).status, 200, 'manager edits own pod employee');
  assert.equal((await call(null, 'POST', '/api/auth/login', { email: 'guard-emp@loop.test', password: 'Another-pass-77' })).status, 200);
  const created = await call('admin', 'POST', '/api/users', { name: 'New Starter', email: 'new.starter@loop.test', password: 'Secret-pass-123', role: 'employee' });
  assert.ok([200, 201].includes(created.status), JSON.stringify(created.json));
});

test('placeholders never appear in user, staff or by-role lists; they cannot log in', async () => {
  for (const url of ['/api/users', '/api/users/team', '/api/users/by-role/employee', `/api/users/by-role/${HR_PLACEHOLDER_ROLE}`]) {
    const r = await call('admin', 'GET', url);
    assert.equal(r.status, 200, url);
    assert.ok(!r.json.some((u: any) => Number(u.id) === U.ph), url);
  }
  assert.deepEqual((await call('admin', 'GET', `/api/users/by-role/${HR_PLACEHOLDER_ROLE}`)).json, []);
  const ph = await db()('users').where({ id: U.ph }).first();
  assert.equal((await call(null, 'POST', '/api/auth/login', { email: ph.email, password: 'whatever-1' })).status, 401);
  assert.equal((await call('ph', 'GET', '/api/auth/me')).status, 401);
});

test('HR identity routes: admin only', async () => {
  assert.equal((await call(null, 'GET', '/api/hr/identity/preview')).status, 401, 'no login');
  assert.equal((await call('ph', 'GET', '/api/hr/identity/preview')).status, 401, 'placeholder');
  assert.equal((await call('emp', 'GET', '/api/hr/identity/preview')).status, 403, 'employee');
  assert.equal((await call('mgr', 'GET', '/api/hr/identity/preview')).status, 403, 'manager');
  assert.equal((await call('mgr', 'POST', '/api/hr/identity/confirm', { legacy_id: 103, user_id: U.priya, method: 'email' })).status, 403);
  assert.equal((await call('emp', 'POST', '/api/hr/identity/placeholder', { legacy_id: 110 })).status, 403);
  assert.equal((await call('emp', 'GET', '/api/hr/identity/report.csv')).status, 403);
  const ok = await call('admin', 'GET', '/api/hr/identity/preview');
  assert.equal(ok.status, 200);
  assert.equal(ok.json.source, 'synthetic'); assert.equal(ok.json.real_import_enabled, false);
});

test('HR identity routes: every case shown; only explicit confirmations are recorded', async () => {
  const st = async () => Object.fromEntries((await call('admin', 'GET', '/api/hr/identity/preview')).json.rows.map((r: any) => [r.legacy_id, r]));
  let rows = await st();
  assert.equal(rows[103].status, 'suggested');          // suggestion only, not accepted
  assert.equal(rows[104].status, 'unmatched');          // missing Loop employee
  assert.equal(rows[105].status, 'conflict');           // duplicate email
  assert.match(rows[105].issues.join(), /email shared/);
  assert.equal(rows[109].status, 'conflict');           // duplicate HRMS employee id
  assert.equal(rows[107].status, 'mapped');             // deleted employee, placeholder made in before()
  assert.equal(rows[110].status, 'placeholder_needed'); // deleted employee
  assert.equal(rows[108].status, 'no_action');
  assert.equal(Number((await db()('hr_legacy_id_map').where({ is_placeholder: false }).count('* as n').first() as any).n), 0, 'no mapping until confirmed');

  const noNote = await call('admin', 'POST', '/api/hr/identity/confirm', { legacy_id: 102, user_id: U.ravi, method: 'manual' });
  assert.deepEqual([noNote.status, noNote.json.code], [400, 'note_required']);
  assert.equal((await call('admin', 'POST', '/api/hr/identity/confirm', { legacy_id: 102, user_id: U.ravi, method: 'manual', note: 'Checked with Ravi on 2 Dec' })).status, 200);
  assert.equal((await call('admin', 'POST', '/api/hr/identity/confirm', { legacy_id: 103, user_id: U.priya, method: 'email' })).status, 200);
  const clash = await call('admin', 'POST', '/api/hr/identity/confirm', { legacy_id: 104, user_id: U.priya, method: 'manual', note: 'conflicting mapping attempt' });
  assert.deepEqual([clash.status, clash.json.code], [409, 'user_already_mapped']);
  const toPh = await call('admin', 'POST', '/api/hr/identity/confirm', { legacy_id: 104, user_id: U.ph, method: 'manual', note: 'mapping onto a placeholder' });
  assert.deepEqual([toPh.status, toPh.json.code], [400, 'invalid_user'], 'placeholders are not Loop staff');

  rows = await st();
  assert.equal(rows[102].mapped_method, 'manual');
  assert.equal(rows[102].verified_by_name, 'Guard Admin');
  assert.ok(!Number.isNaN(Date.parse(String(rows[102].verified_at).replace(' ', 'T'))), `readable date: ${rows[102].verified_at}`);
  assert.equal(rows[102].mapping_note, 'Checked with Ravi on 2 Dec');

  const csv = await call('admin', 'GET', '/api/hr/identity/report.csv');
  assert.equal(csv.status, 200);
  assert.match(String(csv.headers.get('content-type')), /text\/csv/);
  assert.match(String(csv.headers.get('content-disposition')), /attachment; filename="hrms-identity-mapping-/);
  const lines = csv.text.trim().split('\n');
  assert.equal(lines[0].split(',')[5], 'status');
  assert.ok(lines.some((l) => l.startsWith('102,') && l.includes(',mapped,') && l.includes('Guard Admin')));
  assert.equal(lines.length, 1 + Object.keys(rows).length);
});

test('report export neutralises spreadsheet formulas', () => {
  const csv = mappingReportCsv([{ legacy_id: 1, name: '=HYPERLINK("x")', email: '+1@x', hrms_state: 'active', history_rows: 0, status: 'unmatched', mapped_user_id: null, mapped_method: null, verified_by_name: null, verified_at: null, mapping_note: 'a, "b"', suggestions: [], issues: [] }]);
  const line = csv.trim().split('\n')[1];
  assert.ok(line.includes(`"'=HYPERLINK(""x"")"`) && line.includes(`"'+1@x"`) && line.includes('"a, ""b"""'), line);
});

test('real import stays disabled; the HR identity API is off unless explicitly enabled for development', async () => {
  assert.equal(REAL_IMPORT_ENABLED, false);
  const prev = { NODE_ENV: process.env.NODE_ENV, HR_IDENTITY_SANDBOX: process.env.HR_IDENTITY_SANDBOX };
  const set = (v: { NODE_ENV?: string; HR_IDENTITY_SANDBOX?: string }) => {
    for (const k of ['NODE_ENV', 'HR_IDENTITY_SANDBOX'] as const) { if (v[k] === undefined) delete process.env[k]; else process.env[k] = v[k]; }
  };
  const mapsBefore = Number((await db()('hr_legacy_id_map').count('* as n').first() as any).n);
  const usersBefore = Number((await db()('users').count('* as n').first() as any).n);
  const off: [string, { NODE_ENV?: string; HR_IDENTITY_SANDBOX?: string }][] = [
    ['NODE_ENV missing, flag missing', {}],
    ['NODE_ENV missing, flag on', { HR_IDENTITY_SANDBOX: '1' }],
    ['production, flag missing', { NODE_ENV: 'production' }],
    ['production, flag on', { NODE_ENV: 'production', HR_IDENTITY_SANDBOX: '1' }],
    ['misconfigured NODE_ENV, flag on', { NODE_ENV: 'Production ', HR_IDENTITY_SANDBOX: '1' }],
    ['development, flag missing', { NODE_ENV: 'development' }],
    ['development, flag not exactly 1', { NODE_ENV: 'development', HR_IDENTITY_SANDBOX: 'true' }],
  ];
  try {
    for (const [label, env] of off) {
      set(env);
      for (const [method, url, body] of [
        ['GET', '/api/hr/identity/preview'], ['GET', '/api/hr/identity/candidates'], ['GET', '/api/hr/identity/report.csv'],
        ['POST', '/api/hr/identity/confirm', { legacy_id: 104, user_id: U.neha, method: 'manual', note: 'x' }],
        ['POST', '/api/hr/identity/placeholder', { legacy_id: 110 }],
      ] as [string, string, object?][]) {
        const r = await call('admin', method, url, body);
        assert.deepEqual([r.status, r.json?.code], [503, 'hr_identity_disabled'], `${label}: ${method} ${url}`);
      }
      assert.equal((await call(null, 'GET', '/api/hr/identity/preview')).status, 401, `${label}: login still checked first`);
    }
    assert.equal(Number((await db()('hr_legacy_id_map').count('* as n').first() as any).n), mapsBefore, 'nothing mapped while off');
    assert.equal(Number((await db()('users').count('* as n').first() as any).n), usersBefore, 'no placeholder created while off');
    set({ NODE_ENV: 'development', HR_IDENTITY_SANDBOX: '1' });
    const on = await call('admin', 'GET', '/api/hr/identity/preview');
    assert.equal(on.status, 200, 'explicit development mode');
    assert.equal(on.json.source, 'synthetic'); assert.equal(on.json.real_import_enabled, false);
  } finally { set(prev); }
});

test('anonymous callers learn nothing: they get the route 401, never the placeholder answer', async () => {
  for (const [method, url, body] of [
    ['PUT', `/api/users/${U.ph}`, { role: 'employee' }],
    ['POST', '/api/internal-chat', { name: 'x', member_ids: [U.ph] }],
  ] as const) {
    const r = await call(null, method, url, body);
    assert.equal(r.status, 401, url);
    assert.notEqual(r.json?.code, 'HR_PLACEHOLDER');
  }
  const forged = jwt.sign({ id: U.admin, role: 'admin' }, 'wrong-secret');
  const r = await fetch(`${base}/api/users/${U.ph}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + forged }, body: '{"role":"employee"}' });
  assert.equal(r.status, 401);
});

test('every way of writing a user id is caught: strings, decimals, JSON-array and comma strings, camelCase, deep nesting', async () => {
  const p = U.ph;
  for (const body of [
    { user_id: ` ${p} ` }, { user_id: `${p}.0` }, { member_ids: `[${U.emp},${p}]` }, { member_ids: `${U.emp}, ${p}` },
    { assigneeIds: [p] }, { userId: p }, { taskManagerId: String(p) }, { loopUserId: p },
    { data: { stages: [{ rows: [{ userId: p }] }] } }, { patch: [{ op: 'add', assignee_ids: [String(p)] }] },
    { role: ' HR_PLACEHOLDER ' },
  ]) {
    assert.ok(blocked(await call('admin', 'POST', '/api/probe', body)), JSON.stringify(body));
  }
  // Ordinary values under the same keys still pass
  for (const body of [{ user_id: ` ${U.emp} ` }, { assigneeIds: [U.emp, U.mgr] }, { member_ids: `[${U.emp}]` }, { note: `${p}` }, { project_id: p }]) {
    assert.equal((await call('admin', 'POST', '/api/probe', body)).status, 200, JSON.stringify(body));
  }
});

// Files go only to this test's temp folder: the real upload routes are checked for their wiring, never sent a file
const realUploads = path.join(__dirname, '../../uploads');
const countFiles = (d: string) => fs.existsSync(d) ? fs.readdirSync(d, { recursive: true } as any).length : 0;

test('multipart uploads: form fields naming a placeholder are refused after parsing, and the stored file is removed', async () => {
  const send = async (fields: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    fd.append('file', new Blob(['hello'], { type: 'text/plain' }), 'note.txt');
    const r = await fetch(base + '/api/probe-upload', { method: 'POST', headers: { Authorization: 'Bearer ' + await tok('admin') }, body: fd });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const realBefore = countFiles(realUploads);
  assert.ok(blocked(await send({ user_id: String(U.ph), caption: 'x' })), 'plain field');
  assert.ok(blocked(await send({ name: 'x', member_ids: `[${U.ph}]` })), 'JSON array in a form field');
  assert.ok(blocked(await send({ assigneeIds: `${U.emp},${U.ph}` })), 'comma list in a form field');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(countFiles(probeUploads), 0, 'refused uploads leave no file behind');
  assert.equal((await send({ name: 'Brief', user_id: String(U.emp) })).status, 200, 'ordinary upload is not touched by the guard');
  assert.equal(countFiles(probeUploads), 1, 'the ordinary upload is stored');
  assert.equal(countFiles(realUploads), realBefore, 'nothing written to the real uploads folder');
});

test('every signed-in upload route runs the guard after multer', async () => {
  const guardSrc = placeholderGuard(getDB).toString();
  const expected: [string, string, string][] = [
    ['assets', 'post', '/'], ['internal-chat', 'post', '/:chatId/upload'], ['internal-chat', 'post', '/:chatId/avatar'],
    ['messages', 'post', '/upload/:projectId'], ['contact-forms', 'post', '/forms/:formId/confirmation-attachment'],
    ['tasks', 'post', '/:id/deliverables/file'], ['users', 'post', '/me/avatar'],
  ];
  for (const [mod, method, p] of expected) {
    const router: any = (await import(`../routes/${mod}`)).default;
    const route = router.stack.map((l: any) => l.route).find((r: any) => r && r.path === p && r.methods?.[method]);
    assert.ok(route, `${mod} ${method.toUpperCase()} ${p} exists`);
    const names = route.stack.map((l: any) => (l.handle.toString() === guardSrc ? 'GUARD' : l.handle.name));
    const m = names.indexOf('multerMiddleware'), g = names.indexOf('GUARD');
    assert.ok(m >= 0 && g > m, `${mod} ${p}: guard after multer (${names.join(', ')})`);
  }
});

test('other content types cannot smuggle a placeholder: unparsed bodies reach routes as empty', async () => {
  const chat = await call('admin', 'POST', '/api/internal-chat', { name: 'Guard chat', member_ids: [U.emp] });
  const chatId = chat.json?.id ?? chat.json?.chat?.id;
  for (const type of ['text/plain', 'application/vnd.api+json', 'application/x-json']) {
    await fetch(`${base}/api/internal-chat/${chatId}/members`, { method: 'POST', headers: { 'Content-Type': type, Authorization: 'Bearer ' + await tok('admin') }, body: JSON.stringify({ user_id: U.ph }) });
  }
  assert.equal(await db()('internal_chat_members').where({ user_id: U.ph }).first(), undefined);
  // and form-encoded bodies are parsed and checked
  const r = await fetch(`${base}/api/internal-chat/${chatId}/members`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer ' + await tok('admin') }, body: `user_id=${U.ph}` });
  assert.equal(r.status, 403);
});

test('a password-reset link can never set a placeholder password', async () => {
  const crypto = await import('crypto');
  const token = crypto.randomBytes(32).toString('hex');
  await db()('password_resets').insert({ user_id: U.ph, token_hash: crypto.createHash('sha256').update(token).digest('hex'), expires_at: new Date(Date.now() + 3600_000) });
  const before = (await db()('users').where({ id: U.ph }).first()).password_hash;
  const r = await call(null, 'POST', '/api/auth/reset-password', { token, password: 'Taken-over-123' });
  assert.equal(r.status, 400);
  assert.equal((await db()('users').where({ id: U.ph }).first()).password_hash, before);
});
