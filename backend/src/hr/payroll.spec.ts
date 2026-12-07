/// <reference types="node" />
// HR step 5, payroll: HRMS formulas and role rules. Synthetic data only, SQLite in a temp folder.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-payroll-'));
process.env.SQLITE_FILE = path.join(dir, 'loop.db');
process.env.JWT_SECRET = 'hr-payroll-test-secret';
process.env.DEMO_CREDENTIALS_FILE = path.join(dir, 'creds.txt');

import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { initDB, getDB } from '../db';
import { listenLocal } from '../testServer';
import { salaryParts, professionalTax } from './payroll';
import { addDays } from './attendance';

const db = () => getDB();
const P = '/api/hr-payroll';
const U: Record<string, number> = {};
let server: Server; let base = '';

async function mkUser(key: string, role: string, joining?: string, manager?: string) {
  const [id] = await db()('users').insert({ name: key, email: `${key}@pay.test`, password_hash: await bcrypt.hash('Secret-pass-1', 4), role });
  U[key] = Number(id);
  await db()('hr_employee_profiles').insert({ user_id: U[key], joining_date: joining ?? null, hr_manager_id: manager ? U[manager] : null });
}
const tok = async (key: string) => {
  const u = await db()('users').where({ id: U[key] }).first();
  return jwt.sign({ id: u.id, role: u.role, email: u.email, name: u.name, tv: Number(u.token_version ?? 0) }, process.env.JWT_SECRET!, { algorithm: 'HS256' });
};
const call = async (who: string, method: string, url: string, body?: object) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await tok(who) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

