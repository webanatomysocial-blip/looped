// HR step 6, self-service: documents, expense claims, help desk, announcements, and the read-only HRMS archives.
// HRMS behaviour (documents.php, expenses.php, helpdesk.php, announcements.php), Loop's auth and roles.
// HR files never go to /uploads: they are encrypted (HR_DATA_KEY) in HR_FILES_DIR and served only after a permission check.
import { KYC_DOCS } from './employees';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import multer from 'multer';
import { Router, Response, NextFunction } from 'express';
import type { Knex } from 'knex';
import { getDB, createNotification } from '../db';
import { authenticate, requireRoles, AuthRequest } from '../middleware/auth';
import { placeholderGuard } from './placeholderGuard';
import { ymd } from './masters';
import { encryptFile, decryptFile, hrKeyConfigured, HrKeyError } from './sensitive';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STAFF = ['admin', 'manager', 'employee'];
export const hrFilesDir = () => process.env.HR_FILES_DIR || path.join(__dirname, '../../hr-files');
const DOC_EXT = ['pdf', 'png', 'jpg', 'jpeg', 'doc', 'docx', 'xls', 'xlsx', 'txt', 'zip'];
const EXPENSE_EXT = ['pdf', 'xlsx', 'xls', 'jpg', 'jpeg', 'png', 'docx', 'csv'];
const ext = (name: string) => path.extname(name || '').slice(1).toLowerCase();

// Stores an uploaded file encrypted under a random name; returns that name
function storeFile(buf: Buffer, extension: string) {
  const name = `${crypto.randomUUID()}.${extension}.enc`;
  fs.mkdirSync(hrFilesDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(hrFilesDir(), name), encryptFile(name, buf), { mode: 0o600, flag: 'wx' });
  return name;
}
const removeFile = (name: string | null) => { if (name) fs.rmSync(path.join(hrFilesDir(), path.basename(name)), { force: true }); };
function sendFile(res: Response, stored: string | null, filename: string) {
  if (!stored) { res.status(404).json({ error: 'The file for this record was not brought over from HRMS' }); return; }
  let data: Buffer;
  try { data = decryptFile(stored, fs.readFileSync(path.join(hrFilesDir(), path.basename(stored)))); }
  catch (e) { res.status(e instanceof HrKeyError ? 503 : 404).json({ error: e instanceof HrKeyError ? 'HR files are locked: the HR data key is missing or wrong' : 'File not found' }); return; }
  res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  res.send(data);
}

