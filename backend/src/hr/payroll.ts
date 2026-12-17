// HR step 5, payroll: CTC, salary history, monthly payslips, payslip requests and release.
// HRMS payroll.php ported formula for formula; Loop's auth. A manager acts only on direct reportees (hr_manager_id), as HRMS.
import { Router, Response } from 'express';
import type { Knex } from 'knex';
import { getDB, createNotification } from '../db';
import { authenticate, requireRoles, AuthRequest } from '../middleware/auth';
import { ymd, workingDayChecker } from './masters';
import { officeNow, addDays } from './attendance';
import { accrual, ensureBalance } from './leave';
import { decryptSensitive } from './sensitive';

const n = (v: unknown) => Number(v ?? 0) || 0;
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const pad = (v: number) => String(v).padStart(2, '0');
export const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (m: number) => MONTHS[m - 1];
const fmtDay = (d: string) => `${Number(d.slice(8, 10))} ${monthName(Number(d.slice(5, 7))).slice(0, 3)} ${d.slice(0, 4)}`;
const today = () => officeNow().date;

export class PayrollError extends Error { constructor(public status: number, message: string) { super(message); } }

// Telangana professional tax slab, on the full monthly salary
export const professionalTax = (monthly: number) => (monthly <= 15000 ? 0 : monthly <= 20000 ? 150 : 200);

// HRMS split: gross is prorated; basic 50%, HRA 20%; fixed allowances shrink by one ratio when there is no room; special takes the rest
export function salaryParts(monthlyGross: number) {
  const basic = r2(monthlyGross * 0.5); const hra = r2(monthlyGross * 0.2);
  let conveyance = 1600; let medical = 1250; let other = 1350;
  const fixed = conveyance + medical + other; const avail = monthlyGross - (basic + hra);
  if (avail < fixed) { const k = Math.max(0, avail / fixed); conveyance = r2(conveyance * k); medical = r2(medical * k); other = r2(other * k); }
  return { basic, hra, conveyance, medical, other, special: r2(monthlyGross - (basic + hra + conveyance + medical + other)) };
}

const profile = async (db: Knex, userId: number) => db('users as u').leftJoin('hr_employee_profiles as p', 'p.user_id', 'u.id').where('u.id', userId)
  .first('u.id', 'u.name', 'u.email', 'u.role', 'u.deactivated_at', 'p.joining_date', 'p.department', 'p.designation', 'p.grade', 'p.employee_code', 'p.hr_manager_id');
const joiningOf = (p: any) => (p?.joining_date ? ymd(p.joining_date) : null);

// HRMS getAccruedLeaveAllowances: the stored year row wins only when it is ahead of the accrual
async function allowances(db: Knex, userId: number, joining: string | null) {
  const a = accrual(joining, today()); const row = await db('hr_leave_balances').where({ user_id: userId, year: Number(today().slice(0, 4)) }).first();
  return { sl: Math.max(n(row?.sl), a.each), cl: Math.max(n(row?.cl), a.each), pl: Math.max(n(row?.pl), a.each), lop: Math.max(n(row?.lop), a.lop) };
}

// HRMS getMonthlyLopAndSandwichDays: walk the year's approved leave and sandwich days in date order, drawing balances; LOP that lands in this month
export async function monthLopDays(db: Knex, userId: number, month: number, year: number, joining: string | null) {
  const limit = `${year}-${pad(month)}-${pad(daysIn(year, month))}`;
  const reqs = await db('hr_leave_requests').where({ user_id: userId, status: 'approved' }).where('start_date', '<=', addDays(limit, 7)).orderBy('start_date')
    .select('type', 'start_date', 'end_date', 'is_unpaid', 'is_half_day', 'days');
  const daily = new Map<string, { type: string; unpaid: boolean; weight: number }>();
  for (const r of reqs) {
    const weight = Number(r.is_half_day) || n(r.days) === 0.5 ? 0.5 : 1;
    for (let d = ymd(r.start_date); d <= ymd(r.end_date); d = addDays(d, 1)) daily.set(d, { type: String(r.type).toLowerCase().trim(), unpaid: Boolean(Number(r.is_unpaid)), weight });
  }
  const isWorking = await workingDayChecker(db, `${year - 1}-12-01`, addDays(limit, 40));
  const sandwich = new Set<string>();
  for (let d = `${year}-01-01`; d <= limit; d = addDays(d, 1)) {
    if (isWorking(d)) continue;
    let p = addDays(d, -1); while (!isWorking(p)) p = addDays(p, -1);
    let x = addDays(d, 1); while (!isWorking(x)) x = addDays(x, 1);
    if (daily.has(p) && daily.has(x)) sandwich.add(d);
  }
  const allowed = await allowances(db, userId, joining);
  const used = { sl: 0, cl: 0, pl: 0, lop: 0 };
  let lop = 0;
  // HRMS also walked leave from earlier years against this year's balances; only this year's dates are drawn here
  const dates = [...new Set([...daily.keys(), ...sandwich])].filter((d) => d >= `${year}-01-01`).sort();
  for (const d of dates) {
    let order: (keyof typeof used)[] = ['sl', 'cl', 'pl', 'lop']; let left = 1;
    if (!sandwich.has(d)) {
      const l = daily.get(d)!; left = l.weight;
      if (l.unpaid) order = [];
      else if (l.type.includes('sick') || l.type === 'sl') order = ['sl', 'cl', 'pl', 'lop'];
      else if (l.type.includes('casual') || l.type === 'cl' || l.type === 'personal') order = ['cl', 'pl', 'sl', 'lop'];
      else order = ['pl', 'cl', 'sl', 'lop'];
    }
    let dayLop = 0;
    for (const k of order) {
      if (left <= 0) break;
      const take = Math.min(left, Math.max(0, allowed[k] - used[k]));
      if (take > 0) { used[k] += take; left -= take; if (k === 'lop') dayLop += take; }
    }
    if (left > 0) { used.lop += left; dayLop += left; }
    if (Number(d.slice(5, 7)) === month && d.slice(0, 4) === String(year)) lop += dayLop;
  }
  return lop;
}

