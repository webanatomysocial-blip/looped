// HR step 3, attendance: clock in/out, daily summaries, attendance corrections (HRMS "regularisations") and work from home.
// HRMS behaviour (attendance.php, regularisations.php, wfh.php), Loop's auth and roles: a manager acts on employees only.
import crypto from 'crypto';
import { Router, Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { Knex } from 'knex';
import { getDB, createNotification } from '../db';
import { authenticate, requireRoles, AuthRequest } from '../middleware/auth';
import { ymd, workingDayChecker, getHrSetting, clientIp } from './masters';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const time = (t: string) => (t.length === 5 ? t + ':00' : t);
const secs = (t: string) => { const [h, m, s] = t.split(':').map(Number); return h * 3600 + m * 60 + (s || 0); };
export const addDays = (date: string, n: number) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

// HRMS runs on office time (TimezoneHelper: Asia/Kolkata), whatever the server's own zone
export function officeNow(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}:${p.second}` };
}

// ── The day rule (HRMS updateDailySummary) ──
export interface DayRules { lateAfter: string; halfDayHours: number; capOut: string }
export async function dayRules(db: Knex): Promise<DayRules> {
  return { lateAfter: (await getHrSetting(db, 'late_threshold')) ?? '09:15:00', halfDayHours: Number((await getHrSetting(db, 'half_day_hours')) ?? 4),
    capOut: (await getHrSetting(db, 'auto_clock_out')) ?? '21:00:00' };
}
// In→out pairs, each out capped at the auto clock-out time. Finished days: under half a shift = absent,
// under a full shift (2 × half) = half_day; otherwise late when the first in is after the late minute, else present.
export function summarise(punches: { entry_type: string; time: string }[], r: DayRules) {
  let total = 0; let first: string | null = null; let last: string | null = null; let open: string | null = null;
  // By clock time, not by save order: an imported or hand-added punch can be saved after a later one
  for (const p of [...punches].sort((x, y) => String(x.time).localeCompare(String(y.time)))) {
    if (p.entry_type === 'in') { open = p.time; first ??= p.time; }
    else if (open !== null) { const out = p.time > r.capOut ? r.capOut : p.time; total += Math.max(0, secs(out) - secs(open)); last = out; open = null; }
  }
  const hours = Math.round(total / 36) / 100;
  const late = !!first && first.slice(0, 5) > r.lateAfter.slice(0, 5);   // HRMS: after 09:15:59
  const done = last !== null;
  const status = done && hours < r.halfDayHours ? 'absent' : done && hours < 2 * r.halfDayHours ? 'half_day' : late ? 'late' : 'present';
  return { status, first_clock_in: first, last_clock_out: last, total_working_hours: hours };
}
// Days stored as late although the earliest clock-in is on time (imported HRMS rows, punches saved out of order):
// re-decide them with the day rule. Only ever lifts a wrong "late"; runs at start-up, a no-op once clean.
export async function repairLateDays(db: Knex): Promise<number> {
  const r = await dayRules(db);
  const rows = await db('hr_attendance_daily').where({ status: 'late' }).select('id', 'user_id', 'date', 'first_clock_in', 'last_clock_out', 'total_working_hours');
  if (!rows.length) return 0;
  const ins = await db('hr_attendance_punches').where({ entry_type: 'in' }).whereIn('user_id', [...new Set(rows.map((x: any) => x.user_id))])
    .groupBy('user_id', 'date').select('user_id', 'date', db.raw('MIN(time) as t'));
  const day = (v: any) => (v instanceof Date ? ymd(v) : String(v).slice(0, 10));
  const earliest = new Map(ins.map((x: any) => [`${x.user_id}|${day(x.date)}`, String(x.t)]));
  let fixed = 0;
  for (const x of rows) {
    const times = [x.first_clock_in, earliest.get(`${x.user_id}|${day(x.date)}`)].filter(Boolean).map(String).sort();
    if (!times.length || times[0].slice(0, 5) > r.lateAfter.slice(0, 5)) continue;
    const hours = Number(x.total_working_hours) || 0, done = x.last_clock_out != null;
    const status = done && hours < r.halfDayHours ? 'absent' : done && hours < 2 * r.halfDayHours ? 'half_day' : 'present';
    await db('hr_attendance_daily').where({ id: x.id }).update({ status, first_clock_in: times[0] });
    fixed++;
  }
  return fixed;
}
async function upsertDay(db: Knex, user_id: number, date: string, row: Record<string, unknown>) {
  if (!(await db('hr_attendance_daily').where({ user_id, date }).update({ ...row, updated_at: db.fn.now() }))) await db('hr_attendance_daily').insert({ user_id, date, ...row });
}
async function refreshDay(db: Knex, userId: number, date: string) {
  const punches = await db('hr_attendance_punches').where({ user_id: userId, date }).orderBy('id');
  if (!punches.length) return 0;
  const s = summarise(punches, await dayRules(db));
  await upsertDay(db, userId, date, s);
  return s.total_working_hours;
}
// A day's punches replaced by one in/out pair (manual override, approved correction)
async function replacePunches(db: Knex, userId: number, date: string, inT: string | null, outT: string | null, note: string) {
  await db('hr_attendance_punches').where({ user_id: userId, date }).delete();
  const session_id = 'manual_' + crypto.randomUUID();
  for (const [entry_type, t] of [['in', inT], ['out', outT]] as const) {
    if (t) await db('hr_attendance_punches').insert({ user_id: userId, date, time: t, entry_type, session_id, verification_method: 'manual', notes: note });
  }
}

// ── Where the clock-in comes from (HRMS verifyAttendanceLocation) ──
const REMOTE = ['wfh', 'remote', 'home', 'field', 'client site'];
function metres(lat1: number, lon1: number, lat2: number, lon2: number) {
  const r = Math.PI / 180; const a = Math.sin((lat2 - lat1) * r / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 2 * Math.asin(Math.sqrt(a)) * 6371000;
}
export function inCidr(ip: string, cidr: string) {
  const [base, bits] = cidr.split('/'); const m = Number(bits); const v4 = /^\d{1,3}(\.\d{1,3}){3}$/;
  if (!bits || !(m >= 0 && m <= 32) || !v4.test(ip) || !v4.test(base)) return false;
  const n = (s: string) => s.split('.').reduce((a, o) => a * 256 + Number(o), 0); const block = 2 ** (32 - m);
  return Math.floor(n(ip) / block) === Math.floor(n(base) / block);
}
type Where = { allowed: true; method: string; ip: string; latitude: number | null; longitude: number | null; accuracy: number | null } | { allowed: false; message: string };
export async function verifyLocation(db: Knex, userId: number, today: string, ip: string, lat: number | null, lng: number | null, acc: number | null): Promise<Where> {
  const wfh = await db('hr_wfh_requests').where({ user_id: userId, status: 'approved' }).where('start_date', '<=', today).where('end_date', '>=', today).first('id');
  const loc = String((await db('hr_employee_profiles').where({ user_id: userId }).first('work_location'))?.work_location ?? '').trim().toLowerCase();
  if (wfh || REMOTE.includes(loc)) return { allowed: true, method: 'wfh', ip, latitude: lat, longitude: lng, accuracy: acc };
  const oLat = Number(process.env.OFFICE_LATITUDE || 17.450328); const oLng = Number(process.env.OFFICE_LONGITUDE || 78.3874); const radius = Number(process.env.OFFICE_RADIUS || 300);
  // Imprecise readings (desktop Wi-Fi positioning) fall through to the office IP check instead of failing
  if (lat !== null && lng !== null && (acc === null || acc <= Number(process.env.MAX_LOCATION_ACCURACY || 1000))
    && metres(lat, lng, oLat, oLng) <= radius + (acc === null ? 0 : Math.min(acc, radius))) return { allowed: true, method: 'gps', ip, latitude: lat, longitude: lng, accuracy: acc };
  const ips: string[] = await db('hr_office_locations').where({ is_active: true }).pluck('public_ip');
  let configured = ips.length > 0; let matched = ips.some((p) => p === ip || p === '*');
  const envIp = process.env.OFFICE_PUBLIC_IP;
  if (!configured && envIp) { configured = true; matched = ip === envIp || inCidr(ip, envIp); }
  if (matched) return { allowed: true, method: 'office_ip', ip, latitude: lat ?? oLat, longitude: lng ?? oLng, accuracy: acc ?? 0 };
  // A missing office configuration never lets anyone clock in from anywhere
  return { allowed: false, message: configured ? 'Clock-in failed. Please make sure you are connected to the office network.' : 'Office network is not configured. Contact administrator.' };
}

// ── API: /api/hr-attendance ──
const router = Router();
const STAFF = ['admin', 'manager', 'employee'];
router.use(authenticate, requireRoles(...STAFF));
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
const managers = requireRoles('admin', 'manager');
// HRMS: 10 clock actions a minute per person (its per-IP limit is left out: the whole office shares one IP)
const clockLimiter = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => 'clock:' + (req as AuthRequest).user!.id, message: { error: 'Too many clock requests. Please wait a minute.' } });

const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const userRow = (id: number) => getDB()('users').where({ id }).first('id', 'name', 'role', 'deactivated_at');
// Loop rule: admins act on anyone, managers on employees only
const mayActOn = (viewer: AuthRequest['user'], target: { role: string } | undefined) => !!target && (viewer!.role === 'admin' || (viewer!.role === 'manager' && target.role === 'employee'));
async function notifyApprovers(requester: { name: string; role: string }, message: string) {
  const ids: number[] = await getDB()('users').whereNull('deactivated_at').where((q) => { q.where('role', 'admin'); if (requester.role === 'employee') q.orWhere('role', 'manager'); }).pluck('id');
  for (const id of ids) await createNotification(id, message, 'info');
}
const MOBILE = ['mobile', 'android', 'iphone', 'ipad', 'ipod', 'blackberry', 'webos', 'windows phone', 'opera mini', 'iemobile'];
const busy = new Set<number>();   // HRMS per-employee lock: one clock action at a time per person (single server)

router.get('/today', async (req: AuthRequest, res: Response) => {
  try {
    const { date } = officeNow();
    const punches = await getDB()('hr_attendance_punches').where({ user_id: req.user!.id, date }).orderBy('id').select('time', 'entry_type', 'verification_method');
    const last = punches[punches.length - 1];
    const day = await getDB()('hr_attendance_daily').where({ user_id: req.user!.id, date }).first();
    res.json({ date, punches, clocked_in: last?.entry_type === 'in', clock_in_time: last?.entry_type === 'in' ? last.time : null, day: day ? { ...day, date: ymd(day.date) } : null });
  } catch { res.status(500).json({ error: 'Failed to load today’s attendance' }); }
});

async function clock(req: AuthRequest, res: Response, type: 'in' | 'out') {
  const me = req.user!.id;
  const ua = String(req.headers['user-agent'] ?? '').toLowerCase();
  if (MOBILE.some((k) => ua.includes(k))) { res.status(403).json({ error: `Clock-${type} from mobile devices is not allowed. Please use a desktop or laptop computer.` }); return; }
  const db = getDB(); const { date, time: now } = officeNow();
  // A missed clock-out the day before no longer blocks today's clock-in (it can be fixed with a correction)
  const where = await verifyLocation(db, me, date, clientIp(req), num(req.body?.latitude), num(req.body?.longitude), num(req.body?.accuracy));
  if (!where.allowed) { res.status(403).json({ error: where.message }); return; }
  if (busy.has(me)) { res.status(409).json({ error: 'Another attendance request is already in progress. Please try again.' }); return; }
  busy.add(me);
  try {
    const out = await db.transaction(async (trx) => {
      const last = await trx('hr_attendance_punches').where({ user_id: me, date }).orderBy('id', 'desc').first('entry_type', 'session_id');
      if (type === 'in' && last?.entry_type === 'in') return { error: 'You are already clocked in.' };
      if (type === 'out' && last?.entry_type !== 'in') return { error: 'You are not clocked in.' };
      await trx('hr_attendance_punches').insert({ user_id: me, date, time: now, entry_type: type, session_id: type === 'in' ? 'session_' + crypto.randomUUID() : last!.session_id,
        ip_address: where.ip, verification_method: where.method, latitude: where.latitude, longitude: where.longitude, accuracy: where.accuracy });
      return { time: now, working_hours: await refreshDay(trx, me, date), verification_method: where.method };
    });
    if ('error' in out) { res.status(409).json(out); return; }
    // Clocking out stops a running task timer
    if (type === 'out') await (await import('../services/tasks')).pauseActiveSession(db, me, 'Stopped at clock-out').catch(() => undefined);
    res.json(out);
  } catch { res.status(500).json({ error: `Clock-${type} failed` }); }
  finally { busy.delete(me); }
}
router.post('/clock-in', clockLimiter, (req: AuthRequest, res) => clock(req, res, 'in'));
router.post('/clock-out', clockLimiter, (req: AuthRequest, res) => clock(req, res, 'out'));

// Daily summaries: admins see everyone, managers everyone but admins, others only themselves
router.get('/days', async (req: AuthRequest, res: Response) => {
  const { from, to } = req.query as Record<string, string>;
  if ((from && !DATE_RE.test(from)) || (to && !DATE_RE.test(to))) { res.status(400).json({ error: 'Dates must be YYYY-MM-DD' }); return; }
  try {
    const q = getDB()('hr_attendance_daily as d').join('users as u', 'u.id', 'd.user_id').select('d.*', 'u.name as user_name', 'u.role as user_role').orderBy('d.date', 'desc').limit(5000);   // a month for the whole team, for the insights charts
    if (req.user!.role === 'employee') q.where('d.user_id', req.user!.id);
    else { if (req.user!.role !== 'admin') q.whereNot('u.role', 'admin'); if (req.query.user_id) q.where('d.user_id', Number(req.query.user_id)); }
    if (from) q.where('d.date', '>=', from); if (to) q.where('d.date', '<=', to);
    res.json((await q).map((d: any) => ({ ...d, date: ymd(d.date), total_working_hours: Number(d.total_working_hours), total_break_time: Number(d.total_break_time) })));
  } catch { res.status(500).json({ error: 'Failed to load attendance' }); }
});

// Manual override (HRMS updateAttendanceSummaryManual): sets the day and replaces its punches with one in/out pair
const STATUSES = ['present', 'late', 'half_day', 'absent'];
router.put('/days', managers, async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {}; const userId = Number(b.user_id); const date = String(b.date ?? '');
  const inT = b.first_clock_in ? String(b.first_clock_in) : null; const outT = b.last_clock_out ? String(b.last_clock_out) : null;
  if (!DATE_RE.test(date) || !STATUSES.includes(b.status) || [inT, outT].some((t) => t && !TIME_RE.test(t))) { res.status(400).json({ error: 'Need user_id, a YYYY-MM-DD date, a status (present, late, half_day, absent) and HH:MM times' }); return; }
  const hours = num(b.total_working_hours) ?? 0;
  if (hours < 0 || hours > 24) { res.status(400).json({ error: 'Working hours must be between 0 and 24' }); return; }
  try {
    if (!mayActOn(req.user, await userRow(userId))) { res.status(403).json({ error: 'You can only change the attendance of people you manage' }); return; }
    await getDB().transaction(async (trx) => {
      await upsertDay(trx, userId, date, { status: b.status, first_clock_in: inT && time(inT), last_clock_out: outT && time(outT), total_working_hours: hours });
      await replacePunches(trx, userId, date, inT && time(inT), outT && time(outT), 'Manual override');
    });
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to update attendance' }); }
});
// HRMS sync_summaries: recompute today's days from the punches
router.post('/days/sync', managers, async (_req, res: Response) => {
  try {
    const db = getDB(); const { date } = officeNow();
    const ids: number[] = await db('hr_attendance_punches').where({ date }).distinct('user_id').pluck('user_id');
    for (const id of ids) await refreshDay(db, id, date);
    res.json({ synced: ids.length });
  } catch { res.status(500).json({ error: 'Sync failed' }); }
});

// ── Attendance corrections (HRMS regularisations) ──
const decision = (b: any) => (['approved', 'rejected'].includes(b?.status) ? b.status as 'approved' | 'rejected' : null);
router.get('/corrections', async (req: AuthRequest, res: Response) => {
  try {
    const q = getDB()('hr_attendance_corrections as c').join('users as u', 'u.id', 'c.user_id').leftJoin('users as d', 'd.id', 'c.decided_by')
      .select('c.*', 'u.name as user_name', 'u.role as user_role', 'd.name as decided_by_name').orderBy('c.created_at', 'desc').orderBy('c.id', 'desc');
    if (req.user!.role === 'employee') q.where('c.user_id', req.user!.id);
    res.json((await q).map((c: any) => ({ ...c, date: ymd(c.date), total_working_hours: Number(c.total_working_hours) })));
  } catch { res.status(500).json({ error: 'Failed to load corrections' }); }
});
router.post('/corrections', async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {}; const date = String(b.date ?? '');
  const inT = time(String(b.first_clock_in || '09:30:00')); const outT = time(String(b.last_clock_out || '18:30:00'));
  if (!DATE_RE.test(date)) { res.status(400).json({ error: 'Date is required (YYYY-MM-DD)' }); return; }
  if (date > officeNow().date) { res.status(400).json({ error: 'You cannot correct a future date' }); return; }
  if (!TIME_RE.test(inT) || !TIME_RE.test(outT)) { res.status(400).json({ error: 'Times must be HH:MM' }); return; }
  try {
    const db = getDB(); const me = req.user!;
    if (await db('hr_attendance_corrections').where({ user_id: me.id, date, status: 'pending' }).first('id')) { res.status(409).json({ error: 'You already have a pending correction request for this date.' }); return; }
    const hours = Math.round(Math.max(0, secs(outT) - secs(inT)) / 36) / 100;
    const reason = String(b.reason ?? '').slice(0, 2000);
    const [id] = await db('hr_attendance_corrections').insert({ user_id: me.id, date, reason, first_clock_in: inT, last_clock_out: outT, total_working_hours: hours });
    await notifyApprovers(me, `${me.name} asked to correct their attendance for ${date} (${inT.slice(0, 5)}–${outT.slice(0, 5)}). Reason: ${reason || '—'}`);
    res.status(201).json({ id: Number(id), date, first_clock_in: inT, last_clock_out: outT, total_working_hours: hours, status: 'pending' });
  } catch { res.status(500).json({ error: 'Failed to submit the correction' }); }
});
// HRMS: admins only. Loop: admins, and managers for employees' requests. Approval rewrites the day as present.
router.put('/corrections/:id', managers, async (req: AuthRequest, res: Response) => {
  const status = decision(req.body);
  if (!status) { res.status(400).json({ error: 'Status must be approved or rejected' }); return; }
  try {
    const db = getDB();
    const c = await db('hr_attendance_corrections').where({ id: Number(req.params.id) }).first();
    if (!c) { res.status(404).json({ error: 'Correction request not found' }); return; }
    if (c.status !== 'pending') { res.status(409).json({ error: `This request was already ${c.status}` }); return; }
    if (!mayActOn(req.user, await userRow(c.user_id))) { res.status(403).json({ error: 'You can only decide requests from people you manage' }); return; }
    const date = ymd(c.date);
    await db.transaction(async (trx) => {
      await trx('hr_attendance_corrections').where({ id: c.id }).update({ status, decided_by: req.user!.id, decided_at: trx.fn.now() });
      if (status === 'approved') {
        await upsertDay(trx, c.user_id, date, { status: 'present', first_clock_in: c.first_clock_in, last_clock_out: c.last_clock_out, total_working_hours: c.total_working_hours, total_break_time: 0 });
        await replacePunches(trx, c.user_id, date, c.first_clock_in, c.last_clock_out, 'Attendance correction');
      }
    });
    await createNotification(c.user_id, `Your attendance correction for ${date} was ${status} by ${req.user!.name}.`, status === 'approved' ? 'success' : 'info');
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to update the correction' }); }
});

// ── Work from home ──
async function workingDays(db: Knex, from: string, to: string) {
  const isWorking = await workingDayChecker(db, from, to); const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWorking(d)) out.push(d);
  return out;
}
router.get('/wfh', async (req: AuthRequest, res: Response) => {
  try {
    const q = getDB()('hr_wfh_requests as w').join('users as u', 'u.id', 'w.user_id').leftJoin('users as a', 'a.id', 'w.approved_by')
      .select('w.*', 'u.name as user_name', 'u.role as user_role', 'a.name as approved_by_name').orderBy('w.start_date', 'desc');
    if (req.user!.role === 'employee') q.where('w.user_id', req.user!.id);
    res.json((await q).map((w: any) => ({ ...w, start_date: ymd(w.start_date), end_date: ymd(w.end_date), approved_by_name: w.approved_by_name ?? w.approved_by_label ?? null })));
  } catch { res.status(500).json({ error: 'Failed to load work-from-home requests' }); }
});
router.post('/wfh', async (req: AuthRequest, res: Response) => {
  const start = String(req.body?.start_date ?? ''); const end = String(req.body?.end_date ?? ''); const reason = String(req.body?.reason ?? '').slice(0, 2000);
  if (!DATE_RE.test(start) || !DATE_RE.test(end)) { res.status(400).json({ error: 'Start date and end date are required.' }); return; }
  if (start > end) { res.status(400).json({ error: 'Start date cannot be after end date.' }); return; }
  if (addDays(start, 92) < end) { res.status(400).json({ error: 'A work-from-home request can cover at most 3 months.' }); return; }
  try {
    const db = getDB(); const me = req.user!;
    const days = (await workingDays(db, start, end)).length;
    if (!days) { res.status(400).json({ error: 'WFH cannot be requested only on weekends or holidays.' }); return; }
    if (await db('hr_wfh_requests').where({ user_id: me.id }).whereNot('status', 'rejected').where('start_date', '<=', end).where('end_date', '>=', start).first('id')) {
      res.status(409).json({ error: 'You have an overlapping WFH request for this date range.' }); return;
    }
    const [id] = await db('hr_wfh_requests').insert({ user_id: me.id, start_date: start, end_date: end, days, reason });
    await notifyApprovers(me, `${me.name} asked to work from home for ${days} day(s), ${start} to ${end}. Reason: ${reason || '—'}`);
    res.status(201).json({ id: Number(id), start_date: start, end_date: end, days, status: 'pending' });
  } catch { res.status(500).json({ error: 'Failed to submit the request' }); }
});
// Approval marks each working day of the range present (HRMS pre-fills 9 hours for days not yet recorded)
router.put('/wfh/:id', managers, async (req: AuthRequest, res: Response) => {
  const status = decision(req.body);
  if (!status) { res.status(400).json({ error: 'Status must be approved or rejected' }); return; }
  try {
    const db = getDB();
    const w = await db('hr_wfh_requests').where({ id: Number(req.params.id) }).first();
    if (!w) { res.status(404).json({ error: 'WFH request not found' }); return; }
    if (!mayActOn(req.user, await userRow(w.user_id))) { res.status(403).json({ error: 'You can only decide requests from people you manage' }); return; }
    await db.transaction(async (trx) => {
      await trx('hr_wfh_requests').where({ id: w.id }).update({ status, approved_by: req.user!.id, approved_by_label: null, updated_at: trx.fn.now() });
      if (status === 'approved') for (const d of await workingDays(trx, ymd(w.start_date), ymd(w.end_date))) {
        if (!(await trx('hr_attendance_daily').where({ user_id: w.user_id, date: d }).update({ status: 'present', updated_at: trx.fn.now() }))) {
          await trx('hr_attendance_daily').insert({ user_id: w.user_id, date: d, status: 'present', total_working_hours: 9 });
        }
      }
    });
    await createNotification(w.user_id, `Your work-from-home request (${ymd(w.start_date)} to ${ymd(w.end_date)}) was ${status} by ${req.user!.name}.`, status === 'approved' ? 'success' : 'info');
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to update the request' }); }
});
// Your own pending request, or (admins, managers for employees) any request
router.delete('/wfh/:id', async (req: AuthRequest, res: Response) => {
  try {
    const db = getDB();
    const w = await db('hr_wfh_requests').where({ id: Number(req.params.id) }).first();
    const own = w && w.user_id === req.user!.id && w.status === 'pending';
    if (!w || !(own || mayActOn(req.user, await userRow(w.user_id)))) { res.status(403).json({ error: 'You cannot delete this request.' }); return; }
    await db('hr_wfh_requests').where({ id: w.id }).delete();
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to delete the request' }); }
});

export default router;

// ── Import from the HRMS backup: stored values as they are (summaries are never recomputed), people through the
// confirmed identity map. Rows of HRMS ids with no Loop user (the deleted ids) are left out, as decided.
export interface HrmsAttendance {
  attendance: { id: number; employee_id: number; date: unknown; time: string; entry_type: string; session_id?: string | null; ip_address?: string | null;
    verification_method?: string | null; latitude?: unknown; longitude?: unknown; accuracy?: unknown; notes?: string | null }[];
  daily_attendance_summary: { id: number; employee_id: number; date: unknown; status: string; first_clock_in: string | null; last_clock_out: string | null; total_working_hours: unknown; total_break_time?: unknown }[];
  attendance_regularisations: { id: number; employee_id: number; date: unknown; reason: string | null; first_clock_in: string; last_clock_out: string; total_working_hours: unknown; status: string; created_at?: unknown }[];
  wfh_requests: { id: number; employee_id: number; start_date: unknown; end_date: unknown; days: number; reason: string | null; status: string; approved_by: number | null; created_at?: unknown }[];
}
export const HRMS_SYSTEM_ADMIN_ID = 1;
export async function importAttendance(db: Knex, src: HrmsAttendance) {
  const counts = { punches: 0, days: 0, corrections: 0, wfh: 0, skipped_unmapped: 0 };
  await db.transaction(async (trx) => {
    const map = new Map<number, number>((await trx('hr_legacy_id_map').where({ source_system: 'hrms', legacy_table: 'users' }).select('legacy_id', 'user_id'))
      .map((m: any) => [Number(m.legacy_id), Number(m.user_id)]));
    const upsert = async (table: string, legacy_id: number, row: Record<string, unknown>) => {
      if (await trx(table).where({ legacy_id }).first('id')) await trx(table).where({ legacy_id }).update(row); else await trx(table).insert({ legacy_id, ...row });
    };
    const t = (v: unknown) => (v == null ? null : String(v).slice(0, 8));
    const n = (v: unknown) => (v == null || v === '' ? null : Number(v));
    const status = (s: string) => (['pending', 'approved', 'rejected'].includes(s) ? s : 'pending');
    for (const p of src.attendance) {
      const user_id = map.get(Number(p.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
      await upsert('hr_attendance_punches', p.id, { user_id, date: ymd(p.date), time: t(p.time), entry_type: p.entry_type, session_id: p.session_id ?? null, ip_address: p.ip_address ?? null,
        verification_method: p.verification_method ?? null, latitude: n(p.latitude), longitude: n(p.longitude), accuracy: n(p.accuracy), notes: p.notes ?? null });
      counts.punches++;
    }
    for (const d of src.daily_attendance_summary) {
      const user_id = map.get(Number(d.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
      // (user, date) is unique: a day Loop already recorded is adopted, not duplicated
      const date = ymd(d.date); const existing = await trx('hr_attendance_daily').where({ legacy_id: d.id }).orWhere({ user_id, date }).first('id');
      const row = { user_id, date, status: d.status, first_clock_in: t(d.first_clock_in), last_clock_out: t(d.last_clock_out), total_working_hours: n(d.total_working_hours) ?? 0, total_break_time: n(d.total_break_time) ?? 0, legacy_id: d.id };
      if (existing) await trx('hr_attendance_daily').where({ id: existing.id }).update(row); else await trx('hr_attendance_daily').insert(row);
      counts.days++;
    }
    for (const c of src.attendance_regularisations) {
      const user_id = map.get(Number(c.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
      await upsert('hr_attendance_corrections', c.id, { user_id, date: ymd(c.date), reason: c.reason, first_clock_in: t(c.first_clock_in), last_clock_out: t(c.last_clock_out),
        total_working_hours: n(c.total_working_hours) ?? 0, status: status(c.status), ...(c.created_at ? { created_at: new Date(String(c.created_at)) } : {}) });
      counts.corrections++;
    }
    for (const w of src.wfh_requests) {
      const user_id = map.get(Number(w.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
      const byAdmin = Number(w.approved_by) === HRMS_SYSTEM_ADMIN_ID;
      await upsert('hr_wfh_requests', w.id, { user_id, start_date: ymd(w.start_date), end_date: ymd(w.end_date), days: w.days, reason: w.reason, status: status(w.status),
        approved_by: w.approved_by == null || byAdmin ? null : map.get(Number(w.approved_by)) ?? null, approved_by_label: byAdmin ? 'Admin (HRMS)' : null,
        ...(w.created_at ? { created_at: new Date(String(w.created_at)) } : {}) });
      counts.wfh++;
    }
  });
  return counts;
}
