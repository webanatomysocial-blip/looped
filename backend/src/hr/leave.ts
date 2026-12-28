// HR step 4, leave: requests with two-stage approval, balances, comp-off and monthly adjustments.
// HRMS behaviour (leaves.php), Loop's auth and roles: a manager acts on employees only.
import { Router, Response } from 'express';
import type { Knex } from 'knex';
import { getDB, createNotification } from '../db';
import { authenticate, requireRoles, AuthRequest } from '../middleware/auth';
import { ymd, workingDayChecker } from './masters';
import { officeNow, addDays } from './attendance';
import { usersOnLeave } from '../services/access';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const LEAVE_TYPES = ['sick', 'personal', 'vacation', 'comp_off'];
const KINDS = ['sl', 'cl', 'pl', 'lop', 'co'] as const;
type Kind = typeof KINDS[number];
type Bal = Record<Kind | `used_${Kind}`, number>;
const half = (v: number) => Math.round(v * 2) / 2;
const n = (v: unknown) => Number(v ?? 0) || 0;

// ── HRMS accrual ──
// Joined before 2026: the months of this year so far. Joined since: months after the 3-month probation.
// Each of SL, CL, PL accrues 4 a year (max 4); LOP 0.5 a month (max 6). No joining date counts as 12 months in.
export const EXISTING_CUTOFF = '2026-01-01';
export function monthsSince(from: string, today: string) {
  const [fy, fm, fd] = from.split('-').map(Number); const [ty, tm, td] = today.split('-').map(Number);
  return Math.max(0, (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0));
}
export function accrual(joining: string | null, today: string) {
  const existing = !!joining && joining < EXISTING_CUTOFF;
  const months = joining ? monthsSince(joining, today) : 12;
  const m = existing ? Number(today.slice(5, 7)) : Math.max(0, months - 3);
  return { each: Math.min(4, Math.round(m * 4 / 12)), lop: Math.min(6, Math.round(m * 0.5)), onProbation: !existing && months < 3 };
}

// Which balance a leave draws from first; what is left falls to LOP (comp-off only ever uses comp-off)
export const isCompOff = (type: string) => /comp/.test(type) || type === 'co';
export function drawOrder(type: string, unpaid: boolean): Kind[] {
  const t = type.toLowerCase().trim();
  if (isCompOff(t)) return ['co'];
  if (unpaid) return ['lop', 'pl', 'cl', 'sl'];
  if (t.includes('sick') || t === 'sl') return ['sl', 'cl', 'pl', 'lop'];
  if (t.includes('casual') || t === 'cl' || t === 'personal') return ['cl', 'pl', 'sl', 'lop'];
  return ['pl', 'cl', 'sl', 'lop'];
}
export function draw(bal: Bal, days: number, order: Kind[]) {
  let left = days;
  for (const k of order) {
    if (left <= 0) break;
    const take = Math.min(left, Math.max(0, bal[k] - bal[`used_${k}`]));
    if (take > 0) { bal[`used_${k}`] += take; left -= take; }
  }
  if (left > 0 && !order.includes('co')) bal.used_lop += left;
  return bal;
}

// Sandwich rule: a weekend or holiday with leave on the working days either side counts as one more leave day
export function sandwichDays(leaveDates: Set<string>, isWorking: (d: string) => boolean, year: number) {
  const out: string[] = [];
  for (let d = `${year}-01-01`; d <= `${year}-12-31`; d = addDays(d, 1)) {
    if (isWorking(d)) continue;
    let p = addDays(d, -1); while (!isWorking(p)) p = addDays(p, -1);
    let x = addDays(d, 1); while (!isWorking(x)) x = addDays(x, 1);
    if (leaveDates.has(p) && leaveDates.has(x)) out.push(d);
  }
  return out;
}

const joiningOf = async (db: Knex, userId: number) => {
  const j = (await db('hr_employee_profiles').where({ user_id: userId }).first('joining_date'))?.joining_date;
  return j ? ymd(j) : null;
};
const balanceRow = (db: Knex, userId: number, year: number) => db('hr_leave_balances').where({ user_id: userId, year }).first();
// HRMS ensureLeaveBalanceRow: a year's row starts at the accrual so far
export async function ensureBalance(db: Knex, userId: number, year: number) {
  if (await balanceRow(db, userId, year)) return;
  const a = accrual(await joiningOf(db, userId), officeNow().date);
  await db('hr_leave_balances').insert({ user_id: userId, year, sl: a.each, cl: a.each, pl: a.each, lop: a.lop });
}
const toBal = (r: any): Bal => Object.fromEntries(KINDS.flatMap((k) => [[k, n(r?.[k])], [`used_${k}`, n(r?.[`used_${k}`])]])) as Bal;