before(async () => {
  await initDB();
  await mkUser('admin', 'admin'); await mkUser('mgr', 'manager'); await mkUser('mgr2', 'manager');
  await mkUser('emp', 'employee', '2025-06-01', 'mgr'); await mkUser('late', 'employee', '2026-11-10', 'mgr');
  const app = express(); app.use(express.json());
  app.use(P, (await import('./payroll')).default);
  app.use('/api/hr-leave', (await import('./leave')).default);
  server = await listenLocal(app); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.close(); await db()?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

test('salary split and professional tax follow HRMS', () => {
  assert.deepEqual(salaryParts(50000), { basic: 25000, hra: 10000, conveyance: 1600, medical: 1250, other: 1350, special: 10800 });
  const small = salaryParts(10000);   // 3000 left for 4200 of fixed allowances: all scaled by 3000/4200
  assert.deepEqual([small.conveyance, small.medical, small.other, small.special], [1142.86, 892.86, 964.29, -0.01]);
  assert.deepEqual([professionalTax(15000), professionalTax(20000), professionalTax(20001)], [0, 150, 200]);
});

test('September 2026 payslip: absences, unpaid leave, expenses and PT, to the rupee', async () => {
  // Every working day attended except Mon 7th and Wed 9th; unpaid leave on Tue 15th; ₹1,200 approved expense
  for (let d = '2026-09-01'; d <= '2026-09-30'; d = addDays(d, 1)) {
    const dow = new Date(d + 'T00:00:00Z').getUTCDay();
    if (dow === 0 || dow === 6 || ['2026-09-07', '2026-09-09', '2026-09-15'].includes(d)) continue;
    await db()('hr_attendance_punches').insert({ user_id: U.emp, date: d, time: '10:00:00', entry_type: 'in' });
  }
  await db()('hr_leave_requests').insert({ user_id: U.emp, type: 'personal', start_date: '2026-09-15', end_date: '2026-09-15', days: 1, reason: 'x', status: 'approved', is_unpaid: true });
  await db()('hr_expenses').insert({ user_id: U.emp, title: 'Cab', amount: 1200, date: '2026-09-10', status: 'approved' });

  assert.equal((await call('mgr2', 'POST', `${P}/ctc`, { employee_id: U.emp, ctc: 600000 })).status, 403);   // not their reportee
  const set = await call('mgr', 'POST', `${P}/ctc`, { employee_id: U.emp, ctc: 600000, effective_from_month: 1, effective_from_year: 2026 });
  assert.equal(set.status, 200, JSON.stringify(set.json));
  assert.equal(Number((await db()('users').where({ id: U.emp }).first()).monthly_salary), 50000);   // follows CTC / 12

  const row = await db()('hr_payroll_months').where({ user_id: U.emp, year: 2026, month: 9 }).first();
  assert.equal(Number(row.monthly_gross), 50000);
  assert.equal(Number(row.absent_days), 2); assert.equal(Number(row.absent_deduction), 3333.33);
  assert.equal(Number(row.lop_days), 1); assert.equal(Number(row.lop_deduction), 1666.67);
  assert.equal(Number(row.pt_deduction), 200); assert.equal(Number(row.expense_reimbursement), 1200);
  assert.equal(Number(row.net_salary), 46000);

  // Not released yet: the employee sees nothing; the admin sees it with the same numbers
  assert.equal((await call('emp', 'GET', `${P}/payslips`)).json.length, 0);
  const all = (await call('admin', 'GET', `${P}/payslips`)).json;
  const sept = all.find((s: any) => s.user_id === U.emp && s.month === 9);
  assert.equal(sept.net_salary, 46000); assert.equal(sept.weekly_offs, 8); assert.equal(sept.days_present, 0);

  assert.equal((await call('mgr', 'POST', `${P}/release`, { month: 9, year: 2026, all: true })).status, 403);
  assert.equal((await call('mgr', 'POST', `${P}/release`, { employee_id: U.emp, month: 9, year: 2026 })).status, 200);
  const mine = (await call('emp', 'GET', `${P}/payslips`)).json;
  assert.deepEqual(mine.map((s: any) => s.month), [9]);
});

test('payslip requests: no current month, none before joining, admin approves and releases', async () => {
  assert.equal((await call('emp', 'POST', `${P}/requests`, { month: 12, year: 2026 })).status, 400);
  await call('admin', 'POST', `${P}/ctc`, { employee_id: U.late, ctc: 240000 });
  const early = await call('late', 'POST', `${P}/requests`, { month: 10, year: 2026 });
  assert.equal(early.status, 400); assert.match(early.json.error, /joined on 10 Nov 2026/);

  assert.equal((await call('emp', 'POST', `${P}/requests`, { month: 8, year: 2026 })).status, 201);
  const reqs = (await call('emp', 'GET', `${P}/requests`)).json;
  assert.equal(reqs.length, 1); assert.equal(reqs[0].status, 'pending');
  assert.equal((await call('mgr', 'POST', `${P}/requests/${reqs[0].id}/approve`)).status, 403);
  assert.equal((await call('admin', 'POST', `${P}/requests/${reqs[0].id}/approve`)).status, 200);
  assert.ok((await call('emp', 'GET', `${P}/payslips`)).json.some((s: any) => s.month === 8));
});

test('CTC history edit and delete keep the structure in step; employees cannot manage payroll', async () => {
  assert.equal((await call('emp', 'GET', `${P}/ctc-history`)).status, 403);
  assert.equal((await call('emp', 'POST', `${P}/run`, { month: 9, year: 2026 })).status, 403);
  const hist = (await call('admin', 'GET', `${P}/ctc-history?employee_id=${U.emp}`)).json;
  assert.equal((await call('admin', 'PUT', `${P}/ctc-history/${hist[0].id}`, { ctc: 720000 })).status, 200);
  assert.equal(Number((await db()('hr_salary_structures').where({ user_id: U.emp }).first()).ctc), 720000);
  assert.equal((await call('admin', 'DELETE', `${P}/ctc-history/${hist[0].id}`)).status, 200);
  assert.equal(await db()('hr_salary_structures').where({ user_id: U.emp }).first(), undefined);
});

test('a blank LOP in a month adjustment keeps the calculated LOP; a number overrides it', async () => {
  await call('admin', 'POST', `${P}/ctc`, { employee_id: U.emp, ctc: 600000, effective_from_month: 1, effective_from_year: 2026 });
  const lop = async () => Number((await db()('hr_payroll_months').where({ user_id: U.emp, year: 2026, month: 9 }).first()).lop_days);
  assert.equal((await call('admin', 'POST', '/api/hr-leave/adjustments', { user_id: U.emp, year: 2026, month: 9, sl_days: 1, lop_days: '' })).status, 200);
  await call('admin', 'POST', `${P}/generate`, { employee_id: U.emp, month: 9, year: 2026 });
  assert.equal(await lop(), 1);   // the unpaid leave day, still counted
  await call('admin', 'POST', '/api/hr-leave/adjustments', { user_id: U.emp, year: 2026, month: 9, sl_days: 1, lop_days: 3 });
  await call('admin', 'POST', `${P}/generate`, { employee_id: U.emp, month: 9, year: 2026 });
  assert.equal(await lop(), 3);
});

test('rebuilding leave balances keeps the LOP that payroll charged for absent days', async () => {
  const { recalculateBalances } = await import('./leave');
  const absent = (await db()('hr_payroll_months').where({ user_id: U.emp, year: 2026 }).pluck('absent_days')).reduce((s: number, v: any) => s + Number(v), 0);
  assert.ok(absent >= 2);
  await recalculateBalances(db(), 2026);
  const bal = await db()('hr_leave_balances').where({ user_id: U.emp, year: 2026 }).first();
  assert.equal(Number(bal.used_lop), 1 + absent);   // the unpaid leave day plus every absent day
});

test('HRMS payroll import: mapped people only, kept as stored, re-run updates instead of duplicating', async () => {
  const { importPayroll } = await import('./payroll');
  await mkUser('imported', 'employee', '2025-01-01');
  await db()('hr_legacy_id_map').insert({ legacy_id: 901, user_id: U.imported, match_method: 'email' });
  const src = {
    salary_structures: [{ id: 1, employee_id: 901, ctc: '360000.00', basic: 180000, hra: 90000, special_allowance: 90000, pf_employee: 0 }, { id: 2, employee_id: 999, ctc: 1 }],
    salary_ctc_history: [{ id: 5, employee_id: 901, ctc: 360000, effective_from_month: 4, effective_from_year: 2025 }],
    monthly_payroll: [{ id: 7, employee_id: 901, month: 3, year: 2026, ctc: 360000, monthly_gross: 30000, net_salary: 28123.45, absent_days: 1, lop_days: 0.5, late_count: 2, pt_deduction: 200, is_released: 1 }],
    payslip_requests: [{ id: 3, employee_id: 901, year: 2026, month: 3, status: 'approved', requested_by: 901, reviewed_by: 1, requested_at: '2026-04-02 10:00:00' }],
  };
  assert.deepEqual(await importPayroll(db(), src as any), { structures: 1, history: 1, months: 1, requests: 1, skipped_unmapped: 1 });
  await importPayroll(db(), src as any);
  const m = await db()('hr_payroll_months').where({ user_id: U.imported });
  assert.equal(m.length, 1); assert.equal(Number(m[0].net_salary), 28123.45); assert.equal(Boolean(Number(m[0].is_released)), true);
  const r = await db()('hr_payslip_requests').where({ user_id: U.imported }).first();
  assert.equal(r.requested_by, U.imported); assert.equal(r.reviewed_by, null);   // HRMS #1 has no Loop user
  assert.equal(Number((await db()('hr_salary_structures').where({ user_id: U.imported }).first()).ctc), 360000);
});
