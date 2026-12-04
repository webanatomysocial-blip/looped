/// <reference types="node" />
// HRMS reader against a SYNTHETIC restored backup built from the HRMS schema (fixtures/hrms-schema.sql).
// MySQL only (the HRMS backup is MySQL): runs with DB_CLIENT=mysql against the isolated test server
// (127.0.0.1:3399), in its own database hrms_synth_test, which it recreates.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readHrmsRestore, summariseExtraction, assertRestoreTarget, uploadRelPath, RestoreTarget } from './hrmsReader';
import { previewMapping, MappingError } from './identityMapping';

const ENABLED = process.env.DB_CLIENT === 'mysql';
const T: RestoreTarget = { host: '127.0.0.1', port: Number(process.env.DB_PORT), user: process.env.DB_USER || '', password: process.env.DB_PASS || '', database: 'hrms_synth_test' };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hrms-uploads-'));
let c: any;

before(async () => {
  if (!ENABLED) return;
  if (process.env.DB_HOST !== '127.0.0.1' || Number(process.env.DB_PORT) !== 3399) throw new Error('refused: not the isolated MySQL test server');
  const mysql = require('mysql2/promise');
  c = await mysql.createConnection({ host: '127.0.0.1', port: T.port, user: T.user, password: T.password, multipleStatements: true });
  await c.query('DROP DATABASE IF EXISTS hrms_synth_test; CREATE DATABASE hrms_synth_test; USE hrms_synth_test');
  await c.query(fs.readFileSync(path.join(__dirname, 'fixtures/hrms-schema.sql'), 'utf8'));
  await c.query(`
    INSERT INTO users (id, name, email, password, role, active, deactivated_at, msil_id) VALUES
      (1, 'Test Admin', 'admin@hrms.test', 'x', 'admin', 1, NULL, 'E001'),
      (2, 'Test Worker', 'worker@hrms.test', 'x', 'employee', 1, NULL, 'E002'),
      (3, 'Old Manager', 'oldmgr@hrms.test', 'x', 'manager', 0, '2025-06-30 18:00:00', 'E003'),
      (4, 'Left Worker', 'left@hrms.test', 'x', 'employee', 0, '2025-09-01 10:00:00', NULL);
    INSERT INTO attendance (employee_id, employee_name, date, time, entry_type) VALUES
      (2,'Test Worker','2026-11-02','09:30','in'),(2,'Test Worker','2026-11-02','18:30','out'),(2,'Test Worker','2026-11-03','09:31','in'),
      (4,'Left Worker','2025-08-01','09:00','in'),(4,'Left Worker','2025-08-01','18:00','out'),(9,'Gone Person','2024-05-05','09:00','in');
    INSERT INTO daily_attendance_summary (employee_id, employee_name, date, total_working_hours, status) VALUES (2,'Test Worker','2026-11-02',9,'present'),(9,'Gone Person','2024-05-05',4,'half_day');
    INSERT INTO attendance_regularisations (employee_id, employee_name, date, reason, first_clock_in, last_clock_out, total_working_hours) VALUES (2,'Test Worker','2026-11-03','forgot','09:31','18:00',8.5);
    INSERT INTO wfh_requests (employee_id, employee_name, start_date, end_date, days, status, approved_by) VALUES (2,'Test Worker','2026-11-10','2026-11-11',2,'approved',3);
    INSERT INTO leave_requests (employee_id, employee_name, type, start_date, end_date, days, reason, status, manager_id, approved_by) VALUES (4,'Left Worker','CL','2025-07-01','2025-07-01',1,'x','approved',3,1);
    INSERT INTO leave_balances (employee_id, year, quarter, sl, cl, pl) VALUES (2, 2026, 4, 1, 1, 1);
    INSERT INTO monthly_payroll (employee_id, month, year, net_salary, is_released) VALUES (2, 11, 2026, 1000, 1);
    INSERT INTO expenses (employee_id, title, amount, date, attachment_path) VALUES
      (2,'Taxi',10,'2026-11-05','api/uploads/expenses/r1.png'),(4,'Lunch',5,'2025-08-01','api/uploads/expenses/missing.pdf'),(2,'Bad',1,'2026-11-06','../../etc/passwd');
    INSERT INTO documents (employee_id, employee_name, document_type, filename, file_path) VALUES (2,'Test Worker','Offer','offer.pdf','uploads/doc_a.pdf');
    INSERT INTO help_desk_tickets (id, employee_id, subject, description) VALUES (1, 2, 'Laptop', 'broken');
    INSERT INTO help_desk_messages (ticket_id, sender_id, message) VALUES (1, 2, 'help'), (1, 8, 'on it');
    CREATE TABLE zz_extra (id INT);
  `);
  fs.mkdirSync(path.join(dir, 'expenses'));
  fs.writeFileSync(path.join(dir, 'expenses/r1.png'), 'receipt');
  fs.writeFileSync(path.join(dir, 'doc_a.pdf'), 'offer letter');
  fs.writeFileSync(path.join(dir, 'stray.txt'), 'not referenced');
  fs.writeFileSync(path.join(dir, '.htaccess'), 'Require all denied');
});
after(async () => { if (c) { await c.query('DROP DATABASE IF EXISTS hrms_synth_test'); await c.end(); } fs.rmSync(dir, { recursive: true, force: true }); });