// HRMS getMonthlyAbsentDays: working days in [start, end] with no punch, leave or WFH count 1; a short (<4h) day 1; a half day 0.5.
// A weekend or holiday between two full absences in the same pay period counts 1 more.
export async function monthAbsentDays(db: Knex, userId: number, month: number, year: number, startDay: number, endDay: number) {
  const from = `${year}-${pad(month)}-01`; const to = `${year}-${pad(month)}-${pad(daysIn(year, month))}`;
  const isWorking = await workingDayChecker(db, from, to);
  const attended = new Set((await db('hr_attendance_punches').where('user_id', userId).whereBetween('date', [from, to]).distinct('date').pluck('date')).map(ymd));
  const daily = await db('hr_attendance_daily').where('user_id', userId).whereBetween('date', [from, to]).whereIn('status', ['half_day', 'absent']).select('date', 'status');
  const halfDay = new Set(daily.filter((r: any) => r.status === 'half_day').map((r: any) => ymd(r.date)));
  const shortDay = new Set(daily.filter((r: any) => r.status === 'absent').map((r: any) => ymd(r.date)));
  const ranges = [
    ...(await db('hr_leave_requests').where({ user_id: userId, status: 'approved' }).where('start_date', '<=', to).where('end_date', '>=', from).select('start_date', 'end_date')),
    ...(await db('hr_wfh_requests').where({ user_id: userId, status: 'approved' }).where('start_date', '<=', to).where('end_date', '>=', from).select('start_date', 'end_date')),
  ].map((r: any) => [ymd(r.start_date), ymd(r.end_date)]);
  const covered = (d: string) => ranges.some(([s, e]) => d >= s && d <= e);
  const day = (k: number) => `${year}-${pad(month)}-${pad(k)}`;
  const full = new Set<string>(); let absent = 0;
  for (let k = startDay; k <= endDay; k++) {
    const d = day(k);
    if (!isWorking(d) || covered(d)) continue;
    if (!attended.has(d) || shortDay.has(d)) { absent += 1; full.add(d); } else if (halfDay.has(d)) absent += 0.5;
  }
  const sandwiched = new Set<string>();
  for (let k = startDay; k <= endDay; k++) {
    const d = day(k); if (isWorking(d)) continue;
    let p = k; do { p--; } while (p >= startDay && !isWorking(day(p)));
    let x = k; do { x++; } while (x <= endDay && !isWorking(day(x)));
    if (p >= startDay && x <= endDay && full.has(day(p)) && full.has(day(x))) { absent += 1; sandwiched.add(d); }
  }
  return { absent, sandwiched };
}

// HRMS applyAbsenceToLopBalance: the change in absent days moves the year's used LOP, never below 0
async function moveLop(db: Knex, userId: number, year: number, delta: number) {
  await ensureBalance(db, userId, year);
  const b = await db('hr_leave_balances').where({ user_id: userId, year }).first('id', 'used_lop');
  await db('hr_leave_balances').where({ id: b.id }).update({ used_lop: Math.max(0, n(b.used_lop) + delta) });
}

// The CTC in force for a month: the latest history entry on or before it, else the salary structure
async function ctcFor(db: Knex, userId: number, month: number, year: number) {
  const h = await db('hr_salary_history').where('user_id', userId)
    .where((q) => q.where('effective_from_year', '<', year).orWhere((q2) => q2.where('effective_from_year', year).where('effective_from_month', '<=', month)))
    .orderBy('effective_from_year', 'desc').orderBy('effective_from_month', 'desc').first('ctc');
  if (h) return n(h.ctc);
  const s = await db('hr_salary_structures').where('user_id', userId).first('ctc');
  if (s) return n(s.ctc);
  const first = await db('hr_salary_history').where('user_id', userId).orderBy('effective_from_year').orderBy('effective_from_month').first();
  throw new PayrollError(400, first
    ? `This employee is only paid from ${monthName(first.effective_from_month)} ${first.effective_from_year} onward — no CTC/salary is set for ${monthName(month)} ${year}.`
    : 'No salary/CTC has ever been set for this employee — set one before requesting a payslip.');
}