const router = Router();
router.use(authenticate, requireRoles(...STAFF));
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
const managers = requireRoles('admin', 'manager');
const admins = requireRoles('admin');
const userRow = (id: number) => getDB()('users').where({ id }).first('id', 'name', 'role', 'deactivated_at');
const mayActOn = (viewer: AuthRequest['user'], target: { role: string } | undefined) => !!target && (viewer!.role === 'admin' || (viewer!.role === 'manager' && target.role === 'employee'));
// Own records, or those of people you manage
const maySee = (viewer: AuthRequest['user'], ownerId: number, ownerRole: string) => ownerId === viewer!.id || mayActOn(viewer, { role: ownerRole });
const fileUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }).single('file');
// A refused upload is a 400 with a reason, not a 500
const upload = (req: AuthRequest, res: Response, next: NextFunction) => fileUpload(req, res, (err: any) => (err ? res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Files can be at most 10 MB' : 'Upload failed' }) : next()));
const needKey = (_req: AuthRequest, res: Response, next: NextFunction) => (hrKeyConfigured() ? next() : res.status(503).json({ error: 'HR files are not available: the HR data key is not configured' }));

// ── Documents ──
const docQuery = () => getDB()('hr_documents as d').join('users as u', 'u.id', 'd.user_id').leftJoin('users as v', 'v.id', 'd.verified_by')
  .select('d.id', 'd.user_id', 'd.document_type', 'd.category', 'd.filename', 'd.size', 'd.status', 'd.uploaded_by_role', 'd.verified_at', 'd.uploaded_at', 'd.legacy_id',
    db_has_file(), 'u.name as user_name', 'u.role as user_role', 'v.name as verified_by_name', 'd.verified_by_label');
function db_has_file() { return getDB().raw('CASE WHEN d.stored_name IS NULL THEN 0 ELSE 1 END as has_file'); }
const docView = (d: any) => ({ ...d, has_file: Boolean(Number(d.has_file)), verified_by_name: d.verified_by_name ?? d.verified_by_label ?? null, verified_by_label: undefined });

router.get('/documents', async (req: AuthRequest, res: Response) => {
  try {
    const me = req.user!; const q = docQuery().orderBy('d.uploaded_at', 'desc').orderBy('d.id', 'desc');
    if (me.role === 'employee') q.where('d.user_id', me.id);
    else if (me.role === 'manager') q.where((w) => { w.where('d.user_id', me.id).orWhere('u.role', 'employee'); });
    if (req.query.user_id) q.where('d.user_id', Number(req.query.user_id));
    res.json((await q).map(docView));
  } catch { res.status(500).json({ error: 'Failed to load documents' }); }
});
// Staff upload their own (pending until verified); admins and managers upload for people they manage (verified, employment)
router.post('/documents', needKey, upload, placeholderGuard(getDB), async (req: AuthRequest, res: Response) => {
  const me = req.user!; const f = req.file;
  if (!f) { res.status(400).json({ error: 'Choose a file to upload' }); return; }
  if (!DOC_EXT.includes(ext(f.originalname))) { res.status(400).json({ error: `Unsupported file type. Allowed: ${DOC_EXT.join(', ')}` }); return; }
  const userId = req.body.user_id ? Number(req.body.user_id) : me.id;
  const type = String(req.body.document_type || 'Other').trim().slice(0, 100);
  const kyc = KYC_DOCS.includes(type);
  if (kyc) {
    if (f.size > 1024 * 1024) { res.status(400).json({ error: 'ID photos can be at most 1 MB' }); return; }
    const magic = f.buffer.subarray(0, 4).toString('hex');
    if (!(magic.startsWith('ffd8ff') || magic === '89504e47' || magic === '25504446')) { res.status(400).json({ error: 'ID photos must be a JPG, PNG or PDF' }); return; }
    const old = await getDB()('hr_documents').where({ user_id: userId, document_type: type }).first('id', 'status', 'stored_name');
    if (old?.status === 'verified' && me.role === 'employee') { res.status(409).json({ error: 'This ID has been verified. Ask HR to change it.' }); return; }
    if (old) { await getDB()('hr_documents').where({ id: old.id }).delete(); removeFile(old.stored_name); }
  }
  // Only an admin's upload counts as checked; anyone else's (managers' own included) waits for an admin
  const byAdmin = me.role === 'admin';
  try {
    if (userId !== me.id && !mayActOn(me, await userRow(userId))) { res.status(403).json({ error: 'You can only upload documents for people you manage' }); return; }
    let category = String(req.body.category || '');
    if (!['personal', 'employment', 'it_declaration'].includes(category)) category = me.role !== 'employee' ? 'employment' : /declaration|form 16/i.test(type) ? 'it_declaration' : 'personal';
    const stored = storeFile(f.buffer, ext(f.originalname));
    try {
      const [id] = await getDB()('hr_documents').insert({ user_id: userId, document_type: type, category, filename: path.basename(f.originalname).slice(0, 255), stored_name: stored, size: f.size,
        status: byAdmin ? 'verified' : 'pending', uploaded_by: me.id, uploaded_by_role: byAdmin ? 'admin' : 'employee', ...(byAdmin ? { verified_by: me.id, verified_at: getDB().fn.now() } : {}) });
      if (!byAdmin) {
        const who = (await getDB()('users').where({ id: userId }).first('name'))?.name || 'Someone';
        for (const a of await getDB()('users').where('role', 'admin').whereNull('deactivated_at').pluck('id'))
          await createNotification(Number(a), `${who} uploaded "${type}". Check and verify it in Users → Profile setup.`, 'hr').catch(() => undefined);
      }
      res.status(201).json({ id: Number(id), status: byAdmin ? 'verified' : 'pending', category });
    } catch (e) { removeFile(stored); throw e; }
  } catch { res.status(500).json({ error: 'Failed to upload the document' }); }
});
const loadDoc = (id: number) => getDB()('hr_documents as d').join('users as u', 'u.id', 'd.user_id').where('d.id', id).first('d.*', 'u.role as user_role');
router.get('/documents/:id/file', async (req: AuthRequest, res: Response) => {
  try {
    const d = await loadDoc(Number(req.params.id));
    if (!d || !maySee(req.user, d.user_id, d.user_role)) { res.status(404).json({ error: 'Document not found' }); return; }
    // ID card photos: only the person and admins, never managers
    if (KYC_DOCS.includes(d.document_type) && d.user_id !== req.user!.id && req.user!.role !== 'admin') { res.status(404).json({ error: 'Document not found' }); return; }
    sendFile(res, d.stored_name, d.filename);
  } catch { res.status(500).json({ error: 'Failed to open the document' }); }
});
router.put('/documents/:id', managers, async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {}; const row: Record<string, unknown> = {};
  if ('status' in b) {
    if (!['verified', 'pending'].includes(b.status)) { res.status(400).json({ error: 'Status must be verified or pending' }); return; }
    Object.assign(row, { status: b.status, verified_by: b.status === 'verified' ? req.user!.id : null, verified_by_label: null, verified_at: b.status === 'verified' ? getDB().fn.now() : null });
  }
  if ('document_type' in b) { const t = String(b.document_type ?? '').trim(); if (!t) { res.status(400).json({ error: 'Document type is required' }); return; } row.document_type = t.slice(0, 100); }
  if ('category' in b) { if (!['personal', 'employment', 'it_declaration'].includes(b.category)) { res.status(400).json({ error: 'Invalid category' }); return; } row.category = b.category; }
  if (!Object.keys(row).length) { res.status(400).json({ error: 'No fields to update' }); return; }
  try {
    const d = await loadDoc(Number(req.params.id));
    if (!d || !maySee(req.user, d.user_id, d.user_role)) { res.status(404).json({ error: 'Document not found' }); return; }
    if (!mayActOn(req.user, { role: d.user_role })) { res.status(403).json({ error: 'You can only verify documents of people you manage' }); return; }
    if ('status' in b && KYC_DOCS.includes(d.document_type) && req.user!.role !== 'admin') { res.status(403).json({ error: 'ID cards are verified by an admin' }); return; }
    await getDB()('hr_documents').where({ id: d.id }).update(row);
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to update the document' }); }
});
// Your own unverified document; verified ones only by admins (and managers for employees), as HRMS
router.delete('/documents/:id', async (req: AuthRequest, res: Response) => {
  try {
    const d = await loadDoc(Number(req.params.id));
    if (!d || !maySee(req.user, d.user_id, d.user_role)) { res.status(404).json({ error: 'Document not found' }); return; }
    if (!mayActOn(req.user, { role: d.user_role }) && d.status === 'verified') { res.status(403).json({ error: 'Verified documents can only be removed by an administrator.' }); return; }
    await getDB()('hr_documents').where({ id: d.id }).delete();
    removeFile(d.stored_name);
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to delete the document' }); }
});

// ── Expense claims (HRMS: only admins see others' claims and decide them) ──
const expenseView = (e: any) => ({ ...e, date: ymd(e.date), amount: Number(e.amount), has_file: !!e.stored_name, stored_name: undefined });
router.get('/expenses', async (req: AuthRequest, res: Response) => {
  try {
    const q = getDB()('hr_expenses as e').join('users as u', 'u.id', 'e.user_id').leftJoin('users as a', 'a.id', 'e.approved_by')
      .select('e.*', 'u.name as user_name', 'a.name as approved_by_name').orderBy('e.created_at', 'desc').orderBy('e.id', 'desc');
    if (req.user!.role !== 'admin') q.where('e.user_id', req.user!.id);
    res.json((await q).map(expenseView));
  } catch { res.status(500).json({ error: 'Failed to load expenses' }); }
});
function expenseInput(b: any, partial: boolean): { error?: string; row?: Record<string, unknown> } {
  const row: Record<string, unknown> = {};
  if ('title' in b || !partial) { const t = String(b.title ?? '').trim(); if (!t) return { error: 'Title is required' }; row.title = t.slice(0, 255); }
  if ('amount' in b || !partial) { const a = Number(b.amount); if (!(a > 0 && a <= 10_000_000)) return { error: 'Amount must be more than 0' }; row.amount = Math.round(a * 100) / 100; }
  if ('date' in b || !partial) { if (!DATE_RE.test(String(b.date ?? ''))) return { error: 'Date must be YYYY-MM-DD' }; row.date = b.date; }
  return Object.keys(row).length ? { row } : { error: 'No fields to update' };
}
router.post('/expenses', upload, placeholderGuard(getDB), async (req: AuthRequest, res: Response) => {
  const { error, row } = expenseInput(req.body ?? {}, false);
  if (error) { res.status(400).json({ error }); return; }
  const f = req.file;
  if (f && !EXPENSE_EXT.includes(ext(f.originalname))) { res.status(400).json({ error: 'Invalid file type. Allowed: PDF, Excel, Word, CSV, images.' }); return; }
  if (f && !hrKeyConfigured()) { res.status(503).json({ error: 'Receipts cannot be stored: the HR data key is not configured' }); return; }
  try {
    const stored = f ? storeFile(f.buffer, ext(f.originalname)) : null;
    try {
      const [id] = await getDB()('hr_expenses').insert({ ...row, user_id: req.user!.id, filename: f ? path.basename(f.originalname).slice(0, 255) : null, stored_name: stored });
      const adminIds: number[] = await getDB()('users').where({ role: 'admin' }).whereNull('deactivated_at').pluck('id');
      for (const a of adminIds) if (a !== req.user!.id) await createNotification(a, `${req.user!.name} submitted an expense claim: ${row!.title} (${row!.amount}).`, 'info');
      res.status(201).json({ id: Number(id), status: 'pending' });
    } catch (e) { removeFile(stored); throw e; }
  } catch { res.status(500).json({ error: 'Failed to submit the expense claim' }); }
});
const loadExpense = (id: number) => getDB()('hr_expenses').where({ id }).first();
const mayEditExpense = (me: AuthRequest['user'], e: any) => me!.role === 'admin' || (e.user_id === me!.id && e.status !== 'approved');
router.get('/expenses/:id/file', async (req: AuthRequest, res: Response) => {
  try {
    const e = await loadExpense(Number(req.params.id));
    if (!e || (e.user_id !== req.user!.id && req.user!.role !== 'admin')) { res.status(404).json({ error: 'Expense not found' }); return; }
    sendFile(res, e.stored_name, e.filename ?? 'receipt');
  } catch { res.status(500).json({ error: 'Failed to open the receipt' }); }
});
router.put('/expenses/:id', async (req: AuthRequest, res: Response) => {
  const { error, row } = expenseInput(req.body ?? {}, true);
  if (error) { res.status(400).json({ error }); return; }
  try {
    const e = await loadExpense(Number(req.params.id));
    if (!e || (e.user_id !== req.user!.id && req.user!.role !== 'admin')) { res.status(404).json({ error: 'Expense not found' }); return; }
    if (!mayEditExpense(req.user, e)) { res.status(403).json({ error: 'This expense has already been approved and can no longer be edited.' }); return; }
    await getDB()('hr_expenses').where({ id: e.id }).update(row!);
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to update the expense' }); }
});
router.put('/expenses/:id/decision', admins, async (req: AuthRequest, res: Response) => {
  const status = req.body?.status;
  if (!['approved', 'rejected'].includes(status)) { res.status(400).json({ error: 'Status must be approved or rejected' }); return; }
  try {
    const e = await loadExpense(Number(req.params.id));
    if (!e) { res.status(404).json({ error: 'Expense not found' }); return; }
    await getDB()('hr_expenses').where({ id: e.id }).update({ status, approved_by: req.user!.id, decided_at: getDB().fn.now() });
    await createNotification(e.user_id, `Your expense claim "${e.title}" was ${status} by ${req.user!.name}.`, status === 'approved' ? 'success' : 'info');
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to decide the expense' }); }
});
router.delete('/expenses/:id', async (req: AuthRequest, res: Response) => {
  try {
    const e = await loadExpense(Number(req.params.id));
    if (!e || !mayEditExpense(req.user, e)) { res.status(404).json({ error: 'Expense not found or cannot be deleted' }); return; }
    await getDB()('hr_expenses').where({ id: e.id }).delete();
    removeFile(e.stored_name);
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to delete the expense' }); }
});

// ── Help desk: staff raise tickets; admins and managers see and answer all of them ──
const TICKET_STATUS = ['open', 'in_progress', 'resolved', 'closed'];
const PRIORITY = ['low', 'medium', 'high', 'urgent'];
const isDesk = (me: AuthRequest['user']) => me!.role === 'admin' || me!.role === 'manager';
async function ticketFor(req: AuthRequest, res: Response) {
  const t = await getDB()('hr_helpdesk_tickets').where({ id: Number(req.params.id) }).first();
  if (!t || (!isDesk(req.user) && t.user_id !== req.user!.id)) { res.status(404).json({ error: 'Ticket not found' }); return null; }
  return t;
}
router.get('/tickets', async (req: AuthRequest, res: Response) => {
  try {
    const q = getDB()('hr_helpdesk_tickets as t').join('users as u', 'u.id', 't.user_id').select('t.*', 'u.name as user_name').orderBy('t.created_at', 'desc').orderBy('t.id', 'desc');
    if (!isDesk(req.user)) q.where('t.user_id', req.user!.id);
    res.json(await q);
  } catch { res.status(500).json({ error: 'Failed to load tickets' }); }
});
router.post('/tickets', async (req: AuthRequest, res: Response) => {
  const b = req.body ?? {}; const subject = String(b.subject ?? '').trim(); const description = String(b.description ?? '').trim();
  if (!subject || !description) { res.status(400).json({ error: 'Subject and description are required' }); return; }
  try {
    const [id] = await getDB()('hr_helpdesk_tickets').insert({ user_id: req.user!.id, subject: subject.slice(0, 255), description: description.slice(0, 10000),
      priority: PRIORITY.includes(b.priority) ? b.priority : 'medium', category: String(b.category || 'general').slice(0, 50) });
    const deskIds: number[] = await getDB()('users').whereIn('role', ['admin', 'manager']).whereNull('deactivated_at').pluck('id');
    for (const d of deskIds) if (d !== req.user!.id) await createNotification(d, `New help desk ticket from ${req.user!.name}: ${subject}`, 'info');
    res.status(201).json({ id: Number(id) });
  } catch { res.status(500).json({ error: 'Failed to create the ticket' }); }
});
router.get('/tickets/:id/messages', async (req: AuthRequest, res: Response) => {
  try {
    const t = await ticketFor(req, res); if (!t) return;
    const rows = await getDB()('hr_helpdesk_messages as m').leftJoin('users as u', 'u.id', 'm.sender_id').where('m.ticket_id', t.id).orderBy('m.created_at').orderBy('m.id')
      .select('m.id', 'm.sender_id', 'm.message', 'm.created_at', 'u.name as sender_name', 'm.sender_label');
    res.json(rows.map((m: any) => ({ ...m, sender_name: m.sender_name ?? m.sender_label ?? 'Former employee', sender_label: undefined })));
  } catch { res.status(500).json({ error: 'Failed to load messages' }); }
});
router.post('/tickets/:id/messages', async (req: AuthRequest, res: Response) => {
  const message = String(req.body?.message ?? '').trim();
  if (!message) { res.status(400).json({ error: 'Message is required' }); return; }
  try {
    const t = await ticketFor(req, res); if (!t) return;
    await getDB()('hr_helpdesk_messages').insert({ ticket_id: t.id, sender_id: req.user!.id, message: message.slice(0, 10000) });
    await getDB()('hr_helpdesk_tickets').where({ id: t.id }).update({ updated_at: getDB().fn.now() });
    if (t.user_id !== req.user!.id) await createNotification(t.user_id, `${req.user!.name} replied to your help desk ticket: ${t.subject}`, 'info');
    res.status(201).json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to send the message' }); }
});
router.put('/tickets/:id', managers, async (req: AuthRequest, res: Response) => {
  if (!TICKET_STATUS.includes(req.body?.status)) { res.status(400).json({ error: `Status must be one of ${TICKET_STATUS.join(', ')}` }); return; }
  try {
    const t = await ticketFor(req, res); if (!t) return;
    await getDB()('hr_helpdesk_tickets').where({ id: t.id }).update({ status: req.body.status, updated_at: getDB().fn.now() });
    if (t.user_id !== req.user!.id) await createNotification(t.user_id, `Your help desk ticket "${t.subject}" is now ${String(req.body.status).replace('_', ' ')}.`, 'info');
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to update the ticket' }); }
});
router.delete('/tickets/:id', admins, async (req: AuthRequest, res: Response) => {
  try {
    if (!(await getDB()('hr_helpdesk_tickets').where({ id: Number(req.params.id) }).delete())) { res.status(404).json({ error: 'Ticket not found' }); return; }
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to delete the ticket' }); }
});

// ── Announcements: everyone reads; admins and managers post ──
router.get('/announcements', async (_req, res: Response) => {
  try {
    const rows = await getDB()('hr_announcements as a').leftJoin('users as u', 'u.id', 'a.created_by').select('a.*', 'u.name as author_name').orderBy('a.created_at', 'desc').orderBy('a.id', 'desc');
    res.json(rows.map((a: any) => ({ ...a, author_name: a.author_name ?? a.created_by_label ?? null })));
  } catch { res.status(500).json({ error: 'Failed to load announcements' }); }
});
const announcementInput = (b: any) => {
  const title = String(b?.title ?? '').trim(); const content = String(b?.content ?? '').trim();
  return title && content ? { title: title.slice(0, 255), content: content.slice(0, 20000) } : null;
};
router.post('/announcements', managers, async (req: AuthRequest, res: Response) => {
  const row = announcementInput(req.body);
  if (!row) { res.status(400).json({ error: 'Title and content are required' }); return; }
  try { const [id] = await getDB()('hr_announcements').insert({ ...row, created_by: req.user!.id }); res.status(201).json({ id: Number(id) }); }
  catch { res.status(500).json({ error: 'Failed to post the announcement' }); }
});
router.put('/announcements/:id', managers, async (req: AuthRequest, res: Response) => {
  const row = announcementInput(req.body);
  if (!row) { res.status(400).json({ error: 'Title and content are required' }); return; }
  try {
    if (!(await getDB()('hr_announcements').where({ id: Number(req.params.id) }).update({ ...row, updated_at: getDB().fn.now() }))) { res.status(404).json({ error: 'Announcement not found' }); return; }
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to update the announcement' }); }
});
router.delete('/announcements/:id', managers, async (req: AuthRequest, res: Response) => {
  try {
    if (!(await getDB()('hr_announcements').where({ id: Number(req.params.id) }).delete())) { res.status(404).json({ error: 'Announcement not found' }); return; }
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Failed to delete the announcement' }); }
});

// ── Read-only HRMS archives: your own old notifications; the old audit log for admins ──
router.get('/archive/notifications', async (req: AuthRequest, res: Response) => {
  try { res.json(await getDB()('hr_legacy_notifications').where({ user_id: req.user!.id }).orderBy('created_at', 'desc').limit(500)); }
  catch { res.status(500).json({ error: 'Failed to load old notifications' }); }
});
router.get('/archive/audit', admins, async (req: AuthRequest, res: Response) => {
  try {
    const q = getDB()('hr_audit_archive as a').leftJoin('users as u', 'u.id', 'a.user_id').select('a.*', 'u.name as user_name').orderBy('a.created_at', 'desc').limit(1000);
    if (req.query.user_id) q.where('a.user_id', Number(req.query.user_id));
    res.json(await q);
  } catch { res.status(500).json({ error: 'Failed to load the HRMS audit log' }); }
});

export default router;

// ── Import from the HRMS backup. Files come from the uploads backup (read from filesDir) and are encrypted on the way in;
// a record whose file is missing keeps its row without a file. People through the identity map; deleted ids left out. ──
export interface HrmsSelfService {
  documents: { id: number; employee_id: number; document_type: string; filename: string; file_path: string; uploaded_at?: unknown; category?: string | null; status?: string | null; uploaded_by_role?: string | null; verified_at?: unknown; verified_by?: number | null }[];
  expenses: { id: number; employee_id: number; title: string; amount: unknown; date: unknown; status?: string | null; created_at?: unknown; attachment_path?: string | null }[];
  help_desk_tickets: { id: number; employee_id: number; subject: string; description: string; priority?: string | null; category?: string | null; status?: string | null; created_at?: unknown; updated_at?: unknown }[];
  help_desk_messages: { id: number; ticket_id: number; sender_id: number; message: string; created_at?: unknown }[];
  announcements: { id: number; title: string; content: string; created_by: number | null; created_at?: unknown; updated_at?: unknown }[];
  notifications: { id: number; user_id: number; title: string; message: string; type?: string | null; is_read?: unknown; created_at?: unknown }[];
  audit_logs: { id: number; user_id: number | null; action: string; ip_address?: string | null; context?: string | null; created_at?: unknown }[];
}
const HRMS_SYSTEM_ADMIN_ID = 1;
export async function importSelfService(db: Knex, src: HrmsSelfService, opts: { filesDir?: string } = {}) {
  const counts = { documents: 0, expenses: 0, tickets: 0, messages: 0, announcements: 0, notifications: 0, audit: 0, files: 0, files_missing: 0, skipped_unmapped: 0 };
  const written: string[] = [];
  try {
    await db.transaction(async (trx) => {
      const map = new Map<number, number>((await trx('hr_legacy_id_map').where({ source_system: 'hrms', legacy_table: 'users' }).select('legacy_id', 'user_id'))
        .map((m: any) => [Number(m.legacy_id), Number(m.user_id)]));
      const actor = (legacy: number | null | undefined) => (legacy == null ? { id: null, label: null } : Number(legacy) === HRMS_SYSTEM_ADMIN_ID ? { id: null, label: 'Admin (HRMS)' } : { id: map.get(Number(legacy)) ?? null, label: null });
      const when = (v: unknown) => (v ? new Date(String(v)) : null);
      const upsert = async (table: string, legacy_id: number, row: Record<string, unknown>) => {
        const existing = await trx(table).where({ legacy_id }).first();
        if (existing) await trx(table).where({ legacy_id }).update(row); else await trx(table).insert({ legacy_id, ...row });
        return existing;
      };
      // A file is read only from inside filesDir (the backup's uploads folder); paths escaping it are ignored
      const bringFile = async (table: string, legacy_id: number, ref: string | null | undefined) => {
        const existing = await trx(table).where({ legacy_id }).first('stored_name');
        if (existing?.stored_name) return existing.stored_name;   // already brought over on an earlier run
        if (!ref || !opts.filesDir) { counts.files_missing++; return null; }
        const base = path.resolve(opts.filesDir); const full = path.resolve(base, String(ref).replace(/^(api\/)?uploads\//, ''));
        if (!full.startsWith(base + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) { counts.files_missing++; return null; }
        const name = storeFile(fs.readFileSync(full), ext(full) || 'bin'); written.push(name); counts.files++;
        return name;
      };
      for (const d of src.documents) {
        const user_id = map.get(Number(d.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
        const v = actor(d.verified_by); const status = d.status === 'verified' ? 'verified' : 'pending';
        const category = ['personal', 'employment', 'it_declaration'].includes(d.category ?? '') ? d.category : 'personal';
        await upsert('hr_documents', d.id, { user_id, document_type: d.document_type, category, filename: d.filename, stored_name: await bringFile('hr_documents', d.id, d.file_path), status,
          uploaded_by_role: d.uploaded_by_role === 'admin' ? 'admin' : 'employee', verified_by: v.id, verified_by_label: v.label, verified_at: when(d.verified_at), ...(d.uploaded_at ? { uploaded_at: when(d.uploaded_at) } : {}) });
        counts.documents++;
      }
      for (const e of src.expenses) {
        const user_id = map.get(Number(e.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
        const status = ['pending', 'approved', 'rejected'].includes(e.status ?? '') ? e.status : 'pending';
        await upsert('hr_expenses', e.id, { user_id, title: e.title, amount: Number(e.amount), date: ymd(e.date), status, filename: e.attachment_path ? path.basename(e.attachment_path) : null,
          stored_name: e.attachment_path ? await bringFile('hr_expenses', e.id, e.attachment_path) : null, ...(e.created_at ? { created_at: when(e.created_at) } : {}) });
        counts.expenses++;
      }
      const ticketIds = new Map<number, number>();
      for (const t of src.help_desk_tickets) {
        const user_id = map.get(Number(t.employee_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
        await upsert('hr_helpdesk_tickets', t.id, { user_id, subject: t.subject, description: t.description, priority: t.priority || 'medium', category: t.category || 'general', status: t.status || 'open',
          ...(t.created_at ? { created_at: when(t.created_at) } : {}), ...(t.updated_at ? { updated_at: when(t.updated_at) } : {}) });
        ticketIds.set(t.id, (await trx('hr_helpdesk_tickets').where({ legacy_id: t.id }).first('id')).id);
        counts.tickets++;
      }
      for (const m of src.help_desk_messages) {
        const ticket_id = ticketIds.get(Number(m.ticket_id)); if (!ticket_id) { counts.skipped_unmapped++; continue; }
        const s = actor(m.sender_id);
        await upsert('hr_helpdesk_messages', m.id, { ticket_id, sender_id: s.id, sender_label: s.label, message: m.message, ...(m.created_at ? { created_at: when(m.created_at) } : {}) });
        counts.messages++;
      }
      for (const a of src.announcements) {
        const c = actor(a.created_by);
        await upsert('hr_announcements', a.id, { title: a.title, content: a.content, created_by: c.id, created_by_label: c.label,
          ...(a.created_at ? { created_at: when(a.created_at) } : {}), ...(a.updated_at ? { updated_at: when(a.updated_at) } : {}) });
        counts.announcements++;
      }
      for (const x of src.notifications) {
        const user_id = map.get(Number(x.user_id)); if (!user_id) { counts.skipped_unmapped++; continue; }
        await upsert('hr_legacy_notifications', x.id, { user_id, type: x.type ?? null, title: x.title, message: x.message, is_read: Boolean(Number(x.is_read ?? 0)), created_at: when(x.created_at) });
        counts.notifications++;
      }
      for (const l of src.audit_logs) {
        // Kept: system actions, the HRMS admin, and people in Loop. Actions of the deleted ids are left out, as decided.
        const mapped = l.user_id == null ? null : map.get(Number(l.user_id));
        if (l.user_id != null && Number(l.user_id) !== HRMS_SYSTEM_ADMIN_ID && !mapped) { counts.skipped_unmapped++; continue; }
        await upsert('hr_audit_archive', l.id, { user_id: mapped ?? null, legacy_user_id: l.user_id, action: l.action, ip_address: l.ip_address ?? null, context: l.context ?? null, created_at: when(l.created_at) });
        counts.audit++;
      }
    });
  } catch (e) { written.forEach(removeFile); throw e; }   // a failed import leaves no stray files
  return counts;
}