test('only a local restored copy can be read', () => {
  assert.throws(() => assertRestoreTarget({ ...T, host: 'hr.example.com' }), /not this machine/);
  assert.throws(() => assertRestoreTarget({ ...T, host: '10.0.0.5' }), /not this machine/);
  assert.throws(() => assertRestoreTarget({ ...T, database: 'mosol9_hrms' }), /does not end in _restore/);
  assert.doesNotThrow(() => assertRestoreTarget({ ...T, database: 'hrms_2026_12_restore' }));
  assert.equal(uploadRelPath('api/uploads/expenses/a.png'), 'expenses/a.png');
  assert.equal(uploadRelPath('uploads/doc.pdf'), 'doc.pdf');
  assert.equal(uploadRelPath('uploads/../db.php'), null);
});

test('reads employees, every record type, orphans and deactivated references, and file references', { skip: !ENABLED }, async () => {
  const before = (await c.query('CHECKSUM TABLE users, attendance, expenses, documents, leave_requests'))[0];
  const x = await readHrmsRestore(T, { uploadsDir: dir });
  assert.deepEqual(x.schema, { missing_tables: [], missing_columns: [], unknown_tables: ['zz_extra'] });
  assert.deepEqual(x.employees.map((e) => [e.legacy_id, e.active, e.employee_code]), [[1, true, 'E001'], [2, true, 'E002'], [3, false, 'E003'], [4, false, null]]);
  assert.equal(x.records.clock_records.rows, 6);
  assert.deepEqual(x.records.clock_records.per_employee, { 2: 3, 4: 2, 9: 1 });
  assert.deepEqual(x.records.clock_records.orphan_refs, { employee_id: [9] });            // hard-deleted employee
  assert.deepEqual(x.records.daily_summaries.orphan_refs, { employee_id: [9] });
  assert.deepEqual(x.records.wfh_requests.refs_to_deactivated, { approved_by: [3] });      // a deactivated approver
  assert.deepEqual(x.records.leave_requests.refs_to_deactivated, { employee_id: [4], manager_id: [3] });
  assert.deepEqual(x.records.helpdesk_messages.orphan_refs, { sender_id: [8] });
  assert.equal(x.records.expenses.non_null_refs.approved_by, 0, 'never written by HRMS');
  assert.equal(x.records.payroll_months.rows, 1);
  // Everyone anything points at must be mappable: active, deactivated and hard-deleted alike
  assert.deepEqual(Object.keys(x.source.historyCounts).map(Number).sort((a, b) => a - b), [1, 2, 3, 4, 8, 9]);
  assert.equal(x.source.historyCounts[9], 2);
  // Files: present ones hashed, missing/stray/unsafe reported; .htaccess ignored
  assert.equal(x.files!.referenced, 4);
  assert.deepEqual([x.files!.missing, x.files!.unreferenced, x.files!.unsafe], [['expenses/missing.pdf'], ['stray.txt'], ['../../etc/passwd']]);
  assert.equal(x.files!.sha256['doc_a.pdf'], crypto.createHash('sha256').update('offer letter').digest('hex'));
  // Read-only: nothing changed
  assert.deepEqual((await c.query('CHECKSUM TABLE users, attendance, expenses, documents, leave_requests'))[0], before);
  const s = summariseExtraction(x);
  assert.match(s, /Employees: 4 \(2 active, 2 deactivated\); 2 ids referenced but missing/);
  assert.ok(!/@hrms\.test|Test Worker/.test(s), 'summary prints counts, not names or emails');
});

test('the read-only session cannot write', { skip: !ENABLED }, async () => {
  const mysql = require('mysql2/promise');
  const r = await mysql.createConnection({ host: '127.0.0.1', port: T.port, user: T.user, password: T.password, database: T.database });
  await r.query('START TRANSACTION READ ONLY');
  await assert.rejects(r.query("INSERT INTO holidays (name, date) VALUES ('x', '2026-01-01')"), /READ ONLY/i);
  await r.query('ROLLBACK'); await r.end();
});

test('schema drift is reported, not assumed', { skip: !ENABLED }, async () => {
  await c.query('ALTER TABLE wfh_requests DROP COLUMN approved_by; DROP TABLE comp_off_grants');
  const x = await readHrmsRestore(T);
  assert.ok(x.schema.missing_columns.includes('wfh_requests.approved_by'));
  assert.ok(x.schema.missing_tables.includes('comp_off_grants'));
  assert.equal(x.files, null);
});

test('real data from a restore still cannot be mapped while import is disabled', { skip: !ENABLED }, async () => {
  const x = await readHrmsRestore(T);
  await assert.rejects(previewMapping(null as any, x.source), (e: unknown) => e instanceof MappingError && e.code === 'real_import_disabled');
});