// HRMS calculateAndSaveInternal: compute one month and save it (the release flag is kept)
export async function calculateMonth(db: Knex, userId: number, month: number, year: number) {
  const p = await profile(db, userId); if (!p) throw new PayrollError(404, 'Employee not found');
  const joining = joiningOf(p);
  if (joining && `${year}-${pad(month)}` < joining.slice(0, 7)) {
    throw new PayrollError(400, `Employee joined on ${fmtDay(joining)} — no payslip can be generated before their joining month (${monthName(Number(joining.slice(5, 7)))} ${joining.slice(0, 4)}).`);
  }
  const now = today(); const total = daysIn(year, month);
  const isCurrent = now.slice(0, 7) === `${year}-${pad(month)}`;
  const startDay = joining && joining.slice(0, 7) === `${year}-${pad(month)}` ? Number(joining.slice(8, 10)) : 1;
  const endDay = isCurrent ? Math.max(1, Number(now.slice(8, 10)) - 1) : total;
  const worked = Math.max(1, endDay - startDay + 1);
  const proration = worked < total ? worked / total : 1;

  const ctc = await ctcFor(db, userId, month, year);
  const fullGross = r2(ctc / 12); const gross = r2(fullGross * proration); const parts = salaryParts(gross);
  const perDay = fullGross / total;

  const adj = await db('hr_leave_adjustments').where({ user_id: userId, year, month }).first('lop_days');
  // An admin's LOP figure for the month overrides the computed one; blank means calculate (HRMS)
  const lopDays = adj?.lop_days != null ? n(adj.lop_days) : await monthLopDays(db, userId, month, year, joining);
  const { absent } = await monthAbsentDays(db, userId, month, year, startDay, endDay);
  const prev = await db('hr_payroll_months').where({ user_id: userId, year, month }).first('absent_days');
  const delta = absent - n(prev?.absent_days);
  if (Math.abs(delta) > 0.001) await moveLop(db, userId, year, delta);

  const from = `${year}-${pad(month)}-01`; const to = `${year}-${pad(month)}-${pad(total)}`;
  const late = n((await db('hr_attendance_daily').where({ user_id: userId, status: 'late' }).whereBetween('date', [from, to]).count({ c: '*' }).first())?.c);
  const reimbursement = r2(n((await db('hr_expenses').where({ user_id: userId, status: 'approved' }).whereBetween('date', [from, to]).sum({ s: 'amount' }).first())?.s));
  const attended = (await db('hr_attendance_punches').where('user_id', userId).whereBetween('date', [from, to]).first('id')) !== undefined;
  const pt = attended ? professionalTax(fullGross) : 0;
  const lopDed = r2(lopDays * perDay); const absDed = r2(absent * perDay);
  const row = {
    lop_days: lopDays, lop_deduction: lopDed, absent_days: absent, absent_deduction: absDed, late_count: late, late_deduction: 0,
    expense_reimbursement: reimbursement, net_salary: r2(gross - (lopDed + absDed + pt) + reimbursement), ctc, monthly_gross: gross,
    basic_monthly: parts.basic, hra_monthly: parts.hra, special_allowance: parts.special, pf_deduction: 0, pt_deduction: pt,
    conveyance: parts.conveyance, medical: parts.medical, other_allowance: parts.other, updated_at: db.fn.now(),
  };
  if (!(await db('hr_payroll_months').where({ user_id: userId, year, month }).update(row))) await db('hr_payroll_months').insert({ user_id: userId, year, month, ...row });
  return row;
}

// HRMS syncSalaryStructure: the structure follows the latest history entry
async function syncStructure(db: Knex, userId: number) {
  const latest = await db('hr_salary_history').where('user_id', userId).orderBy('effective_from_year', 'desc').orderBy('effective_from_month', 'desc').first('ctc');
  if (!latest) { await db('hr_salary_structures').where('user_id', userId).del(); return; }
  await upsertStructure(db, userId, n(latest.ctc));
}
async function upsertStructure(db: Knex, userId: number, ctc: number) {
  const basic = r2(ctc * 0.5); const hra = r2(ctc * 0.25);
  const vals = { ctc, basic, hra, special_allowance: r2(ctc - basic - hra), pf_employee: 0, updated_at: db.fn.now() };
  if (!(await db('hr_salary_structures').where('user_id', userId).update(vals))) await db('hr_salary_structures').insert({ user_id: userId, ...vals });
  await syncLoopSalary(db, userId, ctc);
}
// The HR salary is the real one (decided 7 Dec): Loop's monthly salary, used for task costing, follows CTC / 12.
// Time already logged keeps the hourly rate it was saved with.
const syncLoopSalary = (db: Knex, userId: number, ctc: number) => db('users').where('id', userId).update({ monthly_salary: r2(ctc / 12) });
// Recalculate the current year up to this month, dropping rows first as HRMS did (a dropped month loses its release)
async function regenerateYear(db: Knex, userId: number, fromMonth = 1) {
  const y = Number(today().slice(0, 4)); const m = Number(today().slice(5, 7));
  await db('hr_payroll_months').where({ user_id: userId, year: y }).where('month', '>=', fromMonth).del();
  for (let k = fromMonth; k <= m; k++) await calculateMonth(db, userId, k, y).catch((e) => { if (!(e instanceof PayrollError)) throw e; });
}

