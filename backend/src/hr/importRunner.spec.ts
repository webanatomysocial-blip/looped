/// <reference types="node" />
// Full import + reconciliation on a synthetic HRMS dump. SQLite in a temp folder.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-runner-'));
process.env.SQLITE_FILE = path.join(dir, 'loop.db');
process.env.DEMO_CREDENTIALS_FILE = path.join(dir, 'creds.txt');
process.env.HR_FILES_DIR = path.join(dir, 'hr-files');
process.env.HR_DATA_KEY = Buffer.alloc(32, 9).toString('base64');

import { initDB, getDB } from '../db';
import { runImport, reconcile, reconciliationMarkdown } from './importRunner';

const db = () => getDB();
let me = 0;
before(async () => {
  await initDB();
  const [id] = await db()('users').insert({ name: 'Linked', email: 'linked@runner.test', password_hash: 'x', role: 'employee' }); me = Number(id);
  await db()('hr_legacy_id_map').insert({ legacy_id: 10, user_id: me, match_method: 'email' });
});
after(async () => { await db()?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

const dump = {
  users: [{ id: 10, name: 'Linked', email: 'linked@runner.test', role: 'employee', active: 1, joining_date: '2025-02-01' }, { id: 11, name: 'Gone', email: 'gone@runner.test', role: 'employee', active: 0 }],
  holidays: [{ id: 1, name: 'New Year', date: '2026-01-01', type: 'public', description: null }],
  leave_requests: [
    { id: 1, employee_id: 10, type: 'sick', start_date: '2026-03-02', end_date: '2026-03-03', days: 2, reason: 'x', status: 'approved', is_unpaid: 0, approved_by: 1, manager_approved_by: null, manager_id: null },
    { id: 2, employee_id: 11, type: 'sick', start_date: '2026-03-02', end_date: '2026-03-02', days: 1, reason: 'x', status: 'approved', is_unpaid: 0, approved_by: 1, manager_approved_by: null, manager_id: null },
  ],
  leave_balances: [{ id: 1, employee_id: 10, year: 2026, quarter: 1, sl: 4, cl: 4, pl: 4, lop: 6, used_sl: 2, used_cl: 0, used_pl: 0, used_lop: 0, co: 0, used_co: 0 }],
  expenses: [{ id: 1, employee_id: 10, title: 'Cab', amount: '450.50', date: '2026-03-04', status: 'approved' }],
  monthly_payroll: [{ id: 1, employee_id: 10, month: 3, year: 2026, ctc: 360000, monthly_gross: 30000, net_salary: 29350.5, pt_deduction: 200, expense_reimbursement: 450.5, absent_days: 0, lop_days: 0, is_released: 1 }],
  salary_structures: [{ id: 1, employee_id: 10, ctc: 360000, basic: 180000, hra: 90000, special_allowance: 90000, pf_employee: 0 }],
};

test('imports everything for linked people, skips the rest, and the report balances', async () => {
  await runImport(db(), dump);
  await runImport(db(), dump);   // a re-run changes nothing
  const r = await reconcile(db(), dump);
  assert.equal(r.ok, true, reconciliationMarkdown(r));
  const leave = r.rows.find((x) => x.table === 'leave_requests')!;
  assert.deepEqual([leave.hrms, leave.unlinked, leave.loop], [2, 1, 1]);
  assert.deepEqual(r.unlinkedPeople.map((p) => p.legacy_id), [11]);
  assert.match(reconciliationMarkdown(r), /everything matches/);
  // HRMS salary is the real one: Loop's monthly salary follows CTC / 12
  assert.equal(Number((await db()('users').where({ id: me }).first()).monthly_salary), 30000);
  // Each imported month is frozen once, as it showed at import
  const snaps = await db()('hr_payslip_snapshots').where({ user_id: me });
  assert.equal(snaps.length, 1);
  assert.equal(JSON.parse(snaps[0].data).month, 3);
});

test('a difference is reported', async () => {
  await db()('hr_payroll_months').where({ legacy_id: 1 }).update({ net_salary: 1 });
  const r = await reconcile(db(), dump);
  assert.equal(r.ok, false);
  assert.equal(r.totals.find((t) => t.what === 'Payroll: net_salary')!.ok, false);
});

test('a newer backup: changed months refresh their frozen copy, deleted records are reported', async () => {
  const newer = { ...dump, monthly_payroll: [{ ...dump.monthly_payroll[0], net_salary: 29000 }], expenses: [] };
  await runImport(db(), newer);
  const snap = JSON.parse((await db()('hr_payslip_snapshots').where({ user_id: me, year: 2026, month: 3 }).first()).data);
  assert.equal(Number((await db()('hr_payroll_months').where({ legacy_id: 1 }).first()).net_salary), 29000);
  assert.equal(snap.month, 3);
  const r = await reconcile(db(), newer);
  assert.equal(r.rows.find((x) => x.table === 'expenses')!.gone, 1);
  assert.equal(r.ok, false);
});
