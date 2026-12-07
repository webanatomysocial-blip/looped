/// <reference types="node" />
// HR schema: created by initDB, safe to run again, leaves every existing Loop table and row unchanged.
// SQLite by default (temporary file). With DB_CLIENT=mysql it runs ONLY against the isolated test database
// (127.0.0.1:3399, name ending _test), which it empties first; any other target is refused.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const MYSQL = process.env.DB_CLIENT === 'mysql';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-schema-'));
if (!MYSQL) process.env.SQLITE_FILE = path.join(dir, 'loop.db');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'hr-schema-test-secret';
process.env.DEMO_CREDENTIALS_FILE = path.join(dir, 'creds.txt');

import { initDB, getDB } from '../db';

const HR_TABLES = ['hr_employee_profiles', 'hr_legacy_id_map', 'hr_holidays', 'hr_working_day_overrides', 'hr_office_locations', 'hr_office_syncs', 'hr_settings', 'hr_attendance_punches', 'hr_attendance_daily', 'hr_attendance_corrections', 'hr_wfh_requests', 'hr_leave_requests', 'hr_leave_balances', 'hr_comp_off_grants', 'hr_leave_adjustments', 'hr_documents', 'hr_expenses', 'hr_helpdesk_tickets', 'hr_helpdesk_messages', 'hr_announcements', 'hr_legacy_notifications', 'hr_audit_archive'];
const db = () => getDB();
const reinit = async () => { await db().destroy(); await initDB(); };

async function resetMySQLTestDatabase() {
  const host = process.env.DB_HOST, port = Number(process.env.DB_PORT), name = process.env.DB_NAME || '';
  if (host !== '127.0.0.1' || port !== 3399 || !/_test$/.test(name)) throw new Error('refused: not the isolated MySQL test database');
  const mysql = require('mysql2/promise');
  const c = await mysql.createConnection({ host, port, user: process.env.DB_USER, password: process.env.DB_PASS, database: name });
  await c.query('SET FOREIGN_KEY_CHECKS=0');
  const [tables] = await c.query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'");
  for (const t of tables) await c.query('DROP TABLE IF EXISTS `' + Object.values(t)[0] + '`');
  await c.query('SET FOREIGN_KEY_CHECKS=1');
  await c.end();
}

async function tables(): Promise<string[]> {
  if (MYSQL) return (await db().raw('SHOW TABLES'))[0].map((r: any) => Object.values(r)[0] as string).sort();
  return (await db()('sqlite_master').where({ type: 'table' }).whereNot('name', 'like', 'sqlite_%').pluck('name')).sort();
}
// Every table's definition (incl. indexes) and a hash of all its rows
async function snapshot(only: (t: string) => boolean) {
  const out: Record<string, { ddl: string; rows: string }> = {};
  for (const t of (await tables()).filter(only)) {
    const ddl = MYSQL
      ? (await db().raw('SHOW CREATE TABLE ??', [t]))[0][0]['Create Table'].replace(/ AUTO_INCREMENT=\d+/, '')
      : (await db()('sqlite_master').where({ tbl_name: t }).orderBy('name').select('type', 'name', 'sql')).map((r: any) => `${r.type}:${r.name}:${r.sql}`).join('\n');
    const rows = await db()(t).select('*');
    out[t] = { ddl, rows: crypto.createHash('sha256').update(JSON.stringify(rows.map((r: any) => JSON.stringify(r)).sort())).digest('hex') };
  }
  return out;
}
// Names of tables whose definition or rows differ (or that appeared/disappeared)
const changed = (a: Record<string, { ddl: string; rows: string }>, b: typeof a) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((t) => JSON.stringify(a[t]) !== JSON.stringify(b[t])).map((t) => `${t}${a[t]?.ddl !== b[t]?.ddl ? ' (definition)' : ' (rows)'}`);
const loopOnly = (t: string) => !t.startsWith('hr_');
async function userId(tag: string) {
  const [id] = await db()('users').insert({ name: `HR test ${tag}`, email: `hr-${tag}-${Date.now()}@test.local`, password_hash: 'x', role: 'employee' });
  return Number(id);
}

before(async () => { if (MYSQL) await resetMySQLTestDatabase(); });
after(async () => { await db()?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

test('first initialisation creates both HR tables with their keys and indexes', async () => {
  await initDB();
  const all = await tables();
  for (const t of HR_TABLES) assert.ok(all.includes(t), `${t} created`);
  const s = await snapshot((t) => HR_TABLES.includes(t));
  for (const name of ['hr_profiles_manager_idx', 'hr_legacy_map_legacy_uq', 'hr_legacy_map_user_uq', 'hr_legacy_map_user_idx']) {
    assert.ok(Object.values(s).some((x) => x.ddl.includes(name)), `index ${name}`);
  }
});

test('second and third initialisation: no error, no duplicate objects, nothing changes', async () => {
  // Existing Loop behaviour (not HR): on a brand-new SQLite file, Loop adds some client_companies/seo_* columns only on
  // its second start. Compare from that settled state.
  await reinit();
  const before = await snapshot(() => true);
  await reinit();
  await reinit();
  assert.deepEqual(changed(before, await snapshot(() => true)), []);
});

test('adding HR tables to an existing Loop database leaves every Loop table and row unchanged', async () => {
  // An existing installation: Loop tables with data, no HR tables yet
  for (const t of [...HR_TABLES].reverse()) await db().schema.dropTable(t);
  await userId('existing');
  const loopBefore = await snapshot(loopOnly);
  await reinit();
  assert.deepEqual(changed(loopBefore, await snapshot(loopOnly)), [], 'Loop tables, columns, indexes and rows identical');
  for (const t of HR_TABLES) assert.ok((await tables()).includes(t));
});

test('constraints: one mapping per old id, one old id per Loop user, valid values only, HR rows block user deletion', async () => {
  const a = await userId('a'), b = await userId('b');
  await db()('hr_legacy_id_map').insert({ legacy_id: 101, user_id: a, match_method: 'email' });
  await assert.rejects(db()('hr_legacy_id_map').insert({ legacy_id: 101, user_id: b, match_method: 'manual' }), 'old id mapped twice');
  await assert.rejects(db()('hr_legacy_id_map').insert({ legacy_id: 102, user_id: a, match_method: 'manual' }), 'Loop user mapped twice');
  await assert.rejects(db()('hr_legacy_id_map').insert({ legacy_id: 103, user_id: b, match_method: 'guess' }), 'unknown match method');
  await assert.rejects(db()('hr_legacy_id_map').insert({ legacy_id: 104, user_id: 999999, match_method: 'manual' }), 'user must exist');
  await db()('hr_employee_profiles').insert({ user_id: b, employee_code: 'E1', hr_manager_id: a });
  await assert.rejects(db()('hr_employee_profiles').insert({ user_id: b }), 'one profile per user');
  await assert.rejects(db()('hr_employee_profiles').insert({ user_id: a, employee_code: 'E1' }), 'employee code unique');
  await assert.rejects(db()('users').where({ id: b }).delete(), 'user with HR profile cannot be deleted silently');
  await assert.rejects(db()('users').where({ id: a }).delete(), 'user with legacy mapping cannot be deleted silently');
  const row = await db()('hr_employee_profiles').where({ user_id: b }).first();
  assert.equal(Boolean(row.bank_details_verified), false);
  assert.ok('sensitive_enc' in row && 'grade' in row);
  for (const c of ['pan', 'uan', 'bank_account_no', 'dob', 'address', 'phone']) assert.ok(!(c in row), `${c} has no plain column`);
});