// HRMS listPayslips: completed months only, from the joining month, up to the month someone left; numbers re-derived from live data
export async function payslipView(db: Knex, slip: any) {
  const userId = Number(slip.user_id); const month = Number(slip.month); const year = Number(slip.year);
  const p = await profile(db, userId); const joining = joiningOf(p); const total = daysIn(year, month);
  const from = `${year}-${pad(month)}-01`; const to = `${year}-${pad(month)}-${pad(total)}`;
  const joinDay = joining && joining.slice(0, 7) === `${year}-${pad(month)}` ? Number(joining.slice(8, 10)) : 1;
  const proration = total - joinDay + 1 < total ? Math.max(1, total - joinDay + 1) / total : 1;

  // A weekend (not overridden) is a weekly off; otherwise a holiday is a paid holiday; never both
  const holidays = new Set((await db('hr_holidays').whereBetween('date', [from, to]).pluck('date')).map(ymd));
  const overrides = new Set((await db('hr_working_day_overrides').whereBetween('date', [from, to]).pluck('date')).map(ymd));
  const weekend = (d: string) => [0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay()) && !overrides.has(d);
  let weeklyOffs = 0; let paidHolidays = 0;
  for (let k = joinDay; k <= total; k++) {
    const d = `${year}-${pad(month)}-${pad(k)}`;
    if (weekend(d)) weeklyOffs++; else if (holidays.has(d)) paidHolidays++;
  }
  const statuses = await db('hr_attendance_daily').where('user_id', userId).whereBetween('date', [from, to]).pluck('status');
  const daysPresent = statuses.reduce((s: number, st: string) => s + (st === 'half_day' ? 0.5 : st === 'present' || st === 'late' ? 1 : 0), 0);

  const ctc = n(slip.ctc) || n((await db('hr_salary_structures').where('user_id', userId).first('ctc'))?.ctc);
  const fullGross = ctc > 0 ? r2(ctc / 12) : n(slip.monthly_gross);
  const gross = r2(fullGross * proration); const parts = salaryParts(gross); const perDay = fullGross / total;

  const allowed = await allowances(db, userId, joining);
  const bal = await db('hr_leave_balances').where({ user_id: userId, year }).first();
  const taken: Record<string, number> = { sick: 0, personal: 0, vacation: 0, comp_off: 0 };
  for (const r of await db('hr_leave_requests').where({ user_id: userId, status: 'approved' }).where('start_date', '<=', to).where('end_date', '>=', from).select('type', 'start_date', 'end_date', 'days')) {
    const s = ymd(r.start_date); const e = ymd(r.end_date);
    const span = (Date.parse(e) - Date.parse(s)) / 86400000 + 1;
    const inMonth = (Date.parse(e < to ? e : to) - Date.parse(s > from ? s : from)) / 86400000 + 1;
    if (span <= 0 || inMonth <= 0) continue;
    const type = String(r.type).toLowerCase().trim(); taken[type] = (taken[type] ?? 0) + r2(n(r.days) * inMonth / span);
  }
  const adj = await db('hr_leave_adjustments').where({ user_id: userId, year, month }).first();
  const sl = r2(taken.sick + n(adj?.sl_days)); const cl = r2(taken.personal + n(adj?.cl_days)); const pl = r2(taken.vacation + n(adj?.pl_days));
  const coGranted = n((await db('hr_comp_off_grants').where('user_id', userId).whereBetween('work_date', [from, to]).sum({ s: 'days' }).first())?.s);

  const now = today();
  const endDay = now.slice(0, 7) === `${year}-${pad(month)}` ? Number(now.slice(8, 10)) : total;
  const lopDays = adj?.lop_days != null ? n(adj.lop_days) : await monthLopDays(db, userId, month, year, joining);
  const { absent, sandwiched } = await monthAbsentDays(db, userId, month, year, joinDay, endDay);
  for (const d of sandwiched) { if (holidays.has(d)) paidHolidays = Math.max(0, paidHolidays - 1); else weeklyOffs = Math.max(0, weeklyOffs - 1); }
  const lopDed = r2(lopDays * perDay); const absDed = r2(absent * perDay);
  const pt = slip.pt_deduction != null ? n(slip.pt_deduction) : professionalTax(fullGross); const reimb = n(slip.expense_reimbursement);
  const deductions = r2(pt + lopDed + absDed);
  return {
    id: slip.id, user_id: userId, month, year, is_released: Boolean(Number(slip.is_released)),
    employee_name: p?.name ?? null, email: p?.email ?? null, department: p?.department ?? 'Staff', position: p?.designation ?? 'Staff', grade: p?.grade ?? null,
    employee_code: p?.employee_code ?? null, joining_date: joining,
    weekly_offs: weeklyOffs, paid_holidays: r2(paidHolidays + sl + cl + pl), days_present: r2(daysPresent), days_in_month: total,
    sl_balance: Math.max(0, allowed.sl - n(bal?.used_sl)), cl_balance: Math.max(0, allowed.cl - n(bal?.used_cl)), pl_balance: Math.max(0, allowed.pl - n(bal?.used_pl)),
    lop_balance: Math.max(0, allowed.lop - n(bal?.used_lop)), co_balance: Math.max(0, n(bal?.co) - n(bal?.used_co)),
    sl_taken: sl, cl_taken: cl, pl_taken: pl, co_taken: r2(taken.comp_off), co_granted: coGranted,
    ctc, monthly_gross: gross, basic_monthly: parts.basic, hra_monthly: parts.hra, conveyance: parts.conveyance, medical: parts.medical,
    other_allowance: parts.other, special_monthly: parts.special, lop_days: lopDays, absent_days: absent, lop_deduction: lopDed, absent_deduction: absDed,
    late_count: n(slip.late_count), late_deduction: 0, pf_monthly: 0, pt_monthly: pt, expense_reimbursement: reimb, total_deductions: deductions,
    net_salary: r2(gross - deductions + reimb),
  };
}