// HRMS recalculateAllLeaveBalances (after a leave is edited or deleted): rebuild a year's "used" from approved leave.
// New rows carry unused CL and PL over from last year. Two HRMS gaps fixed: comp-off leave is counted against
// comp-off (as on approval), and admin month adjustments are kept instead of being wiped.
export async function recalculateBalances(db: Knex, year: number) {
  const today = officeNow().date;
  const people = await db('users as u').leftJoin('hr_employee_profiles as p', 'p.user_id', 'u.id').whereIn('u.role', ['manager', 'employee']).whereNull('u.deactivated_at').select('u.id', 'p.joining_date');
  for (const u of people) {
    if (await balanceRow(db, u.id, year)) continue;
    const a = accrual(u.joining_date ? ymd(u.joining_date) : null, today);
    const prev = await balanceRow(db, u.id, year - 1);
    await db('hr_leave_balances').insert({ user_id: u.id, year, sl: a.each, lop: a.lop,
      cl: a.each + (prev ? Math.max(0, n(prev.cl) - n(prev.used_cl)) : 0), pl: a.each + (prev ? Math.max(0, n(prev.pl) - n(prev.used_pl)) : 0) });
  }
  const bals = new Map<number, Bal>((await db('hr_leave_balances').where({ year })).map((r: any) => [Number(r.user_id), { ...toBal(r), used_sl: 0, used_cl: 0, used_pl: 0, used_lop: 0, used_co: 0 }]));
  const approved = await db('hr_leave_requests').where({ status: 'approved' }).orderBy('start_date').select('user_id', 'type', 'days', 'is_unpaid', 'start_date', 'end_date');
  const leaveDates = new Map<number, Set<string>>();
  for (const r of approved) {
    const s = ymd(r.start_date); const e = ymd(r.end_date); const set = leaveDates.get(r.user_id) ?? new Set<string>(); leaveDates.set(r.user_id, set);
    for (let d = s; d <= e; d = addDays(d, 1)) set.add(d);
    const b = bals.get(Number(r.user_id));
    if (b && Number(s.slice(0, 4)) === year) draw(b, n(r.days), drawOrder(r.type, Boolean(Number(r.is_unpaid))));
  }
  const isWorking = await workingDayChecker(db, `${year - 1}-12-01`, `${year + 1}-01-31`);
  const adj = await db('hr_leave_adjustments').where({ year }).select('user_id', 'sl_days', 'cl_days', 'pl_days');
  // Payroll charges absent days to LOP (HRMS applyAbsenceToLopBalance); a rebuild from leave alone must keep them
  const absences = new Map<number, number>((await db('hr_payroll_months').where({ year }).groupBy('user_id').select('user_id').sum({ d: 'absent_days' })).map((r: any) => [Number(r.user_id), n(r.d)]));
  for (const [userId, b] of bals) {
    for (const _ of sandwichDays(leaveDates.get(userId) ?? new Set(), isWorking, year)) draw(b, 1, ['cl', 'pl', 'sl', 'lop']);
    for (const a of adj.filter((x: any) => Number(x.user_id) === userId)) for (const k of ['sl', 'cl', 'pl'] as const) b[`used_${k}`] = Math.max(0, b[`used_${k}`] + n(a[`${k}_days`]));
    b.used_lop += absences.get(userId) ?? 0;
    await db('hr_leave_balances').where({ user_id: userId, year }).update({ used_sl: b.used_sl, used_cl: b.used_cl, used_pl: b.used_pl, used_lop: b.used_lop, used_co: b.used_co });
  }
}

// HRMS getLeaveBalances: allowance never below the accrual so far; whole days allowed, half days used; used capped at allowed
export function balanceView(row: any, joining: string | null, today: string) {
  const a = accrual(joining, today); const out: Record<string, number> = {};
  for (const k of ['sl', 'cl', 'pl'] as const) out[k] = Math.round(Math.max(n(row?.[k]), a.each));
  out.lop = Math.round(Math.max(n(row?.lop), a.lop)); out.co = half(n(row?.co));
  for (const k of KINDS) { out[`used_${k}`] = Math.min(half(n(row?.[`used_${k}`])), out[k]); out[`remaining_${k}`] = Math.max(0, out[k] - out[`used_${k}`]); }
  return out;
}

