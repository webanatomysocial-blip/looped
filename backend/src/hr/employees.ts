// Employees directory and HR profiles: HRMS data and screens, Loop's rules.
// Accounts (name, email, role, password, deactivation) stay in Loop's /api/users; this only adds the HR profile.
import { Router, Response } from 'express';
import { getDB, audit } from '../db';
import { authenticate, requireRoles, AuthRequest } from '../middleware/auth';
import { HR_PLACEHOLDER_ROLE, HR_PROFILE_TEXT_FIELDS, HR_PROFILE_DATE_FIELDS, HR_SENSITIVE_FIELDS } from './schema';
import { encryptSensitive, decryptSensitive, HrKeyError } from './sensitive';
import type { Knex } from 'knex';
import { ymd } from './masters';

const STAFF = ['admin', 'manager', 'employee'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const router = Router();
router.use(authenticate, requireRoles(...STAFF));
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });   // personal data: never cached

function query() {
  return getDB()('users as u')
    .leftJoin('hr_employee_profiles as p', 'p.user_id', 'u.id')
    .leftJoin('users as m', 'm.id', 'p.hr_manager_id')
    .whereIn('u.role', [...STAFF, HR_PLACEHOLDER_ROLE])
    .select('u.id', 'u.name', 'u.email', 'u.role', 'u.avatar_color', 'u.avatar_url', 'u.pod', 'u.created_at', 'u.deactivated_at',
      ...[...HR_PROFILE_TEXT_FIELDS, ...HR_PROFILE_DATE_FIELDS, 'hr_manager_id', 'bank_details_verified', 'sensitive_enc'].map((c) => `p.${c}`),
      'm.name as manager_name');
}