// ── API: /api/hr-payroll ──
const router = Router();
router.use(authenticate, requireRoles('admin', 'manager', 'employee'));
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
const managers = requireRoles('admin', 'manager');
const admins = requireRoles('admin');

// HRMS checkManagerOwnership
async function mayManage(viewer: AuthRequest['user'], userId: number) {
  if (viewer!.role === 'admin') return;
  const p = await profile(getDB(), userId);
  if (viewer!.role === 'manager' && p && Number(p.hr_manager_id) === viewer!.id) return;
  throw new PayrollError(403, 'Managers can only manage payroll for direct reportees.');
}
const fail = (res: Response, e: unknown, what: string) => {
  if (e instanceof PayrollError) { res.status(e.status).json({ error: e.message }); return; }
  console.error(`Payroll ${what} error:`, e); res.status(500).json({ error: `Failed to ${what}` });
};
const monthYear = (b: any) => {
  const month = Number(b?.month); const year = Number(b?.year);
  if (!(month >= 1 && month <= 12) || !(year >= 2000 && year <= 2100)) throw new PayrollError(400, 'Need a month 1–12 and a year');
  return { month, year };
};
const ctcInput = (v: unknown) => { const c = Number(v); if (!(c > 0 && c < 1e9)) throw new PayrollError(400, 'CTC must be greater than zero'); return r2(c); };

router.get('/my-salary', async (req: AuthRequest, res: Response) => {
  try {
    const s = await getDB()('hr_salary_structures').where('user_id', req.user!.id).first('ctc', 'basic', 'hra', 'special_allowance', 'pf_employee');
    res.json(s && n(s.ctc) ? Object.fromEntries(Object.entries(s).map(([k, v]) => [k, n(v)])) : { ctc: 0 });
  } catch (e) { fail(res, e, 'load your salary'); }
});

// Staff with their current CTC (admins: everyone; managers: direct reportees)
router.get('/structures', managers, async (req: AuthRequest, res: Response) => {
  try {
    const q = getDB()('users as u').leftJoin('hr_employee_profiles as p', 'p.user_id', 'u.id').leftJoin('hr_salary_structures as s', 's.user_id', 'u.id')
      .whereIn('u.role', ['admin', 'manager', 'employee']).whereNull('u.deactivated_at').orderBy('u.name')
      .select('u.id as user_id', 'u.name', 'u.role', 'p.department', 'p.designation', 'p.joining_date', 'p.employee_code', 's.ctc', 's.basic', 's.hra', 's.special_allowance');
    if (req.user!.role === 'manager') q.where('p.hr_manager_id', req.user!.id);
    res.json((await q).map((r: any) => ({ ...r, joining_date: r.joining_date ? ymd(r.joining_date) : null, ctc: r.ctc == null ? null : n(r.ctc),
      basic: n(r.basic), hra: n(r.hra), special_allowance: n(r.special_allowance) })));
  } catch (e) { fail(res, e, 'load salaries'); }
});

router.get('/payslips', async (req: AuthRequest, res: Response) => {
  try {
    const db = getDB(); const now = today(); let y = Number(now.slice(0, 4)); let m = Number(now.slice(5, 7)) - 1; if (m < 1) { m = 12; y--; }
    const q = db('hr_payroll_months as p').join('users as u', 'u.id', 'p.user_id').leftJoin('hr_employee_profiles as e', 'e.user_id', 'u.id')
      .whereRaw('(p.year * 12 + p.month) <= ?', [y * 12 + m]).select('p.*', 'e.joining_date', 'u.deactivated_at', 'u.name')
      .orderBy('p.year', 'desc').orderBy('p.month', 'desc').orderBy('u.name');
    if (req.user!.role !== 'admin') q.where('p.user_id', req.user!.id).where('p.is_released', true);
    const rows = (await q).filter((r: any) => {
      const ym = r.year * 12 + r.month;
      if (r.joining_date) { const j = ymd(r.joining_date); if (ym < Number(j.slice(0, 4)) * 12 + Number(j.slice(5, 7))) return false; }
      if (r.deactivated_at) { const d = ymd(r.deactivated_at); if (ym > Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7))) return false; }
      return true;
    });
    const out = [];
    // PAN and UAN for the printed payslip (admins see everyone's; others only reach their own rows above)
    const ids = [...new Set(rows.map((r: any) => Number(r.user_id)))];
    const enc = ids.length ? await db('hr_employee_profiles').whereIn('user_id', ids).select('user_id', 'sensitive_enc') : [];
    const ids2 = new Map<number, { pan: string | null; uan: string | null }>();
    for (const e of enc) { try { const d = decryptSensitive(Number(e.user_id), e.sensitive_enc); ids2.set(Number(e.user_id), { pan: d.pan ?? null, uan: d.uan ?? null }); } catch { /* a damaged value shows as blank, never blocks the list */ } }
    for (const r of rows) {
      const snap = await db('hr_payslip_snapshots').where({ user_id: r.user_id, year: r.year, month: r.month }).first('data');
      const slip = snap ? { ...JSON.parse(snap.data), id: r.id, is_released: Boolean(Number(r.is_released)), frozen: true } : await payslipView(db, r);
      const k = ids2.get(Number(r.user_id));
      out.push({ ...slip, pan: k?.pan ?? slip.pan ?? null, uan: k?.uan ?? slip.uan ?? null });
    }
    res.json(out);
  } catch (e) { fail(res, e, 'load payslips'); }
});

