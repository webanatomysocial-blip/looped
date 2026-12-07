// HR step 2, masters: holidays, working-day overrides, office location/IP sync, HR settings.
// HRMS data and behaviour (holidays.php, office_sync.php, attendance_rules), Loop's auth and roles.
import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import type { Knex } from 'knex';
import { getDB } from '../db';
import { authenticate, requireRoles, AuthRequest } from '../middleware/auth';
import { HR_HOLIDAY_TYPES } from './schema';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// DATE columns come back as strings (SQLite) or local-midnight Dates (mysql2)
export const ymd = (v: unknown): string => {
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  return String(v ?? '').slice(0, 10);
};

// ── Working-day rule, shared by attendance and leave ──
// HRMS: Saturday and Sunday are off (hard-coded), unless the date is a working-day override; holidays are off.
export async function workingDayChecker(db: Knex, from: string, to: string): Promise<(date: string) => boolean> {
  const holidays = new Set((await db('hr_holidays').whereBetween('date', [from, to]).pluck('date')).map(ymd));
  const overrides = new Set((await db('hr_working_day_overrides').whereBetween('date', [from, to]).pluck('date')).map(ymd));
  return (date: string) => {
    const dow = new Date(date + 'T00:00:00Z').getUTCDay();   // 0 = Sun, 6 = Sat
    if ((dow === 0 || dow === 6) && !overrides.has(date)) return false;
    return !holidays.has(date);
  };
}

export async function getHrSetting(db: Knex, key: string): Promise<string | null> {
  return (await db('hr_settings').where({ key }).first('value'))?.value ?? null;
}

// ── API: /api/hr-masters ──
const router = Router();
const OFFICE_HEALTHY_MINUTES = 30;   // HRMS: synced within 30 minutes = healthy

// The caller's public IP. Hostinger's proxy appends the address it saw as the LAST X-Forwarded-For entry; entries to
// its left come from the client and can be forged, so only that last one is used, and only when the request reached us
// through a proxy on this host or private network. Attendance trusts this to mean "in the office".
const PRIVATE_PEER = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd)/;
export function clientIp(req: Request): string {
  const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const hops = String(req.headers['x-forwarded-for'] ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  return (PRIVATE_PEER.test(peer) && hops.length ? hops[hops.length - 1] : peer).replace(/^::ffff:/, '');
}

async function syncOffice(ip: string, source: string, actorId: number | null) {
  const db = getDB();
  return db.transaction(async (trx) => {
    const office = await trx('hr_office_locations').where({ is_active: true }).orderBy('id', 'desc').first();
    const prevIp: string = office?.public_ip ?? '0.0.0.0';
    let changed = prevIp !== ip;
    const now = new Date();
    if (office) await trx('hr_office_locations').where({ id: office.id }).update({ public_ip: ip, last_sync_at: now, sync_source: source });
    else {
      // HRMS fills the first row's position from OFFICE_LATITUDE/LONGITUDE/RADIUS, with its own defaults
      await trx('hr_office_locations').insert({ name: 'Main Office', public_ip: ip, latitude: Number(process.env.OFFICE_LATITUDE || 17.450328),
        longitude: Number(process.env.OFFICE_LONGITUDE || 78.3874), radius_meters: Number(process.env.OFFICE_RADIUS || 500), last_sync_at: now, sync_source: source, is_active: true });
      changed = true;
    }
    await trx('hr_office_syncs').insert({ user_id: actorId, sync_source: source, previous_ip: prevIp, new_ip: ip, ip_changed: changed });
    return { current_ip: ip, previous_ip: prevIp, ip_changed: changed, sync_source: source, updated_at: now };
  });
}

// Heartbeat agent: no login; timestamp + HMAC-SHA256(OFFICE_SYNC_SECRET, timestamp + raw body), max 60 s skew (HRMS rules)
// Mounted in server.ts with express.raw before the JSON parser: the signature covers the exact bytes the agent sent.
export async function officeSyncAgent(req: Request, res: Response) {
  const secret = process.env.OFFICE_SYNC_SECRET;
  const ts = String(req.headers['x-office-sync-timestamp'] ?? '');
  const sig = String(req.headers['x-office-sync-signature'] ?? '');
  const skew = Number(process.env.OFFICE_SYNC_MAX_SKEW_SECONDS || 60);
  if (!secret || !/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > skew) { res.status(401).json({ error: 'Invalid or expired sync request' }); return; }
  const body = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  const expected = crypto.createHmac('sha256', secret).update(ts + body).digest('hex');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) { res.status(401).json({ error: 'Invalid sync signature' }); return; }
  try { res.json(await syncOffice(clientIp(req), 'cron_agent', null)); } catch { res.status(500).json({ error: 'Sync failed' }); }
}