// Pending requests whose last day has passed are rejected automatically (HRMS: on every leave request)
export async function autoRejectExpired(db: Knex) {
  const today = officeNow().date;
  const expired = await db('hr_leave_requests').whereIn('status', ['pending', 'manager_approved']).where('end_date', '<', today).select('id', 'user_id', 'end_date', 'created_at');
  for (const r of expired.filter((x: any) => ymd(x.created_at) <= ymd(x.end_date))) {
    await db('hr_leave_requests').where({ id: r.id }).update({ status: 'rejected', status_detail: 'auto_rejected_expired', updated_at: db.fn.now() });
    await createNotification(r.user_id, `Your leave request ending ${ymd(r.end_date)} was automatically rejected because it was not approved before the date passed.`, 'info');
  }
}

// ── API: /api/hr-leave ──
const router = Router();
router.use(authenticate, requireRoles('admin', 'manager', 'employee'));
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
const managers = requireRoles('admin', 'manager');
const userRow = (id: number) => getDB()('users').where({ id }).first('id', 'name', 'role', 'deactivated_at');
const mayActOn = (viewer: AuthRequest['user'], target: { role: string } | undefined) => !!target && (viewer!.role === 'admin' || (viewer!.role === 'manager' && target.role === 'employee'));
const bool = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
async function countDays(db: Knex, from: string, to: string) {
  const isWorking = await workingDayChecker(db, from, to); let c = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWorking(d)) c++;
  return c;
}
const leaveView = (r: any) => ({ ...r, start_date: ymd(r.start_date), end_date: ymd(r.end_date), days: n(r.days), is_unpaid: Boolean(Number(r.is_unpaid)), is_half_day: Boolean(Number(r.is_half_day)),
  approved_by_name: r.approved_by_name ?? r.approved_by_label ?? null });

router.get('/requests', async (req: AuthRequest, res: Response) => {
  try {
    const db = getDB(); await autoRejectExpired(db);
    const q = db('hr_leave_requests as l').join('users as u', 'u.id', 'l.user_id').leftJoin('users as a', 'a.id', 'l.approved_by').leftJoin('users as m', 'm.id', 'l.manager_approved_by')
      .select('l.*', 'u.name as user_name', 'u.role as user_role', 'a.name as approved_by_name', 'm.name as manager_approved_by_name').orderBy('l.created_at', 'desc').orderBy('l.id', 'desc');
    if (req.user!.role === 'employee') q.where('l.user_id', req.user!.id);
    else q.where((w) => { w.whereNot('u.role', 'admin').orWhere('l.user_id', req.user!.id); });   // HRMS: admins' own leave is not in the team list
    res.json((await q).map(leaveView));
  } catch { res.status(500).json({ error: 'Failed to load leave requests' }); }
});