router.get('/ctc-history', managers, async (req: AuthRequest, res: Response) => {
  try {
    const q = getDB()('hr_salary_history as h').join('users as u', 'u.id', 'h.user_id').leftJoin('hr_employee_profiles as p', 'p.user_id', 'u.id')
      .select('h.*', 'u.name as employee_name').orderBy('h.user_id').orderBy('h.effective_from_year', 'desc').orderBy('h.effective_from_month', 'desc');
    if (req.query.employee_id) q.where('h.user_id', Number(req.query.employee_id));
    if (req.user!.role === 'manager') q.where('p.hr_manager_id', req.user!.id);
    res.json((await q).map((r: any) => ({ ...r, ctc: n(r.ctc) })));
  } catch (e) { fail(res, e, 'load CTC history'); }
});

router.get('/requests', async (req: AuthRequest, res: Response) => {
  try {
    const q = getDB()('hr_payslip_requests as r').join('users as u', 'u.id', 'r.user_id').leftJoin('hr_employee_profiles as p', 'p.user_id', 'u.id')
      .leftJoin('users as rb', 'rb.id', 'r.requested_by').leftJoin('users as rv', 'rv.id', 'r.reviewed_by')
      .select('r.*', 'u.name as employee_name', 'p.department', 'rb.name as requested_by_name', 'rv.name as reviewed_by_name').orderBy('r.requested_at', 'desc').orderBy('r.id', 'desc');
    if (req.user!.role === 'manager') q.where((w) => w.where('r.user_id', req.user!.id).orWhere('p.hr_manager_id', req.user!.id));
    else if (req.user!.role !== 'admin') q.where('r.user_id', req.user!.id);
    res.json(await q);
  } catch (e) { fail(res, e, 'load payslip requests'); }
});

// HRMS set-ctc: upsert the structure, add a history entry, recalculate from the effective month
router.post('/ctc', managers, async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {};
  try {
    const userId = Number(b.employee_id); if (!userId) throw new PayrollError(400, 'Missing required parameters');
    await mayManage(req.user, userId); const ctc = ctcInput(b.ctc);
    const cy = Number(today().slice(0, 4));
    const month = b.effective_from_month ? Number(b.effective_from_month) : 1; const year = b.effective_from_year ? Number(b.effective_from_year) : cy;
    if (!(month >= 1 && month <= 12) || !(year >= 2000 && year <= 2100)) throw new PayrollError(400, 'Invalid effective month');
    const db = getDB();
    await upsertStructure(db, userId, ctc);
    await db('hr_salary_history').insert({ user_id: userId, ctc, effective_from_month: month, effective_from_year: year });
    await regenerateYear(db, userId, year === cy ? month : 1);
    res.json({ ok: true, message: 'CTC updated. Payslips recalculated from effective month.', ctc, effective_from_month: month, effective_from_year: year });
  } catch (e) { fail(res, e, 'set the CTC'); }
});

async function historyOwner(req: AuthRequest) {
  const h = await getDB()('hr_salary_history').where('id', Number(req.params.id)).first('user_id');
  if (!h) throw new PayrollError(404, 'CTC history record not found');
  await mayManage(req.user, Number(h.user_id)); return Number(h.user_id);
}
router.put('/ctc-history/:id', managers, async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {};
  try {
    const userId = await historyOwner(req); const vals: Record<string, number> = { ctc: ctcInput(b.ctc) };
    if (b.effective_from_month != null) vals.effective_from_month = Number(b.effective_from_month);
    if (b.effective_from_year != null) vals.effective_from_year = Number(b.effective_from_year);
    if ((vals.effective_from_month !== undefined && !(vals.effective_from_month >= 1 && vals.effective_from_month <= 12)) || (vals.effective_from_year !== undefined && !(vals.effective_from_year >= 2000 && vals.effective_from_year <= 2100))) throw new PayrollError(400, 'Invalid effective month');
    const db = getDB(); await db('hr_salary_history').where('id', Number(req.params.id)).update(vals);
    await syncStructure(db, userId); await regenerateYear(db, userId);
    res.json({ ok: true, message: 'CTC history updated and payslips regenerated' });
  } catch (e) { fail(res, e, 'update the CTC history'); }
});
router.delete('/ctc-history/:id', managers, async (req: AuthRequest, res: Response) => {
  try {
    const userId = await historyOwner(req); const db = getDB();
    await db('hr_salary_history').where('id', Number(req.params.id)).del();
    await syncStructure(db, userId); await regenerateYear(db, userId);
    res.json({ ok: true, message: 'CTC history entry deleted and payslips regenerated' });
  } catch (e) { fail(res, e, 'delete the CTC history entry'); }
});