// Identity and bank numbers: a manager sees only the last 4 digits of someone else's; admins and the person see them in full
const MASKED = ['pan', 'aadhaar', 'uan', 'bank_account_no'];
export const mask = (v: string | null) => (v ? `${'•'.repeat(Math.max(0, v.length - 4))}${v.slice(-4)}` : v);
const isMasked = (v: unknown) => typeof v === 'string' && v.includes('•');
// Formats for the numbers people type in (spaces dropped, letters upper-cased)
const FORMATS: Record<string, [RegExp, string]> = {
  pan: [/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'PAN must look like ABCDE1234F'],
  aadhaar: [/^[2-9][0-9]{11}$/, 'Aadhaar must be 12 digits'],
  bank_ifsc: [/^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC must look like HDFC0001234'],
  bank_account_no: [/^[0-9]{9,18}$/, 'Account number must be 9 to 18 digits'],
};
export function normalise(f: string, v: string | null): string | null {
  if (v == null || !(f in FORMATS)) return v;
  const x = v.replace(/\s+/g, '').toUpperCase();
  if (!FORMATS[f][0].test(x)) throw new FormatError(FORMATS[f][1]);
  return x;
}
class FormatError extends Error {}

// Admins, managers and the person themself see the sensitive fields; nobody ever gets the ciphertext
function view(row: any, viewer: AuthRequest['user']) {
  const { sensitive_enc, ...out } = row;
  out.active = !row.deactivated_at && row.role !== HR_PLACEHOLDER_ROLE;
  out.bank_details_verified = Boolean(row.bank_details_verified);
  if (viewer!.role === 'admin' || viewer!.role === 'manager' || Number(row.id) === viewer!.id) {
    const s = decryptSensitive(Number(row.id), sensitive_enc);
    const masked = viewer!.role === 'manager' && Number(row.id) !== viewer!.id;
    for (const f of HR_SENSITIVE_FIELDS) out[f] = masked && MASKED.includes(f) ? mask(s[f] ?? null) : s[f] ?? null;
  }
  return out;
}
const fail = (res: Response, e: unknown, msg: string) => {
  if (e instanceof HrKeyError) { console.error('[hr] ' + e.message); res.status(503).json({ error: 'Employee personal data is unavailable: the HR encryption key is not configured correctly', code: 'hr_key' }); return; }
  res.status(500).json({ error: msg });
};

// GET /api/employees?status=active|inactive|all
router.get('/', async (req: AuthRequest, res: Response) => {
  const status = String(req.query.status ?? 'active');
  if (!['active', 'inactive', 'all'].includes(status)) { res.status(400).json({ error: 'status must be active, inactive or all' }); return; }
  if (status !== 'active' && req.user!.role === 'employee') { res.status(403).json({ error: 'Only admins or managers can view former employees' }); return; }
  try {
    const q = query().orderBy('u.created_at', 'desc');
    if (status === 'active') q.whereNull('u.deactivated_at').whereNot('u.role', HR_PLACEHOLDER_ROLE);
    if (status === 'inactive') q.where((w) => w.whereNotNull('u.deactivated_at').orWhere('u.role', HR_PLACEHOLDER_ROLE));
    res.json((await q).map((r: any) => view(r, req.user)));
  } catch (e) { fail(res, e, 'Failed to retrieve employees'); }
});

// ── Profile setup: what each person still has to give, and filling it in themself ──
export const KYC_DOCS = ['PAN card (front)', 'PAN card (back)', 'Aadhaar card (front)', 'Aadhaar card (back)'];
const SETUP_FIELDS: [string, string][] = [['pan', 'PAN number'], ['aadhaar', 'Aadhaar number'], ['bank_name', 'Bank name'], ['bank_holder_name', 'Account holder name'], ['bank_account_no', 'Bank account number'], ['bank_ifsc', 'IFSC'], ['phone', 'Phone']];
export async function profileCompletion(db: Knex, userId: number) {
  const u = await db('users').where({ id: userId }).first('avatar_url');
  const p = await db('hr_employee_profiles').where({ user_id: userId }).first('sensitive_enc');
  const s = decryptSensitive(userId, p?.sensitive_enc);
  const docs = new Set((await db('hr_documents').where({ user_id: userId }).whereIn('document_type', KYC_DOCS).pluck('document_type')) as string[]);
  const missing = [
    ...(u?.avatar_url ? [] : [{ key: 'avatar', label: 'Profile photo' }]),
    ...SETUP_FIELDS.filter(([k]) => !s[k]).map(([key, label]) => ({ key, label })),
    ...KYC_DOCS.filter((d) => !docs.has(d)).map((d) => ({ key: `doc:${d}`, label: d })),
  ];
  return { complete: missing.length === 0, missing, filled: SETUP_FIELDS.filter(([k]) => !!s[k]).map(([k]) => k), total: 1 + SETUP_FIELDS.length + KYC_DOCS.length };
}
// Admins: everyone's profile setup at a glance, with their ID photos (ids and status only, never the files)
router.get('/setup-overview', requireRoles('admin'), async (_req: AuthRequest, res: Response) => {
  const db = getDB();
  try {
    const people = await db('users').whereIn('role', STAFF).whereNull('deactivated_at').orderBy('name').select('id', 'name', 'email', 'role', 'pod', 'avatar_color', 'avatar_url');
    const docs = await db('hr_documents').whereIn('document_type', KYC_DOCS).whereIn('user_id', people.map((p: any) => p.id)).select('id', 'user_id', 'document_type', 'status', 'filename');
    const out = [];
    for (const p of people) {
      let c: any;
      try { c = await profileCompletion(db, p.id); } catch { c = { complete: false, missing: [{ key: 'locked', label: 'Details could not be read' }], total: 12 }; }
      out.push({ ...p, ...c, docs: docs.filter((d: any) => d.user_id === p.id) });
    }
    res.json(out);
  } catch (e) { fail(res, e, 'Could not load the profile setup overview'); }
});
router.get('/me/completion', async (req: AuthRequest, res: Response) => {
  try { res.json(await profileCompletion(getDB(), req.user!.id)); } catch (e) { fail(res, e, 'Could not check your profile'); }
});
// A person fills in and corrects their own personal, statutory and bank details. Job fields stay with HR.
router.put('/me/profile', async (req: AuthRequest, res: Response) => {
  const db = getDB(); const id = req.user!.id; const b = req.body ?? {};
  try {
    const sens: Record<string, string | null> = {};
    for (const f of HR_SENSITIVE_FIELDS) if (f in b) {
      const v = String(b[f] ?? '').trim().slice(0, f === 'address' ? 2000 : 255) || null;
      const needed = SETUP_FIELDS.find(([k]) => k === f);
      if (!v && needed) { res.status(400).json({ error: `${needed[1]} can't be empty` }); return; }
      if (f === 'dob' && v && !DATE_RE.test(v)) { res.status(400).json({ error: 'Date of birth must be YYYY-MM-DD' }); return; }
      try { sens[f] = normalise(f, v); } catch (e: any) { res.status(400).json({ error: e.message }); return; }
    }
    if (!Object.keys(sens).length) { res.status(400).json({ error: 'Nothing to save' }); return; }
    let saved: string[] = [];
    await db.transaction(async (trx) => {
      const profile = await trx('hr_employee_profiles').where({ user_id: id }).forUpdate().first();
      const cur = decryptSensitive(id, profile?.sensitive_enc);
      saved = Object.keys(sens).filter((k) => (cur[k as keyof typeof cur] ?? null) !== sens[k]);
      if (!saved.length) return;
      const upd: Record<string, unknown> = { sensitive_enc: encryptSensitive(id, { ...cur, ...sens }) };
      if (saved.some((k) => k.startsWith('bank_'))) upd.bank_details_verified = false;   // HR checks changed bank details again
      if (profile) await trx('hr_employee_profiles').where({ user_id: id }).update({ ...upd, updated_at: trx.fn.now() });
      else await trx('hr_employee_profiles').insert({ user_id: id, joining_date: new Date().toISOString().slice(0, 10), ...upd });
    });
    // Field names only: the audit log never holds the values
    if (saved.length) await audit('user', 'update', await db('users').where({ id }).first('id', 'name'), req.user!, { change: 'profile_setup', fields: saved.sort() });
    res.json(await profileCompletion(db, id));
  } catch (e) { fail(res, e, 'Could not save your details'); }
});

router.get('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const row = await query().where('u.id', Number(req.params.id)).first();
    if (!row || (req.user!.role === 'employee' && (row.deactivated_at || row.role === HR_PLACEHOLDER_ROLE) && row.id !== req.user!.id)) {
      res.status(404).json({ error: 'Employee not found' }); return;
    }
    res.json(view(row, req.user));
  } catch (e) { fail(res, e, 'Failed to retrieve employee'); }
});