router.post('/requests', async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {}; const me = req.user!;
  const userId = b.user_id && Number(b.user_id) !== me.id ? Number(b.user_id) : me.id;
  const type = String(b.type ?? ''); const start = String(b.start_date ?? ''); const end = String(b.end_date ?? ''); const reason = String(b.reason ?? '').trim().slice(0, 2000);
  const unpaid = bool(b.is_unpaid); const halfDay = bool(b.is_half_day);
  if (!LEAVE_TYPES.includes(type) || !DATE_RE.test(start) || !DATE_RE.test(end) || !reason) { res.status(400).json({ error: 'Type, start date, end date and reason are required' }); return; }
  if (start > end) { res.status(400).json({ error: 'Start date cannot be after end date' }); return; }
  if (addDays(start, 92) < end) { res.status(400).json({ error: 'A leave request can cover at most 3 months' }); return; }
  if (halfDay && start !== end) { res.status(400).json({ error: 'A half day must start and end on the same date' }); return; }
  try {
    const db = getDB();
    const target = await userRow(userId);
    if (!target || target.deactivated_at || (userId !== me.id && !mayActOn(me, target))) { res.status(403).json({ error: 'You cannot request leave for this person' }); return; }
    const working = await countDays(db, start, end);
    if (!working) { res.status(400).json({ error: 'Leave cannot be requested only on weekends or holidays.' }); return; }
    const days = halfDay ? 0.5 : working;
    const today = officeNow().date; const a = accrual(await joiningOf(db, userId), today);
    if (a.onProbation) { res.status(400).json({ error: 'You are on probation (first 3 months) and cannot apply for leave yet.' }); return; }
    // Enough balance for the year of the leave: HRMS compares with approved leave, not the stored "used"
    const year = Number(start.slice(0, 4));
    const approved = await db('hr_leave_requests').where({ user_id: userId, status: 'approved' }).whereBetween('start_date', [`${year}-01-01`, `${year}-12-31`]).select('type', 'days', 'is_unpaid');
    const used = (pred: (r: any) => boolean) => approved.filter(pred).reduce((s: number, r: any) => s + n(r.days), 0);
    const usedLop = used((r) => Boolean(Number(r.is_unpaid)));
    const remLop = Math.max(0, a.lop - usedLop);
    if (unpaid) {
      if (a.lop - usedLop < days) { res.status(400).json({ error: `You do not have enough LOP balance. Remaining: ${a.lop - usedLop} day(s), requested: ${days} day(s).` }); return; }
    } else if (isCompOff(type)) {
      // HRMS checked comp-off against the general balance but took it only from comp-off: checked against comp-off here
      const bal = toBal(await balanceRow(db, userId, year));
      if (bal.co - bal.used_co < days) { res.status(400).json({ error: `You do not have enough comp-off. Remaining: ${bal.co - bal.used_co} day(s).` }); return; }
    } else {
      const row = await balanceRow(db, userId, year);
      const rem = (k: 'sl' | 'cl' | 'pl', t: string) => Math.max(0, Math.max(n(row?.[k]), a.each) - used((r) => r.type === t && !Number(r.is_unpaid)));
      const sl = rem('sl', 'sick'); const cl = rem('cl', 'personal'); const pl = rem('pl', 'vacation');
      if (sl + cl + pl + remLop < days) { res.status(400).json({ error: `You do not have enough combined balance to cover ${days} day(s). Remaining: SL=${Math.round(sl)}, CL=${Math.round(cl)}, PL=${Math.round(pl)}, LOP=${Math.round(remLop)}.` }); return; }
    }
    const managerId = (await db('hr_employee_profiles').where({ user_id: userId }).first('hr_manager_id'))?.hr_manager_id ?? null;
    const [id] = await db('hr_leave_requests').insert({ user_id: userId, type, start_date: start, end_date: end, days, reason, is_unpaid: unpaid, is_half_day: halfDay,
      half_day_session: halfDay ? String(b.half_day_session ?? '').slice(0, 100) : null, half_day_time: halfDay ? String(b.half_day_time ?? '').slice(0, 100) : null, manager_id: managerId });
    const who: number[] = await db('users').whereNull('deactivated_at').where((q) => { q.where('role', 'admin'); if (managerId) q.orWhere('id', managerId); }).pluck('id');
    for (const uid of who) if (uid !== me.id) await createNotification(uid, `${target.name} requested ${days} day(s) of ${type.replace('_', '-')} leave${unpaid ? ' (unpaid)' : ''}, ${start} to ${end}. Reason: ${reason}`, 'info');
    res.status(201).json({ id: Number(id), days, status: 'pending' });
  } catch { res.status(500).json({ error: 'Failed to create the leave request' }); }
});