router.post('/generate', managers, async (req: AuthRequest, res: Response) => {
  try {
    const userId = Number(req.body?.employee_id); if (!userId) throw new PayrollError(400, 'Missing employee_id, month, or year');
    const { month, year } = monthYear(req.body); await mayManage(req.user, userId);
    await calculateMonth(getDB(), userId, month, year);
    res.json({ ok: true, message: 'Payslip generated successfully' });
  } catch (e) { fail(res, e, 'generate the payslip'); }
});

// Anyone may ask for their own completed month; an admin or manager may ask for a reportee
router.post('/requests', async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {};
  try {
    const { month, year } = monthYear(b); const now = today(); const cy = Number(now.slice(0, 4)); const cm = Number(now.slice(5, 7));
    if (year > cy || (year === cy && month >= cm)) throw new PayrollError(400, 'Cannot request a payslip for the current or a future month.');
    const userId = b.employee_id && req.user!.role !== 'employee' ? Number(b.employee_id) : req.user!.id;
    if (userId !== req.user!.id) await mayManage(req.user, userId);
    const db = getDB();
    if (!(await db('hr_payroll_months').where({ user_id: userId, year, month }).first('id'))) await calculateMonth(db, userId, month, year);
    const vals = { status: 'pending', requested_by: req.user!.id, requested_at: db.fn.now(), reviewed_by: null, reviewed_at: null, admin_notes: null };
    if (!(await db('hr_payslip_requests').where({ user_id: userId, year, month }).update(vals))) await db('hr_payslip_requests').insert({ user_id: userId, year, month, ...vals });
    res.status(201).json({ ok: true, message: 'Payslip requested. An admin will review it before it is released.' });
  } catch (e) { fail(res, e, 'request the payslip'); }
});

// Approval recalculates first, so adjustments made since are included, then releases
router.post('/requests/:id/approve', admins, async (req: AuthRequest, res: Response) => {
  try {
    const db = getDB(); const r = await db('hr_payslip_requests').where('id', Number(req.params.id)).first();
    if (!r) throw new PayrollError(404, 'Payslip request not found');
    await calculateMonth(db, r.user_id, r.month, r.year);
    await db('hr_payroll_months').where({ user_id: r.user_id, year: r.year, month: r.month }).update({ is_released: true });
    await db('hr_payslip_requests').where('id', r.id).update({ status: 'approved', reviewed_by: req.user!.id, reviewed_at: db.fn.now() });
    await createNotification(r.user_id, `Your payslip for ${monthName(r.month)} ${r.year} is ready.`, 'success');
    res.json({ ok: true, message: 'Payslip approved and released to the employee.' });
  } catch (e) { fail(res, e, 'approve the payslip request'); }
});
router.post('/requests/:id/reject', admins, async (req: AuthRequest, res: Response) => {
  try {
    const db = getDB();
    const done = await db('hr_payslip_requests').where('id', Number(req.params.id))
      .update({ status: 'rejected', reviewed_by: req.user!.id, reviewed_at: db.fn.now(), admin_notes: req.body?.notes ? String(req.body.notes).slice(0, 2000) : null });
    if (!done) throw new PayrollError(404, 'Payslip request not found');
    res.json({ ok: true, message: 'Payslip request rejected.' });
  } catch (e) { fail(res, e, 'reject the payslip request'); }
});

// { employee_id, month, year } for one; { month, year, all: true } for everyone (admins)
router.post('/release', managers, async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {};
  try {
    const { month, year } = monthYear(b); const db = getDB();
    if (b.all) {
      if (req.user!.role !== 'admin') throw new PayrollError(403, 'Only admins can release all payslips.');
      await db('hr_payroll_months').where({ month, year }).update({ is_released: true });
      res.json({ ok: true, message: `All payslips released for ${monthName(month)} ${year}` }); return;
    }
    const userId = Number(b.employee_id); if (!userId) throw new PayrollError(400, 'Missing employee_id');
    await mayManage(req.user, userId);
    await db('hr_payroll_months').where({ user_id: userId, month, year }).update({ is_released: true });
    res.json({ ok: true, message: 'Payslip released' });
  } catch (e) { fail(res, e, 'release the payslip'); }
});

router.post('/run', admins, async (req: AuthRequest, res: Response) => {
  try {
    const now = today(); const { month, year } = monthYear({ month: req.body?.month ?? Number(now.slice(5, 7)), year: req.body?.year ?? Number(now.slice(0, 4)) });
    const db = getDB(); let generated = 0;
    for (const userId of await db('hr_salary_structures').pluck('user_id')) {
      await db('hr_payroll_months').where({ user_id: userId, month, year }).del();
      try { await calculateMonth(db, userId, month, year); generated++; } catch (e) { if (!(e instanceof PayrollError)) throw e; }
    }
    res.json({ ok: true, message: `Payroll run for ${generated} employee(s) — ${monthName(month)} ${year}.`, generated, month, year });
  } catch (e) { fail(res, e, 'run payroll'); }
});