// PUT /api/employees/:id: HR profile fields. Loop's rule: admins edit anyone, managers edit employees only.
router.put('/:id', requireRoles('admin', 'manager'), async (req: AuthRequest, res: Response) => {
  const db = getDB(); const id = Number(req.params.id);
  try {
    const target = await db('users').where({ id }).first();
    if (!target || !STAFF.includes(target.role)) { res.status(404).json({ error: 'Employee not found' }); return; }
    if (req.user!.role === 'manager' && target.role !== 'employee') { res.status(403).json({ error: 'Managers can only manage employees' }); return; }

    const b = req.body ?? {}; const upd: Record<string, unknown> = {}; const sens: Record<string, string | null> = {};
    const clean = (v: unknown, max: number) => (v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, max));
    for (const f of HR_PROFILE_TEXT_FIELDS) if (f in b) upd[f] = clean(b[f], f === 'employee_code' ? 50 : 255);
    for (const f of HR_PROFILE_DATE_FIELDS) if (f in b) {
      if (b[f] && !DATE_RE.test(String(b[f]))) { res.status(400).json({ error: `${f} must be YYYY-MM-DD` }); return; }
      upd[f] = b[f] || null;
    }
    for (const f of HR_SENSITIVE_FIELDS) if (f in b) {
      if (isMasked(b[f])) continue;   // a masked value sent back from a form is never saved over the real one
      if (f === 'dob' && b[f] && !DATE_RE.test(String(b[f]))) { res.status(400).json({ error: 'dob must be YYYY-MM-DD' }); return; }
      // Tidied when it is a valid number; an older value in another format is kept as typed (HR's form must still save)
      const v = clean(b[f], f === 'address' ? 2000 : 255);
      try { sens[f] = normalise(f, v); } catch { sens[f] = v; }
    }
    if ('bank_details_verified' in b) upd.bank_details_verified = Boolean(b.bank_details_verified);
    if ('hr_manager_id' in b) {
      const mid = b.hr_manager_id ? Number(b.hr_manager_id) : null;
      if (mid !== null) {
        if (mid === id) { res.status(400).json({ error: 'An employee cannot report to themself' }); return; }
        const m = await db('users').where({ id: mid }).first('role', 'deactivated_at');
        if (!m || !['admin', 'manager'].includes(m.role) || m.deactivated_at) { res.status(400).json({ error: 'Reporting manager must be an active admin or manager' }); return; }
      }
      upd.hr_manager_id = mid;
    }
    const changed = [...Object.keys(upd), ...Object.keys(sens)];
    if (!changed.length) { res.status(400).json({ error: 'No fields to update' }); return; }
    if (upd.employee_code && await db('hr_employee_profiles').where({ employee_code: upd.employee_code }).whereNot({ user_id: id }).first()) {
      res.status(409).json({ error: 'Employee ID already in use' }); return;
    }

    await db.transaction(async (trx) => {
      const profile = await trx('hr_employee_profiles').where({ user_id: id }).forUpdate().first();
      // Decrypt-merge-encrypt: fields not sent keep their value; a decrypt failure aborts instead of overwriting
      if (Object.keys(sens).length) upd.sensitive_enc = encryptSensitive(id, { ...decryptSensitive(id, profile?.sensitive_enc), ...sens });
      if (profile) await trx('hr_employee_profiles').where({ user_id: id }).update({ ...upd, updated_at: trx.fn.now() });
      else await trx('hr_employee_profiles').insert({ user_id: id, joining_date: new Date().toISOString().slice(0, 10), ...upd }); // HRMS: joining date defaults to today
    });
    // Field names only: the audit log never holds the values
    await audit('user', 'update', target, req.user!, { change: 'hr_profile', fields: changed.sort() });
    res.json(view(await query().where('u.id', id).first(), req.user));
  } catch (e) { fail(res, e, 'Failed to update employee'); }
});