// Two stages: an employee's reporting manager approves first (manager_approved), an admin gives final approval.
// An admin may approve a pending request directly. Final approval draws the days from the balance.
router.put('/requests/:id/decision', managers, async (req: AuthRequest, res: Response) => {
  const status = req.body?.status; const me = req.user!;
  if (!['approved', 'rejected'].includes(status)) { res.status(400).json({ error: 'Status must be approved or rejected' }); return; }
  try {
    const db = getDB();
    const l = await db('hr_leave_requests').where({ id: Number(req.params.id) }).first();
    if (!l) { res.status(404).json({ error: 'Leave request not found' }); return; }
    if (l.status === 'approved' || l.status === 'rejected') { res.status(409).json({ error: `This leave request was already ${l.status}` }); return; }
    const owner = await userRow(l.user_id);
    if (!mayActOn(me, owner)) { res.status(403).json({ error: 'Managers can only decide leave for employees. Manager and admin leave is decided by an admin.' }); return; }
    if (me.role === 'manager' && l.manager_id && l.manager_id !== me.id && !(await usersOnLeave(db, [Number(l.manager_id)])).length) { res.status(403).json({ error: 'Only the reporting manager can decide this request' }); return; }
    const now = db.fn.now(); let result: string;
    await db.transaction(async (trx) => {
      if (status === 'rejected') {
        await trx('hr_leave_requests').where({ id: l.id }).update({ status: 'rejected', status_detail: 'rejected', approved_by: me.id, approved_by_label: null, approved_at: now, updated_at: now });
        result = 'rejected'; return;
      }
      if (me.role === 'manager') {
        if (l.status !== 'pending') throw Object.assign(new Error('Only pending leave can be approved at this stage.'), { http: 409 });
        await trx('hr_leave_requests').where({ id: l.id }).update({ status: 'manager_approved', status_detail: 'manager_approved', manager_approved_by: me.id, manager_approved_at: now, updated_at: now });
        result = 'manager_approved'; return;
      }
      const both = owner!.role === 'employee' && l.manager_id && l.status === 'pending';
      await trx('hr_leave_requests').where({ id: l.id }).update({ status: 'approved', status_detail: 'approved', approved_by: me.id, approved_by_label: null, approved_at: now, updated_at: now,
        ...(both ? { manager_approved_by: me.id, manager_approved_at: now } : {}) });
      const year = Number(ymd(l.start_date).slice(0, 4));
      await ensureBalance(trx, l.user_id, year);
      const b = draw(toBal(await balanceRow(trx, l.user_id, year)), n(l.days), drawOrder(l.type, Boolean(Number(l.is_unpaid))));
      await trx('hr_leave_balances').where({ user_id: l.user_id, year }).update(Object.fromEntries(KINDS.map((k) => [`used_${k}`, b[`used_${k}`]])));
      result = 'approved';
    });
    const words: Record<string, string> = { approved: 'approved', rejected: 'rejected', manager_approved: 'approved by your manager and is awaiting final approval' };
    await createNotification(l.user_id, `Your leave request (${ymd(l.start_date)} to ${ymd(l.end_date)}) was ${words[result!]} by ${me.name}.`, result! === 'rejected' ? 'info' : 'success');
    res.json({ ok: true, status: result! });
  } catch (e: any) { res.status(e?.http ?? 500).json({ error: e?.http ? e.message : 'Failed to decide the leave request' }); }
});

