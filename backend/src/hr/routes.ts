// HR identity mapping, admin only. Shows the preview and records only what an admin explicitly confirms.
import { Router, Response } from 'express';
import { getDB } from '../db';
import { authenticate, requireRoles, AuthRequest } from '../middleware/auth';
import { STAFF_ROLES } from '../assistant/identityStore';
import { previewMapping, confirmMapping, createPlaceholder, mappingReportCsv, MappingError, REAL_IMPORT_ENABLED, HrmsSource } from './identityMapping';
import { SYNTHETIC_SOURCE } from './syntheticSource';

// Off unless explicitly switched on for development: a missing, misspelt or 'production' NODE_ENV keeps it off
export function hrIdentityApiEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.HR_IDENTITY_SANDBOX === '1' && (env.NODE_ENV === 'development' || env.NODE_ENV === 'test');
}

const router = Router();
router.use(authenticate, requireRoles('admin'));
router.use((_req, res, next) => {
  if (!hrIdentityApiEnabled()) { res.status(503).json({ error: 'HRMS identity mapping is not available on this server', code: 'hr_identity_disabled' }); return; }
  next();
});

// While real import is disabled only the synthetic dataset exists
function source(): HrmsSource {
  if (REAL_IMPORT_ENABLED) throw new MappingError('real_import_disabled', 'Real HRMS import has no source configured yet');
  if (!hrIdentityApiEnabled()) throw new MappingError('real_import_disabled', 'HRMS identity mapping is not available on this server');
  return SYNTHETIC_SOURCE;
}

const fail = (res: Response, e: unknown) => {
  if (e instanceof MappingError) {
    const status = e.code === 'real_import_disabled' ? 503 : ['legacy_already_mapped', 'user_already_mapped', 'concurrent_mapping'].includes(e.code) ? 409 : 400;
    res.status(status).json({ error: e.message, code: e.code }); return;
  }
  console.error('HR identity error:', e);
  res.status(500).json({ error: 'Server error' });
};

router.get('/identity/preview', async (_req: AuthRequest, res: Response) => {
  try {
    const src = source();
    res.json({ source: src.origin, real_import_enabled: REAL_IMPORT_ENABLED, rows: await previewMapping(getDB(), src) });
  } catch (e) { fail(res, e); }
});

// Loop staff an admin can pick for a manual match
router.get('/identity/candidates', async (_req: AuthRequest, res: Response) => {
  try {
    res.json(await getDB()('users').whereIn('role', STAFF_ROLES).orderBy('name').select('id', 'name', 'email', 'role'));
  } catch (e) { fail(res, e); }
});

router.post('/identity/confirm', async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {};
  try {
    const result = await confirmMapping(getDB(), source(), {
      legacyId: Number(b.legacy_id), userId: Number(b.user_id), method: b.method === 'email' ? 'email' : 'manual',
      verifiedBy: req.user!.id, note: typeof b.note === 'string' ? b.note : undefined,
    });
    res.json({ result });
  } catch (e) { fail(res, e); }
});

router.post('/identity/placeholder', async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {};
  try {
    res.json(await createPlaceholder(getDB(), source(), { legacyId: Number(b.legacy_id), verifiedBy: req.user!.id, note: typeof b.note === 'string' ? b.note : undefined }));
  } catch (e) { fail(res, e); }
});

router.get('/identity/report.csv', async (_req: AuthRequest, res: Response) => {
  try {
    const csv = mappingReportCsv(await previewMapping(getDB(), source()));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="hrms-identity-mapping-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(csv);
  } catch (e) { fail(res, e); }
});

export default router;