export default router;

// ── Import from the HRMS backup (HRMS users rows → HR profiles of the mapped Loop users) ──
// HRMS names: msil_id → employee_code, position → designation, manager_id → hr_manager_id. Empty HRMS values never
// overwrite what Loop already has; personal fields are merged into the encrypted blob (decrypt-merge-encrypt).
export type HrmsUserRow = Record<string, unknown> & { id: number };
export async function importProfiles(db: Knex, users: HrmsUserRow[]) {
  const counts = { profiles: 0, skipped_unmapped: 0, manager_unmapped: 0, code_conflicts: [] as string[] };
  const val = (v: unknown) => (v == null || String(v).trim() === '' || String(v).startsWith('0000-00-00') ? null : String(v).trim());
  await db.transaction(async (trx) => {
    const map = new Map<number, number>((await trx('hr_legacy_id_map').where({ source_system: 'hrms', legacy_table: 'users' }).select('legacy_id', 'user_id'))
      .map((m: any) => [Number(m.legacy_id), Number(m.user_id)]));
    for (const u of users) {
      const id = map.get(Number(u.id)); if (!id) { counts.skipped_unmapped++; continue; }
      const upd: Record<string, unknown> = {};
      const src: Record<string, unknown> = { ...u, employee_code: u.msil_id, designation: u.position };
      for (const f of HR_PROFILE_TEXT_FIELDS) { const v = val(src[f]); if (v) upd[f] = v.slice(0, f === 'employee_code' ? 50 : 255); }
      const jd = val(u.joining_date); if (jd) upd.joining_date = ymd(jd);
      if (Number(u.bank_details_verified)) upd.bank_details_verified = true;
      if (val(u.manager_id)) { const m = map.get(Number(u.manager_id)); if (m && m !== id) upd.hr_manager_id = m; else counts.manager_unmapped++; }
      if (upd.employee_code && await trx('hr_employee_profiles').where({ employee_code: upd.employee_code }).whereNot({ user_id: id }).first()) {
        counts.code_conflicts.push(String(upd.employee_code)); delete upd.employee_code;
      }
      const sens = Object.fromEntries(HR_SENSITIVE_FIELDS.map((f) => [f, f === 'dob' && val(u[f]) ? ymd(val(u[f])) : val(u[f])]).filter(([, v]) => v));
      const profile = await trx('hr_employee_profiles').where({ user_id: id }).first();
      if (Object.keys(sens).length) upd.sensitive_enc = encryptSensitive(id, { ...decryptSensitive(id, profile?.sensitive_enc), ...sens });
      if (profile) { if (Object.keys(upd).length) await trx('hr_employee_profiles').where({ user_id: id }).update({ ...upd, updated_at: trx.fn.now() }); }
      else await trx('hr_employee_profiles').insert({ user_id: id, ...upd });
      counts.profiles++;
    }
  });
  return counts;
}