// Your own pending request, or (admins, managers for employees) any request; balances are then rebuilt for the year
async function ownerOrManager(req: AuthRequest, res: Response) {
  const l = await getDB()('hr_leave_requests').where({ id: Number(req.params.id) }).first();
  if (!l) { res.status(404).json({ error: 'Leave request not found' }); return null; }
  const own = l.user_id === req.user!.id && l.status === 'pending';
  if (!own && !(req.user!.role !== 'employee' && mayActOn(req.user, await userRow(l.user_id)))) {
    res.status(403).json({ error: l.user_id === req.user!.id ? 'This leave request has already been processed and can no longer be changed.' : 'You cannot change this leave request' }); return null;
  }
  return l;
}
router.put('/requests/:id', async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {}; const row: Record<string, unknown> = {};
  if ('type' in b) { if (!LEAVE_TYPES.includes(b.type)) { res.status(400).json({ error: 'Unknown leave type' }); return; } row.type = b.type; }
  if ('reason' in b) { const r = String(b.reason ?? '').trim(); if (!r) { res.status(400).json({ error: 'Reason is required' }); return; } row.reason = r.slice(0, 2000); }
  if ('is_unpaid' in b) row.is_unpaid = bool(b.is_unpaid);
  for (const k of ['start_date', 'end_date']) if (k in b) { if (!DATE_RE.test(String(b[k]))) { res.status(400).json({ error: 'Dates must be YYYY-MM-DD' }); return; } row[k] = b[k]; }
  if (!Object.keys(row).length) { res.status(400).json({ error: 'No fields to update' }); return; }
  try {
    const l = await ownerOrManager(req, res); if (!l) return;
    const db = getDB(); const start = String(row.start_date ?? ymd(l.start_date)); const end = String(row.end_date ?? ymd(l.end_date));
    if (start > end || addDays(start, 92) < end) { res.status(400).json({ error: 'Check the dates: start before end, at most 3 months' }); return; }
    if (Number(l.is_half_day) && start !== end) { res.status(400).json({ error: 'A half day must start and end on the same date' }); return; }
    if (row.start_date || row.end_date) {
      const working = await countDays(db, start, end);
      if (!working) { res.status(400).json({ error: 'Leave cannot be only on weekends or holidays.' }); return; }
      row.days = Number(l.is_half_day) ? 0.5 : working;
    }
    await db.transaction(async (trx) => {
      await trx('hr_leave_requests').where({ id: l.id }).update({ ...row, updated_at: trx.fn.now() });
      for (const y of new Set([Number(ymd(l.start_date).slice(0, 4)), Number(start.slice(0, 4))])) await recalculateBalances(trx, y);
    });
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to update the leave request' }); }
});
router.delete('/requests/:id', async (req: AuthRequest, res: Response) => {
  try {
    const l = await ownerOrManager(req, res); if (!l) return;
    await getDB().transaction(async (trx) => {
      await trx('hr_leave_requests').where({ id: l.id }).delete();
      await recalculateBalances(trx, Number(ymd(l.start_date).slice(0, 4)));
    });
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to delete the leave request' }); }
});

// ── Balances ──
router.get('/balances', async (req: AuthRequest, res: Response) => {
  try {
    const db = getDB(); const today = officeNow().date; const year = Number(req.query.year) || Number(today.slice(0, 4));
    const q = db('users as u').leftJoin('hr_employee_profiles as p', 'p.user_id', 'u.id').leftJoin('hr_leave_balances as b', (j) => { j.on('b.user_id', 'u.id').andOn('b.year', db.raw('?', [year])); })
      .select('u.id as user_id', 'u.name as user_name', 'u.role as user_role', 'p.department', 'p.joining_date', 'b.*').orderBy('u.name');
    if (req.user!.role === 'employee') q.where('u.id', req.user!.id);
    else if (req.query.user_id) q.where('u.id', Number(req.query.user_id));
    else q.whereIn('u.role', ['manager', 'employee']).whereNull('u.deactivated_at');
    res.json((await q).map((r: any) => ({ user_id: r.user_id, user_name: r.user_name, user_role: r.user_role, department: r.department, year,
      ...balanceView(r, r.joining_date ? ymd(r.joining_date) : null, today) })));
  } catch { res.status(500).json({ error: 'Failed to load leave balances' }); }
});
router.put('/balances', managers, async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {}; const userId = Number(b.user_id); const year = Number(b.year);
  const vals = Object.fromEntries(['sl', 'cl', 'pl', 'lop', 'used_sl', 'used_cl', 'used_pl', 'used_lop'].map((k) => [k, Number(b[k] ?? 0)]));
  if (!userId || !(year >= 2000 && year <= 2100) || Object.values(vals).some((v) => !Number.isFinite(v) || v < 0 || v > 366)) { res.status(400).json({ error: 'Need user_id, year and day counts between 0 and 366' }); return; }
  try {
    if (!mayActOn(req.user, await userRow(userId))) { res.status(403).json({ error: 'You can only change balances of people you manage' }); return; }
    const db = getDB();
    if (!(await db('hr_leave_balances').where({ user_id: userId, year }).update(vals))) await db('hr_leave_balances').insert({ user_id: userId, year, ...vals });
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to update the balance' }); }
});

// ── Comp-off: a day worked off-schedule, given back as leave ──
router.get('/comp-off', async (req: AuthRequest, res: Response) => {
  try {
    const q = getDB()('hr_comp_off_grants as g').join('users as u', 'u.id', 'g.user_id').leftJoin('users as b', 'b.id', 'g.granted_by')
      .select('g.*', 'u.name as user_name', 'b.name as granted_by_name').orderBy('g.work_date', 'desc');
    if (req.user!.role === 'employee') q.where('g.user_id', req.user!.id); else if (req.query.user_id) q.where('g.user_id', Number(req.query.user_id));
    res.json((await q).map((g: any) => ({ ...g, work_date: ymd(g.work_date), days: n(g.days), granted_by_name: g.granted_by_name ?? g.granted_by_label ?? null })));
  } catch { res.status(500).json({ error: 'Failed to load comp-off' }); }
});
router.post('/comp-off', managers, async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {}; const userId = Number(b.user_id); const workDate = String(b.work_date ?? ''); const days = b.days === undefined ? 1 : Number(b.days);
  if (!userId || !DATE_RE.test(workDate)) { res.status(400).json({ error: 'Person and work date are required' }); return; }
  if (!(days > 0 && days <= 1)) { res.status(400).json({ error: 'Days must be more than 0 and at most 1 (0.5 for a half day)' }); return; }
  try {
    if (!mayActOn(req.user, await userRow(userId))) { res.status(403).json({ error: 'You can only grant comp-off to people you manage' }); return; }
    await getDB().transaction(async (trx) => {
      await trx('hr_comp_off_grants').insert({ user_id: userId, work_date: workDate, days, reason: b.reason ? String(b.reason).slice(0, 255) : null, granted_by: req.user!.id });
      const year = Number(workDate.slice(0, 4)); await ensureBalance(trx, userId, year);
      await trx('hr_leave_balances').where({ user_id: userId, year }).increment('co', days);
    });
    await createNotification(userId, `You were granted ${days} day(s) of comp-off for working on ${workDate}.`, 'success');
    res.status(201).json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to grant comp-off' }); }
});

// ── Month adjustments (admins set; read by payroll later). SL/CL/PL changes move the year's "used" by the difference. ──
router.get('/adjustments', managers, async (req: AuthRequest, res: Response) => {
  try {
    const year = Number(req.query.year) || Number(officeNow().date.slice(0, 4));
    const q = getDB()('hr_leave_adjustments as a').join('users as u', 'u.id', 'a.user_id').where('a.year', year).select('a.*', 'u.name as user_name').orderBy('u.name').orderBy('a.month');
    if (req.query.user_id) q.where('a.user_id', Number(req.query.user_id));
    res.json(await q);
  } catch { res.status(500).json({ error: 'Failed to load adjustments' }); }
});
router.post('/adjustments', requireRoles('admin'), async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {}; const userId = Number(b.user_id); const year = Number(b.year); const month = Number(b.month);
  const blankLop = b.lop_days === undefined || b.lop_days === null || b.lop_days === '';
  const vals: Record<string, number | null> = Object.fromEntries(['lop_days', 'sl_days', 'cl_days', 'pl_days'].map((k) => [k, Number(b[k] ?? 0)]));
  if (blankLop) vals.lop_days = null;   // blank: payroll calculates LOP itself
  if (!userId || !(year >= 2000 && year <= 2100) || !(month >= 1 && month <= 12) || Object.values(vals).some((v) => v !== null && (!Number.isFinite(v) || Math.abs(v) > 31))) {
    res.status(400).json({ error: 'Need user_id, year, month 1–12 and day counts up to 31' }); return;
  }
  try {
    if (!(await userRow(userId))) { res.status(404).json({ error: 'Person not found' }); return; }
    await getDB().transaction(async (trx) => {
      const prev = await trx('hr_leave_adjustments').where({ user_id: userId, year, month }).first();
      const row = { ...vals, notes: b.notes ? String(b.notes).slice(0, 2000) : null, created_by: req.user!.id, created_by_label: null };
      if (prev) await trx('hr_leave_adjustments').where({ id: prev.id }).update(row); else await trx('hr_leave_adjustments').insert({ user_id: userId, year, month, ...row });
      // HRMS moved the current year's balance; the adjustment's own year is used here
      await ensureBalance(trx, userId, year);
      const bal = await balanceRow(trx, userId, year);
      await trx('hr_leave_balances').where({ id: bal.id }).update(Object.fromEntries((['sl', 'cl', 'pl'] as const).map((k) => [`used_${k}`, Math.max(0, n(bal[`used_${k}`]) + n(vals[`${k}_days`]) - n(prev?.[`${k}_days`]))])));
    });
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to save the adjustment' }); }
});

export default router;

// ── Import from the HRMS backup: stored values kept (balances are not recomputed), people through the identity map ──
export interface HrmsLeave {
  leave_requests: { id: number; employee_id: number; type: string; start_date: unknown; end_date: unknown; days: unknown; reason: string | null; status: string; status_detail?: string | null;
    is_unpaid: unknown; approved_by: number | null; manager_approved_by: number | null; manager_id: number | null; approved_at?: unknown; manager_approved_at?: unknown; created_at?: unknown;
    is_half_day?: unknown; half_day_session?: string | null; half_day_time?: string | null }[];
  leave_balances: ({ id: number; employee_id: number; year: number; quarter?: number } & Partial<Record<Kind | `used_${Kind}`, unknown>>)[];
  comp_off_grants: { id: number; employee_id: number; work_date: unknown; days: unknown; reason: string | null; granted_by: number | null; created_at?: unknown }[];
  leave_month_adjustments: { id: number; employee_id: number; year: number; month: number; lop_days: unknown; sl_days: unknown; cl_days: unknown; pl_days: unknown; notes: string | null; created_by: number | null; created_at?: unknown }[];
}
const HRMS_SYSTEM_ADMIN_ID = 1;
export async function importLeave(db: Knex, src: HrmsLeave) {
  const counts = { requests: 0, balances: 0, comp_off: 0, adjustments: 0, skipped_unmapped: 0 };
  await db.transaction(async (trx) => {
    const map = new Map<number, number>((await trx('hr_legacy_id_map').where({ source_system: 'hrms', legacy_table: 'users' }).select('legacy_id', 'user_id'))
      .map((m: any) => [Number(m.legacy_id), Number(m.user_id)]));
    const actor = (legacy: number | null) => (legacy == null ? { id: null, label: null } : Number(legacy) === HRMS_SYSTEM_ADMIN_ID ? { id: null, label: 'Admin (HRMS)' } : { id: map.get(Number(legacy)) ?? null, label: null });
    const when = (v: unknown) => (v ? new Date(String(v)) : null);
    // Natural keys are unique too: a Loop row for the same person and period is adopted, not duplicated
    const put = async (table: string, legacy_id: number, natural: Record<string, unknown> | null, row: Record<string, unknown>) => {
      const q = trx(table).where({ legacy_id }); if (natural) q.orWhere(natural);
      const existing = await q.first('id');
      if (existing) await trx(table).where({ id: existing.id }).update({ legacy_id, ...row }); else await trx(table).insert({ legacy_id, ...row });
    };
    for (const l of src.leave_requests) {
      const user_id = map.get(Number(l.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
      const a = actor(l.approved_by); const m = actor(l.manager_approved_by);
      await put('hr_leave_requests', l.id, null, { user_id, type: l.type, start_date: ymd(l.start_date), end_date: ymd(l.end_date), days: n(l.days), reason: l.reason ?? '', status: l.status,
        status_detail: l.status_detail ?? null, is_unpaid: Boolean(Number(l.is_unpaid)), is_half_day: Boolean(Number(l.is_half_day ?? 0)), half_day_session: l.half_day_session || null, half_day_time: l.half_day_time || null,
        manager_id: l.manager_id == null ? null : map.get(Number(l.manager_id)) ?? null, manager_approved_by: m.id, manager_approved_at: when(l.manager_approved_at),
        approved_by: a.id, approved_by_label: a.label, approved_at: when(l.approved_at), ...(l.created_at ? { created_at: when(l.created_at) } : {}) });
      counts.requests++;
    }
    for (const b of src.leave_balances) {
      const user_id = map.get(Number(b.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
      await put('hr_leave_balances', b.id, { user_id, year: b.year }, { user_id, year: b.year, ...Object.fromEntries(KINDS.flatMap((k) => [[k, n(b[k])], [`used_${k}`, n(b[`used_${k}`])]])) });
      counts.balances++;
    }
    for (const g of src.comp_off_grants) {
      const user_id = map.get(Number(g.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
      const a = actor(g.granted_by);
      await put('hr_comp_off_grants', g.id, null, { user_id, work_date: ymd(g.work_date), days: n(g.days), reason: g.reason, granted_by: a.id, granted_by_label: a.label, ...(g.created_at ? { created_at: when(g.created_at) } : {}) });
      counts.comp_off++;
    }
    for (const j of src.leave_month_adjustments) {
      const user_id = map.get(Number(j.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
      const a = actor(j.created_by);
      await put('hr_leave_adjustments', j.id, { user_id, year: j.year, month: j.month }, { user_id, year: j.year, month: j.month, lop_days: j.lop_days == null ? null : n(j.lop_days), sl_days: n(j.sl_days), cl_days: n(j.cl_days), pl_days: n(j.pl_days),
        notes: j.notes, created_by: a.id, created_by_label: a.label, ...(j.created_at ? { created_at: when(j.created_at) } : {}) });
      counts.adjustments++;
    }
  });
  return counts;
}