router.use(authenticate, requireRoles('admin', 'manager', 'employee'));
const managers = requireRoles('admin', 'manager');

// Holidays: every staff member reads; admins and managers change
router.get('/holidays', async (_req, res: Response) => {
  try { res.json((await getDB()('hr_holidays').orderBy('date')).map((h: any) => ({ ...h, date: ymd(h.date) }))); }
  catch { res.status(500).json({ error: 'Failed to retrieve holidays' }); }
});

function holidayInput(b: any, partial: boolean): { error?: string; row?: Record<string, unknown> } {
  const row: Record<string, unknown> = {};
  if ('name' in b || !partial) { const n = String(b.name ?? '').trim(); if (!n) return { error: 'Name is required' }; row.name = n.slice(0, 255); }
  if ('date' in b || !partial) { if (!DATE_RE.test(String(b.date ?? ''))) return { error: 'Date must be YYYY-MM-DD' }; row.date = b.date; }
  if ('type' in b || !partial) { const t = b.type ?? 'public'; if (!(HR_HOLIDAY_TYPES as readonly string[]).includes(t)) return { error: 'Type must be public, company or optional' }; row.type = t; }
  if ('description' in b) row.description = b.description ? String(b.description).slice(0, 2000) : null;
  return Object.keys(row).length ? { row } : { error: 'No fields to update' };
}
router.post('/holidays', managers, async (req: AuthRequest, res: Response) => {
  const { error, row } = holidayInput(req.body ?? {}, false);
  if (error) { res.status(400).json({ error }); return; }
  try { const [id] = await getDB()('hr_holidays').insert(row!); res.status(201).json({ id: Number(id) }); }
  catch { res.status(500).json({ error: 'Failed to create holiday' }); }
});
router.put('/holidays/:id', managers, async (req: AuthRequest, res: Response) => {
  const { error, row } = holidayInput(req.body ?? {}, true);
  if (error) { res.status(400).json({ error }); return; }
  try {
    const n = await getDB()('hr_holidays').where({ id: Number(req.params.id) }).update({ ...row, updated_at: getDB().fn.now() });
    if (!n) { res.status(404).json({ error: 'Holiday not found' }); return; }
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to update holiday' }); }
});
router.delete('/holidays/:id', managers, async (req: AuthRequest, res: Response) => {
  try {
    if (!(await getDB()('hr_holidays').where({ id: Number(req.params.id) }).delete())) { res.status(404).json({ error: 'Holiday not found' }); return; }
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to delete holiday' }); }
});

// Working-day overrides: a weekend worked as a normal day (a holiday given elsewhere in exchange)
router.get('/working-days', async (_req, res: Response) => {
  try { res.json((await getDB()('hr_working_day_overrides').orderBy('date')).map((o: any) => ({ ...o, date: ymd(o.date) }))); }
  catch { res.status(500).json({ error: 'Failed to retrieve working day overrides' }); }
});
router.post('/working-days', managers, async (req: AuthRequest, res: Response) => {
  const date = String(req.body?.date ?? ''); const reason = req.body?.reason ? String(req.body.reason).slice(0, 255) : null;
  if (!DATE_RE.test(date)) { res.status(400).json({ error: 'Date must be YYYY-MM-DD' }); return; }
  try {
    const db = getDB();
    // HRMS: saving the same date again only updates the reason
    if (await db('hr_working_day_overrides').where({ date }).first()) await db('hr_working_day_overrides').where({ date }).update({ reason });
    else await db('hr_working_day_overrides').insert({ date, reason, created_by: req.user!.id });
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to save working day override' }); }
});
router.delete('/working-days/:id', managers, async (req: AuthRequest, res: Response) => {
  try {
    if (!(await getDB()('hr_working_day_overrides').where({ id: Number(req.params.id) }).delete())) { res.status(404).json({ error: 'Override not found' }); return; }
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to remove working day override' }); }
});

// Office network: status with the last 5 syncs, and manual sync from the office (admins and managers)
router.get('/office', managers, async (_req, res: Response) => {
  try {
    const db = getDB();
    const office = await db('hr_office_locations').where({ is_active: true }).orderBy('id', 'desc').first();
    if (!office) { res.json({ status: 'stale', current_ip: null, last_sync_at: null, sync_source: 'none', recent_syncs: [] }); return; }
    const last = office.last_sync_at ? new Date(office.last_sync_at).getTime() : 0;
    const history = await db('hr_office_syncs as s').leftJoin('users as u', 'u.id', 's.user_id').orderBy('s.id', 'desc').limit(5)
      .select('s.created_at as at', 's.sync_source as source', 's.new_ip as ip', 's.ip_changed', 'u.name as actor_name');
    const recent = history.map((h: any) => ({ at: h.at, source: h.source, ip: h.ip, ip_changed: Boolean(h.ip_changed),
      performed_by: h.source === 'cron_agent' ? 'Heartbeat Agent' : (h.actor_name ?? (h.source === 'admin_manual' ? 'Admin' : h.source === 'manager_manual' ? 'Manager' : 'Unknown')) }));
    res.json({ status: (Date.now() - last) / 60000 <= OFFICE_HEALTHY_MINUTES ? 'healthy' : 'stale', current_ip: office.public_ip, last_sync_at: office.last_sync_at,
      last_sync_by: recent[0]?.performed_by ?? null, sync_source: office.sync_source ?? 'cron_agent', office_name: office.name ?? 'Main Office', recent_syncs: recent });
  } catch { res.status(500).json({ error: 'Failed to retrieve office status' }); }
});
router.post('/office/sync', managers, async (req: AuthRequest, res: Response) => {
  try { res.json(await syncOffice(clientIp(req), req.user!.role === 'admin' ? 'admin_manual' : 'manager_manual', req.user!.id)); }
  catch { res.status(500).json({ error: 'Sync failed' }); }
});

export default router;

// ── Import from the HRMS backup (idempotent by legacy_id; HRMS users resolved through the confirmed identity map) ──
export interface HrmsMasters {
  holidays: { id: number; name: string; date: unknown; type: string | null; description: string | null }[];
  working_day_overrides: { id: number; date: unknown; reason: string | null; created_by: number | null }[];
  office_locations: { id: number; name: string; public_ip: string; latitude: number | string; longitude: number | string; radius_meters: number; is_active: number | boolean; last_sync_at: unknown; sync_source: string | null }[];
  attendance_rules: { id: number; rule_key: string; rule_value: string; description: string | null }[];
}
export async function importMasters(db: Knex, src: HrmsMasters) {
  const counts = { holidays: 0, working_day_overrides: 0, office_locations: 0, settings: 0 };
  await db.transaction(async (trx) => {
    const userFor = async (legacy: number | null) => (legacy == null ? null
      : (await trx('hr_legacy_id_map').where({ source_system: 'hrms', legacy_table: 'users', legacy_id: legacy }).first('user_id'))?.user_id ?? null);
    const upsert = async (table: string, where: Record<string, unknown>, row: Record<string, unknown>) => {
      if (await trx(table).where(where).first()) await trx(table).where(where).update(row); else await trx(table).insert({ ...where, ...row });
    };
    for (const h of src.holidays) {
      const type = (HR_HOLIDAY_TYPES as readonly string[]).includes(h.type ?? '') ? h.type : 'public';
      await upsert('hr_holidays', { legacy_id: h.id }, { name: h.name, date: ymd(h.date), type, description: h.description || null }); counts.holidays++;
    }
    for (const o of src.working_day_overrides) {
      // The date is unique: a Loop-entered override for the same date is adopted, not duplicated
      const date = ymd(o.date);
      const existing = await trx('hr_working_day_overrides').where({ legacy_id: o.id }).orWhere({ date }).first();
      const row = { date, reason: o.reason, created_by: await userFor(o.created_by), legacy_id: o.id };
      if (existing) await trx('hr_working_day_overrides').where({ id: existing.id }).update(row); else await trx('hr_working_day_overrides').insert(row);
      counts.working_day_overrides++;
    }
    for (const l of src.office_locations) {
      await upsert('hr_office_locations', { legacy_id: l.id }, { name: l.name, public_ip: l.public_ip, latitude: Number(l.latitude), longitude: Number(l.longitude),
        radius_meters: l.radius_meters, is_active: Boolean(Number(l.is_active)), last_sync_at: l.last_sync_at ? new Date(String(l.last_sync_at)) : null, sync_source: l.sync_source });
      counts.office_locations++;
    }
    for (const r of src.attendance_rules) { await upsert('hr_settings', { key: r.rule_key }, { value: r.rule_value, description: r.description, legacy_id: r.id }); counts.settings++; }
  });
  return counts;
}