router.post('/sync', admins, async (_req: AuthRequest, res: Response) => {
  try {
    const db = getDB(); const ids = await db('hr_salary_structures').pluck('user_id');
    for (const userId of ids) await regenerateYear(db, userId);
    res.json({ ok: true, message: `Payroll synced for ${ids.length} employee(s).`, synced: ids.length });
  } catch (e) { fail(res, e, 'sync payroll'); }
});

export default router;

// ── Import from HRMS (salary_structures, salary_ctc_history, monthly_payroll, payslip_requests) ──
// Rows keep their HRMS id (legacy_id) so a re-run updates them; people not mapped to Loop are skipped and counted.
// Months are imported as HRMS stored them, never recalculated: the stored absent days are what payroll has already charged to LOP.
type Row = Record<string, unknown> & { id: number; employee_id: number };
export interface HrmsPayroll { salary_structures: Row[]; salary_ctc_history: Row[]; monthly_payroll: Row[]; payslip_requests: Row[] }
const PAY_MONEY = ['lop_deduction', 'absent_deduction', 'late_deduction', 'expense_reimbursement', 'net_salary', 'ctc', 'monthly_gross',
  'basic_monthly', 'hra_monthly', 'special_allowance', 'pf_deduction', 'pt_deduction', 'conveyance', 'medical', 'other_allowance'];
export async function importPayroll(db: Knex, src: HrmsPayroll) {
  const counts = { structures: 0, history: 0, months: 0, requests: 0, skipped_unmapped: 0 };
  await db.transaction(async (trx) => {
    const map = new Map<number, number>((await trx('hr_legacy_id_map').where({ source_system: 'hrms', legacy_table: 'users' }).select('legacy_id', 'user_id'))
      .map((m: any) => [Number(m.legacy_id), Number(m.user_id)]));
    const ref = (v: unknown) => (v == null ? null : map.get(Number(v)) ?? null);   // HRMS #1 (system admin) has no Loop user: null
    const when = (v: unknown) => (v ? new Date(String(v)) : null);
    const put = async (table: string, legacy_id: number, natural: Record<string, unknown> | null, row: Record<string, unknown>) => {
      const q = trx(table).where({ legacy_id }); if (natural) q.orWhere(natural);
      const existing = await q.first('id');
      if (existing) await trx(table).where({ id: existing.id }).update({ legacy_id, ...row }); else await trx(table).insert({ legacy_id, ...row });
    };
    for (const s of src.salary_structures) {
      const user_id = map.get(Number(s.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
      await put('hr_salary_structures', s.id, { user_id }, { user_id, ctc: n(s.ctc), basic: n(s.basic), hra: n(s.hra), special_allowance: n(s.special_allowance), pf_employee: n(s.pf_employee) });
      if (n(s.ctc) > 0) await syncLoopSalary(trx, user_id, n(s.ctc));
      counts.structures++;
    }
    for (const h of src.salary_ctc_history) {
      const user_id = map.get(Number(h.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
      await put('hr_salary_history', h.id, null, { user_id, ctc: n(h.ctc), effective_from_month: Number(h.effective_from_month), effective_from_year: Number(h.effective_from_year),
        ...(h.created_at ? { created_at: when(h.created_at) } : {}) });
      counts.history++;
    }
    for (const m of src.monthly_payroll) {
      const user_id = map.get(Number(m.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
      const month = Number(m.month); const year = Number(m.year);
      await put('hr_payroll_months', m.id, { user_id, year, month }, { user_id, year, month, lop_days: n(m.lop_days), absent_days: n(m.absent_days), late_count: Math.round(n(m.late_count)),
        ...Object.fromEntries(PAY_MONEY.map((k) => [k, n(m[k])])), is_released: Boolean(Number(m.is_released ?? 0)) });
      counts.months++;
    }
    for (const r of src.payslip_requests) {
      const user_id = map.get(Number(r.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
      const year = Number(r.year); const month = Number(r.month);
      await put('hr_payslip_requests', r.id, { user_id, year, month }, { user_id, year, month, status: ['pending', 'approved', 'rejected'].includes(String(r.status)) ? r.status : 'pending',
        requested_by: ref(r.requested_by), requested_at: when(r.requested_at), reviewed_by: ref(r.reviewed_by), reviewed_at: when(r.reviewed_at), admin_notes: r.admin_notes ?? null });
      counts.requests++;
    }
  });
  return counts;
}

// After each import run: every imported month is frozen as it shows now. A later run (a newer HRMS backup) refreshes
// the copy, so the final backup taken at shutdown is what stays; once HRMS is retired nothing changes them again.
export async function freezeImportedPayslips(db: Knex) {
  let frozen = 0;
  for (const m of await db('hr_payroll_months').whereNotNull('legacy_id').select('*')) {
    const data = JSON.stringify(await payslipView(db, m));
    const key = { user_id: m.user_id, year: m.year, month: m.month };
    if (!(await db('hr_payslip_snapshots').where(key).update({ data, created_at: db.fn.now() }))) await db('hr_payslip_snapshots').insert({ ...key, data });
    frozen++;
  }
  return frozen;
}
