/// <reference types="node" />
// HR step 6, self-service: encrypted documents and receipts, expenses, help desk, announcements, archives, import. Synthetic data only.
// SQLite in a temp folder by default; with DB_CLIENT=mysql ONLY the isolated test database (127.0.0.1:3399, *_test), emptied first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const MYSQL = process.env.DB_CLIENT === 'mysql';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-self-'));
if (!MYSQL) process.env.SQLITE_FILE = path.join(dir, 'loop.db');
process.env.JWT_SECRET = 'hr-self-test-secret';
process.env.HR_FILES_DIR = path.join(dir, 'hr-files');
process.env.HR_DATA_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.DEMO_CREDENTIALS_FILE = path.join(dir, 'creds.txt');

import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { initDB, getDB } from '../db';
import { listenLocal } from '../testServer';
import { importSelfService } from './selfService';

const db = () => getDB();
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const S = '/api/hr-self';
const U: Record<string, number> = {};
let server: Server; let base = '';

async function mkUser(key: string, role: string) {
  const [id] = await db()('users').insert({ name: key, email: `${key}@self.test`, password_hash: await bcrypt.hash('Secret-pass-1', 4), role });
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
  app.use('/api/hr-self', (await import('./selfService')).default);
  server = await listenLocal(app); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.close(); await db()?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

const send = async (who: string, url: string, fields: Record<string, string>, file?: [string, string]) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (file) fd.append('file', new Blob([file[1]]), file[0]);
  const r = await fetch(base + url, { method: 'POST', headers: { Authorization: 'Bearer ' + await tok(who) }, body: fd });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const download = async (who: string, url: string) => { const r = await fetch(base + url, { headers: { Authorization: 'Bearer ' + await tok(who) } }); return { status: r.status, text: await r.text(), r }; };
const filesDir = () => process.env.HR_FILES_DIR!;
const SECRET = 'PAN ABCDE1234F synthetic';

test('documents: stored encrypted outside /uploads, downloaded only by the owner and people who manage them', async () => {
  assert.equal((await send('emp', S + '/documents', { document_type: 'ID' }, ['id.exe', 'x'])).status, 400);
  const up = await send('emp', S + '/documents', { document_type: 'PAN card' }, ['pan.pdf', SECRET]);
  assert.equal(up.status, 201); assert.equal(up.json.status, 'pending'); assert.equal(up.json.category, 'personal');
  const files = fs.readdirSync(filesDir());
  assert.equal(files.length, 1); assert.ok(!fs.readFileSync(path.join(filesDir(), files[0])).toString('latin1').includes('ABCDE1234F'), 'encrypted at rest');
  const own = await download('emp', `${S}/documents/${up.json.id}/file`);
  assert.equal(own.text, SECRET); assert.match(own.r.headers.get('content-disposition')!, /attachment/); assert.equal(own.r.headers.get('cache-control'), 'no-store');
  assert.equal((await download('mgr', `${S}/documents/${up.json.id}/file`)).status, 200);
  assert.equal((await download('emp2', `${S}/documents/${up.json.id}/file`)).status, 404);
  assert.equal((await download('client', `${S}/documents/${up.json.id}/file`)).status, 403);
  assert.ok(!(await call('emp2', 'GET', S + '/documents')).json.length);
});

test('documents: managers upload for employees only, an admin verifies; verified ones locked for the owner', async () => {
  assert.equal((await send('mgr', S + '/documents', { document_type: 'Offer', user_id: String(U.mgr2) }, ['o.pdf', 'x'])).status, 403);
  const up = await send('mgr', S + '/documents', { document_type: 'Offer letter', user_id: String(U.emp2) }, ['o.pdf', 'x']);
  assert.equal(up.json.status, 'pending', 'a manager upload waits for an admin'); assert.equal(up.json.category, 'employment');
  assert.ok(await getDB()('notifications').where({ user_id: U.admin }).where('message', 'like', '%uploaded "Offer letter"%').first(), 'admins are told');
  assert.equal((await call('admin', 'PUT', `${S}/documents/${up.json.id}`, { status: 'verified' })).status, 200);
  assert.equal((await call('emp2', 'DELETE', `${S}/documents/${up.json.id}`)).status, 403);
  const mine = (await call('emp', 'GET', S + '/documents')).json[0];
  assert.equal((await call('emp', 'PUT', `${S}/documents/${mine.id}`, { status: 'verified' })).status, 403);
  assert.equal((await call('mgr', 'PUT', `${S}/documents/${mine.id}`, { status: 'verified' })).status, 200);
  const before = fs.readdirSync(filesDir()).length;
  assert.equal((await call('admin', 'DELETE', `${S}/documents/${mine.id}`)).status, 200);
  assert.equal(fs.readdirSync(filesDir()).length, before - 1, 'the file goes with the record');
});

test('documents: no key, no upload (nothing stored, nothing overwritten)', async () => {
  const key = process.env.HR_DATA_KEY; delete process.env.HR_DATA_KEY;
  try { assert.equal((await send('emp', S + '/documents', { document_type: 'x' }, ['a.pdf', 'x'])).status, 503); }
  finally { process.env.HR_DATA_KEY = key; }
});

test('expenses: own claims, admins decide; approved claims locked; receipt private', async () => {
  assert.equal((await send('emp', S + '/expenses', { title: 'Taxi', amount: '-5', date: '2026-11-02' })).status, 400);
  const c = await send('emp', S + '/expenses', { title: 'Taxi', amount: '450.5', date: '2026-11-02' }, ['r.png', 'receipt']);
  assert.equal(c.status, 201);
  assert.equal((await download('emp', `${S}/expenses/${c.json.id}/file`)).text, 'receipt');
  assert.equal((await download('mgr', `${S}/expenses/${c.json.id}/file`)).status, 404);
  assert.equal((await call('mgr', 'PUT', `${S}/expenses/${c.json.id}/decision`, { status: 'approved' })).status, 403);
  assert.equal((await call('admin', 'PUT', `${S}/expenses/${c.json.id}/decision`, { status: 'approved' })).status, 200);
  assert.equal((await call('emp', 'PUT', `${S}/expenses/${c.json.id}`, { amount: 900 })).status, 403);
  assert.equal((await call('emp', 'DELETE', `${S}/expenses/${c.json.id}`)).status, 404);
  const list = (await call('admin', 'GET', S + '/expenses')).json;
  assert.equal(list[0].amount, 450.5); assert.equal(list[0].approved_by_name, 'admin'); assert.equal(list[0].stored_name, undefined);
});

test('help desk: owners and admins/managers talk on a ticket; others cannot see it', async () => {
  const t = await call('emp', 'POST', S + '/tickets', { subject: 'Laptop', description: 'Screen broken', priority: 'high' });
  assert.equal(t.status, 201);
  assert.equal((await call('emp2', 'GET', `${S}/tickets/${t.json.id}/messages`)).status, 404);
  assert.equal((await call('mgr', 'POST', `${S}/tickets/${t.json.id}/messages`, { message: 'On it' })).status, 201);
  assert.equal((await call('emp', 'GET', `${S}/tickets/${t.json.id}/messages`)).json[0].sender_name, 'mgr');
  assert.equal((await call('emp', 'PUT', `${S}/tickets/${t.json.id}`, { status: 'closed' })).status, 403);
  assert.equal((await call('mgr', 'PUT', `${S}/tickets/${t.json.id}`, { status: 'done' })).status, 400);
  assert.equal((await call('mgr', 'PUT', `${S}/tickets/${t.json.id}`, { status: 'resolved' })).status, 200);
  assert.equal((await call('mgr', 'DELETE', `${S}/tickets/${t.json.id}`)).status, 403);
  assert.ok(await db()('notifications').where({ user_id: U.emp }).where('message', 'like', '%replied%').first());
});

test('announcements: all staff read, admins and managers post', async () => {
  assert.equal((await call('emp', 'POST', S + '/announcements', { title: 'x', content: 'y' })).status, 403);
  assert.equal((await call('mgr', 'POST', S + '/announcements', { title: 'Office closed', content: 'Friday' })).status, 201);
  assert.equal((await call('emp', 'GET', S + '/announcements')).json[0].author_name, 'mgr');
});

test('import: files encrypted on the way in, missing files tolerated, deleted ids left out, re-run idempotent', async () => {
  await db()('hr_legacy_id_map').insert({ legacy_id: 901, user_id: U.emp2, match_method: 'email' });
  const backup = path.join(dir, 'backup-uploads'); fs.mkdirSync(path.join(backup, 'expenses'), { recursive: true });
  fs.writeFileSync(path.join(backup, 'doc_1.pdf'), 'legacy-doc'); fs.writeFileSync(path.join(backup, 'expenses', 'exp_1.png'), 'legacy-receipt');
  const src = {
    documents: [{ id: 11, employee_id: 901, document_type: 'Aadhaar', filename: 'a.pdf', file_path: 'uploads/doc_1.pdf', status: 'verified', verified_by: 1 },
      { id: 12, employee_id: 901, document_type: 'Old', filename: 'b.pdf', file_path: 'uploads/../../etc/passwd' },
      { id: 13, employee_id: 999, document_type: 'Gone', filename: 'c.pdf', file_path: 'uploads/doc_1.pdf' }],
    expenses: [{ id: 21, employee_id: 901, title: 'Lunch', amount: '120.00', date: '2026-10-01', status: 'approved', attachment_path: 'api/uploads/expenses/exp_1.png' }],
    help_desk_tickets: [{ id: 31, employee_id: 901, subject: 'Q', description: 'D', status: 'open' }],
    help_desk_messages: [{ id: 41, ticket_id: 31, sender_id: 1, message: 'Answer' }],
    announcements: [{ id: 51, title: 'Welcome', content: 'Hi', created_by: 1 }],
    notifications: [{ id: 61, user_id: 901, title: 'T', message: 'M', is_read: 1 }],
    audit_logs: [{ id: 71, user_id: 901, action: 'login' }, { id: 72, user_id: 1, action: 'office_ip_sync' }, { id: 73, user_id: 999, action: 'login' }, { id: 74, user_id: null, action: 'cron' }],
  };
  const c1 = await importSelfService(db(), src, { filesDir: backup });
  assert.deepEqual(c1, { documents: 2, expenses: 1, tickets: 1, messages: 1, announcements: 1, notifications: 1, audit: 3, files: 2, files_missing: 1, skipped_unmapped: 2 });
  const filesAfter = fs.readdirSync(filesDir()).length;
  const c2 = await importSelfService(db(), src, { filesDir: backup });
  assert.equal(c2.files, 0); assert.equal(fs.readdirSync(filesDir()).length, filesAfter, 'no duplicate files on a re-run');
  const doc = (await call('emp2', 'GET', S + '/documents')).json.find((d: any) => d.legacy_id === 11);
  assert.equal(doc.verified_by_name, 'Admin (HRMS)');
  assert.equal((await download('emp2', `${S}/documents/${doc.id}/file`)).text, 'legacy-doc');
  const noFile = (await call('emp2', 'GET', S + '/documents')).json.find((d: any) => d.legacy_id === 12);
  assert.equal(noFile.has_file, false); assert.equal((await download('emp2', `${S}/documents/${noFile.id}/file`)).status, 404);
  const exp = (await call('emp2', 'GET', S + '/expenses')).json.find((e: any) => e.legacy_id === 21);
  assert.equal((await download('emp2', `${S}/expenses/${exp.id}/file`)).text, 'legacy-receipt');
  assert.equal((await call('emp2', 'GET', `${S}/tickets/${(await db()('hr_helpdesk_tickets').where({ legacy_id: 31 }).first()).id}/messages`)).json[0].sender_name, 'Admin (HRMS)');
  assert.equal((await call('emp2', 'GET', S + '/archive/notifications')).json.length, 1);
  assert.equal((await call('mgr', 'GET', S + '/archive/audit')).status, 403);
  assert.equal((await call('admin', 'GET', S + '/archive/audit')).json.length, 3);
});

test('ID card photos: 1 MB, JPG/PNG/PDF by content, one per side, never opened by managers', async () => {
  const PDF = '%PDF-1.4 synthetic id';
  assert.equal((await send('emp', S + '/documents', { document_type: 'PAN card (front)' }, ['pan.pdf', 'not really a pdf'])).status, 400, 'content is checked, not the name');
  assert.equal((await send('emp', S + '/documents', { document_type: 'PAN card (front)' }, ['pan.pdf', '%PDF' + 'x'.repeat(1024 * 1024)])).status, 400, 'over 1 MB');
  const a = await send('emp', S + '/documents', { document_type: 'PAN card (front)' }, ['pan.pdf', PDF]);
  assert.equal(a.status, 201);
  const b = await send('emp', S + '/documents', { document_type: 'PAN card (front)' }, ['pan2.pdf', PDF]);
  assert.equal(b.status, 201);
  const mine = ((await call('emp', 'GET', S + '/documents')).json as any[]).filter((d) => d.document_type === 'PAN card (front)');
  assert.equal(mine.length, 1, 'a new photo replaces the old one');
  assert.equal((await download('mgr', `${S}/documents/${b.json.id}/file`)).status, 404, 'managers cannot open ID photos');
  assert.equal((await call('mgr', 'PUT', `${S}/documents/${b.json.id}`, { status: 'verified' })).status, 403, 'nor verify them');
  const own = await send('mgr', S + '/documents', { document_type: 'PAN card (back)' }, ['pb.pdf', PDF]);
  assert.equal(own.json.status, 'pending', "a manager's own ID waits for an admin");
  assert.equal((await download('admin', `${S}/documents/${b.json.id}/file`)).status, 200);
  assert.equal((await download('emp', `${S}/documents/${b.json.id}/file`)).text, PDF);
});
