import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { getDB, audit, nameConfirmed } from '../db';
import { authenticate, requireRoles, AuthRequest, revokeSessions } from '../middleware/auth';
import { sendEmail } from '../services/emailService';
import { io } from '../socket';
import { multerName } from '../services/uploads';
import { HR_PLACEHOLDER_ROLE } from '../hr/schema';
import { placeholderGuard } from '../hr/placeholderGuard';  // multipart bodies exist only after multer

// All grantable pages (admin always sees all, client is fixed)
export const ALL_PAGES: { slug: string; label: string; section: 'top' | 'more' }[] = [
  { slug: '/dashboard',       label: 'Dashboard',      section: 'top' },
  { slug: '/projects',        label: 'Projects',        section: 'top' },
  { slug: '/tasks',           label: 'Tasks',           section: 'top' },
  { slug: '/team-capacity',   label: 'Team Capacity',   section: 'top' },
  { slug: '/calendar',        label: 'Calendar',        section: 'top' },
  { slug: '/approvals',       label: 'Approvals',       section: 'top' },
  { slug: '/assets',          label: 'Assets',          section: 'top' },
  { slug: '/messages',        label: 'Messages',        section: 'top' },
  { slug: '/reports',         label: 'Reports',         section: 'more' },
  { slug: '/project-reports', label: 'Project Costs',   section: 'more' },
  { slug: '/xlr8',            label: 'XLR8',            section: 'more' },
  { slug: '/seo',             label: 'SEO',             section: 'more' },
  { slug: '/local-seo',       label: 'Local SEO',       section: 'more' },
  { slug: '/ads',             label: 'Ads',             section: 'more' },
  { slug: '/content',         label: 'Content AI',      section: 'more' },
  { slug: '/contact-forms',   label: 'Contact Forms',   section: 'more' },
  { slug: '/regularisation',  label: 'Regularisation',  section: 'more' },
  { slug: '/employees',       label: 'Employees',       section: 'more' },
];

function defaultPages(role: string, categoryNames: string[]): string[] {
  const cats = categoryNames.map(c => c.toLowerCase());
  const base = ['/dashboard', '/tasks', '/calendar', '/approvals', '/assets', '/messages'];
  if (role === 'admin') return ALL_PAGES.map(p => p.slug);
  if (role === 'client') return ['/dashboard', '/projects', '/approvals', '/messages'];
  if (role === 'manager') return [...base, '/projects', '/team-capacity', '/seo', '/local-seo', '/ads', '/content', '/contact-forms', '/regularisation', '/employees'];
  // employee — grant based on categories
  const extra: string[] = ['/contact-forms'];
  if (cats.some(c => c.includes('seo'))) extra.push('/seo', '/local-seo');
  if (cats.some(c => c.includes('ads'))) extra.push('/ads');
  if (cats.some(c => c.includes('content'))) extra.push('/content');
  if (cats.some(c => c.includes('xlr8'))) extra.push('/xlr8');
  return [...base, ...extra];
}

async function savePagePermissions(userId: number, pages: string[]): Promise<void> {
  const db = getDB();
  await db('user_page_permissions').where({ user_id: userId }).delete();
  if (pages.length) {
    await db('user_page_permissions').insert(pages.map(p => ({ user_id: userId, page_slug: p })));
  }
}

async function getPagePermissions(userId: number): Promise<string[]> {
  const db = getDB();
  const rows = await db('user_page_permissions').where({ user_id: userId }).select('page_slug');
  return rows.map((r: any) => r.page_slug);
}

const uploadDir = path.join(__dirname, '../../uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: multerName('avatar-'),
  }),
  limits: { fileSize: 500 * 1024 }, // 500 KB
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Images only'));
  },
});

const router = Router();
router.use(authenticate);

const AVATAR_COLORS = ['#6366f1', '#ec4899', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ef4444', '#14b8a6'];

async function attachCategories(users: any[]): Promise<any[]> {
  if (!users.length) return users;
  const db = getDB();
  const ids = users.map((u) => u.id);
  const rows = await db('user_categories as uc')
    .join('employee_categories as ec', 'uc.category_id', 'ec.id')
    .whereIn('uc.user_id', ids)
    .select('uc.user_id', 'ec.id as category_id', 'ec.name as category_name');
  const map: Record<number, { id: number; name: string }[]> = {};
  for (const r of rows) {
    if (!map[r.user_id]) map[r.user_id] = [];
    map[r.user_id].push({ id: r.category_id, name: r.category_name });
  }
  return users.map((u) => ({ ...u, categories: map[u.id] || [] }));
}

// GET all users (admin, manager, employee — employees need this to assign tasks and set approvers)
router.get('/', requireRoles('admin', 'manager', 'employee'), async (req: AuthRequest, res: Response) => {
  try {
    const isAdmin = req.user!.role === 'admin';
    const selectCols = [
      'u.id', 'u.name', 'u.email', 'u.role', 'u.avatar_color', 'u.avatar_url', 'u.pod',
      'u.created_at', 'u.client_company_id', 'cc.name as company_name',
      // monthly_salary only returned to admin/manager (not exposed to employees or clients)
      ...(isAdmin ? ['u.monthly_salary', 'u.deactivated_at'] : []),
    ];
    const withDeactivated = isAdmin && req.query.include_deactivated === '1';
    const users = await getDB()('users as u')
      .leftJoin('client_companies as cc', 'u.client_company_id', 'cc.id')
      .whereNot('u.role', HR_PLACEHOLDER_ROLE)
      .modify((q) => { if (!withDeactivated) q.whereNull('u.deactivated_at'); })
      .select(...selectCols)
      .orderBy('u.name');
    res.json(await attachCategories(users));
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// GET users by role
router.get('/by-role/:role', requireRoles('admin', 'manager'), async (req: AuthRequest, res: Response) => {
  try {
    if (req.params.role === HR_PLACEHOLDER_ROLE) { res.json([]); return; }   // HR archive only, never a selection list
    const users = await getDB()('users')
      .where({ role: req.params.role }).whereNull('deactivated_at')
      .select('id', 'name', 'email', 'role', 'avatar_color', 'avatar_url', 'pod')
      .orderBy('name');
    res.json(await attachCategories(users));
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// GET client companies (with pod from linked client user)
router.get('/companies', requireRoles('admin', 'manager', 'employee'), async (_req: AuthRequest, res: Response) => {
  try {
    const db = getDB();
    const companies = await db('client_companies as cc')
      .leftJoin('users as u', 'u.client_company_id', 'cc.id')
      .where(function (this: any) { this.where('u.role', 'client').orWhereNull('u.id'); })
      .select('cc.*', 'u.pod', 'u.name as client_user_name')
      .orderBy('cc.name');
    res.json(companies);
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT /companies/:id — rename a client company directly
router.put('/companies/:id', requireRoles('admin'), async (req: AuthRequest, res: Response) => {
  const { name } = req.body;
  if (!name?.trim()) { res.status(400).json({ error: 'Name required' }); return; }
  try {
    const db = getDB();
    await db('client_companies').where({ id: req.params.id }).update({ name: name.trim() });
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// GET clients grouped by pod (admin only)
router.get('/clients-by-pod', requireRoles('admin'), async (_req: AuthRequest, res: Response) => {
  try {
    const db = getDB();
    const allClients = await db('users as u')
      .leftJoin('client_companies as cc', 'u.client_company_id', 'cc.id')
      .where('u.role', 'client')
      .select('u.id', 'u.name', 'u.email', 'u.avatar_color', 'cc.name as company_name');

    if (!allClients.length) { res.json({ pod1: [], pod2: [], unassigned: [] }); return; }

    const clientIds = allClients.map((c: any) => c.id);
    const podLinks = await db('project_members as pm_c')
      .join('project_members as pm_e', 'pm_c.project_id', 'pm_e.project_id')
      .join('users as emp', 'pm_e.user_id', 'emp.id')
      .whereIn('pm_c.user_id', clientIds)
      .whereIn('emp.role', ['employee', 'manager'])
      .whereNotNull('emp.pod')
      .select('pm_c.user_id as client_id', 'emp.pod')
      .distinct();

    const podMap: Record<number, Set<string>> = {};
    for (const link of podLinks) {
      if (!podMap[link.client_id]) podMap[link.client_id] = new Set();
      podMap[link.client_id].add(link.pod);
    }

    res.json({
      pod1:       allClients.filter((c: any) => podMap[c.id]?.has('pod1')),
      pod2:       allClients.filter((c: any) => podMap[c.id]?.has('pod2')),
      unassigned: allClients.filter((c: any) => !podMap[c.id]?.size),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET clients the current user shares projects with
router.get('/my-clients', async (req: AuthRequest, res: Response) => {
  try {
    const db = getDB();
    const clients = await db('users as u')
      .join('project_members as pm_c', 'pm_c.user_id', 'u.id')
      .join('project_members as pm_me', 'pm_me.project_id', 'pm_c.project_id')
      .leftJoin('client_companies as cc', 'u.client_company_id', 'cc.id')
      .where('u.role', 'client')
      .where('pm_me.user_id', req.user!.id)
      .select('u.id', 'u.name', 'u.email', 'u.avatar_color', 'cc.name as company_name')
      .distinct('u.id');
    res.json(clients);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET a specific user's project assignments
router.get('/:id/projects', requireRoles('admin', 'manager'), async (req: AuthRequest, res: Response) => {
  try {
    const rows = await getDB()('project_members as pm')
      .join('projects as p', 'pm.project_id', 'p.id')
      .where('pm.user_id', req.params.id)
      .select('p.id', 'p.name');
    res.json(rows);
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// GET team members only (no clients) — used for internal chat
router.get('/team', async (_req: AuthRequest, res: Response) => {
  try {
    const users = await getDB()('users')
      .whereIn('role', ['admin', 'manager', 'employee']).whereNull('deactivated_at')
      .select('id', 'name', 'email', 'role', 'avatar_color', 'avatar_url', 'pod');
    res.json(users);
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Managers may only act on employee accounts
async function employeesOnlyForManagers(req: AuthRequest, res: Response, next: () => void) {
  if (req.user!.role === 'manager') {
    const target = await getDB()('users').where({ id: req.params.id }).select('role').first();
    if (target?.role !== 'employee') { res.status(403).json({ error: 'Managers can only manage employees' }); return; }
  }
  next();
}

// POST create user (admin; managers can create employees only)
router.post('/', requireRoles('admin', 'manager'), async (req: AuthRequest, res: Response) => {
  const { name, email, password, role, company_name, category_ids, pod, send_welcome_email } = req.body;
  const isManager = req.user!.role === 'manager';
  if (isManager && role !== 'employee') { res.status(403).json({ error: 'Managers can only create employees' }); return; }
  const monthly_salary = isManager ? undefined : req.body.monthly_salary;
  if (!name || !email || !password || !role) {
    res.status(400).json({ error: 'All fields required' }); return;
  }
  if (!['admin', 'manager', 'employee', 'client'].includes(role)) {
    res.status(400).json({ error: 'Invalid role' }); return;
  }
  try {
    const db = getDB();
    const normalizedEmail = email.toLowerCase().trim();
    const existing = await db('users').whereRaw('LOWER(email) = ?', [normalizedEmail]).first();
    if (existing) { res.status(409).json({ error: 'Email already exists' }); return; }

    const hash = await bcrypt.hash(password, 10);
    const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
    const [id] = await db('users').insert({
      name, email: normalizedEmail, password_hash: hash, role,
      avatar_color: color, created_by: req.user!.id,
      pod: pod || null,
      monthly_salary: monthly_salary != null ? Number(monthly_salary) : null,
    });
    await audit('user', 'create', await db('users').where({ id }).first(), req.user!, { categories: category_ids ?? [] });

    let clientCompanyId: number | null = null;
    if (role === 'client') {
      const resolvedName = company_name?.trim() || name;
      let company = await db('client_companies').where({ name: resolvedName }).first();
      if (!company) {
        const [cid] = await db('client_companies').insert({ name: resolvedName });
        clientCompanyId = cid;
      } else {
        clientCompanyId = company.id;
      }
      await db('users').where({ id }).update({ client_company_id: clientCompanyId });
    }

    let categoryNames: string[] = [];
    if (role === 'employee' && Array.isArray(category_ids) && category_ids.length) {
      const rows = category_ids.map((cid: number) => ({ user_id: id, category_id: cid }));
      await db('user_categories').insert(rows);
      const cats = await db('employee_categories').whereIn('id', category_ids).select('name');
      categoryNames = cats.map((c: any) => c.name);
    }

    // Set default page permissions based on role + categories
    await savePagePermissions(id, defaultPages(role, categoryNames));

    res.status(201).json({ id, name, email, role, avatar_color: color });

    // Send welcome email — always for non-clients; for clients only if send_welcome_email !== false
    const shouldEmail = role === 'client' ? send_welcome_email === true : true;
    if (!shouldEmail) return;
    sendEmail({
      to: [{ email, name }],
      subject: 'Your loop account has been created',
      body: `Hi ${name},\n\nYour loop account is ready. Here are your login details:\n\nEmail: ${email}\nPassword: ${password}\n\nLogin here: https://loooped.in/login\n\nPlease log in and change your password immediately for security.\n\nThank you,\nloop Team`,
    }).catch(() => {/* ignore email errors so user creation still succeeds */});
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT self-service password change
router.put('/me/password', async (req: AuthRequest, res: Response) => {
  const { current_password, new_password } = req.body;
  if (!current_password || !new_password) {
    res.status(400).json({ error: 'current_password and new_password required' }); return;
  }
  if (new_password.length < 6) {
    res.status(400).json({ error: 'Password must be at least 6 characters' }); return;
  }
  try {
    const db = getDB();
    const user = await db('users').where({ id: req.user!.id }).select('password_hash').first();
    const valid = await bcrypt.compare(current_password, user.password_hash);
    if (!valid) { res.status(400).json({ error: 'Current password is incorrect' }); return; }
    const hash = await bcrypt.hash(new_password, 10);
    await db('users').where({ id: req.user!.id }).update({ password_hash: hash });
    res.json({ message: 'Password updated' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST upload avatar (self)
router.post('/me/avatar', avatarUpload.single('avatar'), placeholderGuard(getDB), async (req: AuthRequest, res: Response) => {
  if (!req.file) { res.status(400).json({ error: 'No file uploaded' }); return; }
  try {
    const db = getDB();
    const avatarUrl = `/uploads/${req.file.filename}`;
    // Delete old avatar file if it exists
    const existing = await db('users').where({ id: req.user!.id }).select('avatar_url').first();
    if (existing?.avatar_url) {
      const oldPath = path.join(uploadDir, path.basename(existing.avatar_url));
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }
    await db('users').where({ id: req.user!.id }).update({ avatar_url: avatarUrl });
    res.json({ avatar_url: avatarUrl });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT update user (admin; managers can update employees only, and not their role or salary)
router.put('/:id', requireRoles('admin', 'manager'), employeesOnlyForManagers, async (req: AuthRequest, res: Response) => {
  const { name, email, role, password, category_ids, pod } = req.body;
  const isManager = req.user!.role === 'manager';
  if (isManager && role !== undefined && role !== 'employee') { res.status(403).json({ error: 'Managers cannot change roles' }); return; }
  const monthly_salary = isManager ? undefined : req.body.monthly_salary;
  const company_name = isManager ? undefined : req.body.company_name;
  try {
    const db = getDB();
    const before = await db('users').where({ id: req.params.id }).first();
    const cats = () => db('user_categories').where({ user_id: req.params.id }).orderBy('category_id').pluck('category_id');
    const catsBefore = await cats();
    const updates: any = {};
    if (name)     updates.name = name;
    if (email)    updates.email = email;
    const VALID_ROLES = ['admin', 'manager', 'employee', 'client'];
    if (role !== undefined) {
      if (!VALID_ROLES.includes(role)) { res.status(400).json({ error: 'Invalid role' }); return; }
      updates.role = role;
    }
    if (password) updates.password_hash = await bcrypt.hash(password, 10);
    if (pod !== undefined) updates.pod = pod || null;
    if (monthly_salary !== undefined) updates.monthly_salary = monthly_salary != null ? Number(monthly_salary) : null;

    // Sync client_company_id when company_name provided
    if (company_name !== undefined) {
      const currentUser = await db('users').where({ id: req.params.id }).select('client_company_id', 'role').first();
      const oldCompanyId: number | null = currentUser?.client_company_id ?? null;

      if (company_name.trim()) {
        // Rename the existing company if this user is its sole owner; otherwise find/create
        const existing = await db('client_companies').where({ name: company_name.trim() }).first();
        if (existing) {
          updates.client_company_id = existing.id;
        } else if (oldCompanyId) {
          const otherUsers = await db('users').where({ client_company_id: oldCompanyId }).whereNot({ id: req.params.id }).count('id as n').first();
          if ((otherUsers as any).n === 0) {
            // Sole owner — just rename the existing company record
            await db('client_companies').where({ id: oldCompanyId }).update({ name: company_name.trim() });
          } else {
            // Shared company — create a new one for this user
            const [cid] = await db('client_companies').insert({ name: company_name.trim() });
            updates.client_company_id = cid;
          }
        } else {
          const [cid] = await db('client_companies').insert({ name: company_name.trim() });
          updates.client_company_id = cid;
        }
      }

      // If the user is now linked to a different company, clean up the old one if orphaned
      if (updates.client_company_id && oldCompanyId && updates.client_company_id !== oldCompanyId) {
        const remaining = await db('users').where({ client_company_id: oldCompanyId }).count('id as n').first();
        if ((remaining as any).n === 0) {
          await db('seo_manual_data').where({ client_id: oldCompanyId }).delete();
          await db('client_companies').where({ id: oldCompanyId }).delete();
        }
      }
    }

    if (Object.keys(updates).length) {
      await db('users').where({ id: req.params.id }).update(updates);
    }
    // A password set by an admin/manager ends that user's existing sessions
    if (password) await revokeSessions(req.params.id as string);

    // Sync categories if provided
    if (Array.isArray(category_ids)) {
      await db('user_categories').where({ user_id: req.params.id }).delete();
      if (category_ids.length) {
        const rows = category_ids.map((cid: number) => ({ user_id: Number(req.params.id), category_id: cid }));
        await db('user_categories').insert(rows);
      }
    }

    // Role/category/pod drive page access — refresh the user's open sessions
    io.to(`user:${req.params.id}`).emit('permissions_updated');
    const catsAfter = await cats();
    if (before) await audit('user', 'update', await db('users').where({ id: req.params.id }).first(), req.user!, {
      ...(catsBefore.join() !== catsAfter.join() ? { categories: { from: catsBefore, to: catsAfter } } : {}),
      ...(password ? { password: 'changed' } : {}),
    }, before);
    res.json({ message: 'Updated' });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// DELETE user — admins only, with the person's name typed in; a full copy goes to audit_log first.
// Deleting also erases the tickets they created, so the copy keeps those too.
// POST deactivate / reactivate (admin). Someone who leaves keeps their history; they can't sign in until reactivated.
const setActive = (off: boolean) => async (req: AuthRequest, res: Response) => {
  if (Number(req.params.id) === req.user!.id) { res.status(400).json({ error: 'You cannot deactivate yourself' }); return; }
  try {
    const db = getDB();
    const before = await db('users').where({ id: req.params.id }).first();
    if (!before || before.role === HR_PLACEHOLDER_ROLE) { res.status(404).json({ error: 'User not found' }); return; }
    await db('users').where({ id: before.id }).update({ deactivated_at: off ? new Date() : null });
    if (off) await revokeSessions(before.id);          // signs them out everywhere at once
    await audit('user', 'update', await db('users').where({ id: before.id }).first(), req.user!, { change: off ? 'deactivated' : 'reactivated' }, before);
    res.json({ id: Number(before.id), deactivated: off });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
};
router.post('/:id/deactivate', requireRoles('admin'), setActive(true));
router.post('/:id/reactivate', requireRoles('admin'), setActive(false));

router.delete('/:id', requireRoles('admin'), async (req: AuthRequest, res: Response) => {
  if (Number(req.params.id) === req.user!.id) {
    res.status(400).json({ error: 'Cannot delete yourself' }); return;
  }
  try {
    const db = getDB();
    const uid = req.params.id;
    const target = await db('users').where({ id: uid }).first();
    if (!target) { res.status(404).json({ error: 'User not found' }); return; }
    if (!nameConfirmed(req.body?.confirm_name, target.name)) { res.status(400).json({ error: `To delete, type the person's name exactly: ${target.name}` }); return; }
    if (await db('hr_employee_profiles').where({ user_id: uid }).first('id') || await db('hr_legacy_id_map').where({ user_id: uid }).first('id')) {
      res.status(409).json({ error: 'This person has employee records (attendance, leave, payroll). Deactivate them instead of deleting.', code: 'HAS_EMPLOYEE_RECORDS' }); return;
    }
    await audit('user', 'delete', target, req.user!, {
      projects: await db('project_members').where({ user_id: uid }).pluck('project_id'),
      categories: await db('user_categories').where({ user_id: uid }).pluck('category_id'),
      tasks_created: await db('tasks').where({ created_by: uid }).select('id', 'title', 'status', 'project_id', 'assigned_to', 'due_date', 'created_at'),
    });

    // Remember the company this client belonged to (so we can clean it up after)
    const deletedUser = await db('users').where({ id: uid }).select('role', 'client_company_id').first();
    const clientCompanyId: number | null = deletedUser?.role === 'client' ? (deletedUser?.client_company_id ?? null) : null;

    // 1. Nullify nullable FK references first
    await db('tasks').where({ assigned_to: uid }).update({ assigned_to: null });
    await db('approvals').whereNotNull('manager_approved_by').where({ manager_approved_by: uid }).update({ manager_approved_by: null });
    await db('approvals').whereNotNull('admin_approved_by').where({ admin_approved_by: uid }).update({ admin_approved_by: null });
    await db('approvals').whereNotNull('rejected_by').where({ rejected_by: uid }).update({ rejected_by: null });
    await db('approvals').whereNotNull('final_approved_by').where({ final_approved_by: uid }).update({ final_approved_by: null });
    await db('email_recipients').where({ user_id: uid }).update({ user_id: null });

    // Reassign projects created by this user to the deleting admin
    await db('projects').where({ created_by: uid }).update({ created_by: req.user!.id });

    // 2. Remove from junction / membership tables
    await db('project_members').where({ user_id: uid }).delete();
    await db('user_categories').where({ user_id: uid }).delete();
    await db('internal_chat_members').where({ user_id: uid }).delete();
    await db('assistant_identities').where({ user_id: uid }).delete();
    await db('assistant_link_codes').where({ user_id: uid }).delete();
    // Remove task assignments (SQLite doesn't auto-cascade ON DELETE CASCADE)
    await db('task_assignees').where({ user_id: uid }).delete();

    // 3. Delete user-owned content
    await db('notifications').where({ user_id: uid }).delete();
    await db('messages').where({ sender_id: uid }).delete();
    await db('internal_messages').where({ sender_id: uid }).delete();

    // Delete internal chats created by this user (created_by is NOT NULL, blocks deletion)
    const chatIds: number[] = (await db('internal_chats').where({ created_by: uid }).select('id')).map((c: any) => c.id);
    if (chatIds.length) {
      await db('internal_messages').whereIn('chat_id', chatIds).delete();
      await db('internal_chat_members').whereIn('chat_id', chatIds).delete();
      await db('internal_chats').whereIn('id', chatIds).delete();
    }

    // 4. Delete task checklists → approvals → tasks created by this user
    const taskIds: number[] = (await db('tasks').where({ created_by: uid }).select('id')).map((t: any) => t.id);
    if (taskIds.length) {
      const approvalIds: number[] = (await db('approvals').whereIn('task_id', taskIds).select('id')).map((a: any) => a.id);
      if (approvalIds.length) await db('approval_steps').whereIn('approval_id', approvalIds).delete();
      await db('task_sessions').whereIn('task_id', taskIds).delete();
      await db('task_assignees').whereIn('task_id', taskIds).delete();
      await db('task_checklist').whereIn('task_id', taskIds).delete();
      await db('approvals').whereIn('task_id', taskIds).delete();
      await db('time_logs').whereIn('task_id', taskIds).delete();
      await db('tasks').whereIn('id', taskIds).delete();
    }

    // 5. Delete remaining approvals submitted by this user
    const remainingApprovalIds: number[] = (await db('approvals').where({ submitted_by: uid }).select('id')).map((a: any) => a.id);
    if (remainingApprovalIds.length) await db('approval_steps').whereIn('approval_id', remainingApprovalIds).delete();
    await db('approvals').where({ submitted_by: uid }).delete();

    // 6. Delete assets uploaded by this user
    await db('assets').where({ uploaded_by: uid }).delete();

    // 7. Finally delete the user
    await db('users').where({ id: uid }).delete();

    // 8. Clean up the client company if no other users are linked to it
    if (clientCompanyId) {
      const remaining = await db('users').where({ client_company_id: clientCompanyId }).count('id as n').first();
      if ((remaining as any).n === 0) {
        await db('seo_manual_data').where({ client_id: clientCompanyId }).delete();
        await db('client_companies').where({ id: clientCompanyId }).delete();
      }
    }

    res.json({ message: 'Deleted' });
  } catch (err) {
    console.error('Delete user error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ─── Notification preferences ────────────────────────────────────────────────

// GET /users/notification-preferences?client_user_id=X  →  { approvals, responses, comments }
router.get('/notification-preferences', async (req: AuthRequest, res: Response) => {
  try {
    const db = getDB();
    const userId = req.user!.id;
    const clientUserId = req.query.client_user_id ? Number(req.query.client_user_id) : null;

    const rows = await db('notification_preferences')
      .where({ user_id: userId, client_user_id: clientUserId });

    const prefs: Record<string, boolean> = { approvals: true, responses: true, comments: true };
    for (const r of rows) prefs[r.pref_key] = !!r.enabled;

    res.json(prefs);
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT /users/notification-preferences  →  { client_user_id, prefs: { approvals, responses, comments } }
router.put('/notification-preferences', async (req: AuthRequest, res: Response) => {
  try {
    const db = getDB();
    const userId = req.user!.id;
    const { client_user_id, prefs } = req.body as { client_user_id: number | null; prefs: Record<string, boolean> };

    for (const [key, enabled] of Object.entries(prefs)) {
      await db('notification_preferences')
        .insert({ user_id: userId, client_user_id: client_user_id ?? null, pref_key: key, enabled: enabled ? 1 : 0 })
        .onConflict(['user_id', 'client_user_id', 'pref_key'])
        .merge({ enabled: enabled ? 1 : 0 });
    }

    res.json({ message: 'Saved' });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST sign a user out on every device (admin; managers for employees only)
router.post('/:id/revoke-sessions', requireRoles('admin', 'manager'), employeesOnlyForManagers, async (req: AuthRequest, res: Response) => {
  try { await revokeSessions(req.params.id as string); res.json({ ok: true }); }
  catch { res.status(500).json({ error: 'Server error' }); }
});

// GET page permissions for a user (admin; managers for employees only)
router.get('/:id/pages', requireRoles('admin', 'manager'), employeesOnlyForManagers, async (req: AuthRequest, res: Response) => {
  try {
    const pages = await getPagePermissions(Number(req.params.id));
    res.json({ pages, all_pages: ALL_PAGES });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// GET employee profile stats — pod manager, overdue tasks, achievements
router.get('/:id/profile', async (req: AuthRequest, res: Response) => {
  try {
    const db = getDB();
    const uid = Number(req.params.id);

    const user = await db('users').where({ id: uid })
      .select('id', 'name', 'role', 'avatar_color', 'avatar_url', 'pod').first();
    if (!user) { res.status(404).json({ error: 'User not found' }); return; }

    // Categories
    const catRows = await db('user_categories as uc')
      .join('employee_categories as ec', 'uc.category_id', 'ec.id')
      .where('uc.user_id', uid).select('ec.name');
    const categories = catRows.map((r: any) => r.name).join(', ') || null;

    // Pod manager
    let pod_manager: string | null = null;
    if (user.pod) {
      const mgr = await db('users').where({ role: 'manager', pod: user.pod }).select('name').first();
      pod_manager = mgr?.name ?? null;
    }

    // Overdue tasks
    const overdueRow = await db('task_assignees as ta')
      .join('tasks as t', 'ta.task_id', 't.id')
      .where('ta.user_id', uid).where('t.status', 'overdue')
      .count('t.id as n').first();
    const overdue_tasks = Number((overdueRow as any)?.n ?? 0);

    // Achievements: completed tasks where logged hours < estimated_hours
    const achieveRow = await db('task_assignees as ta')
      .join('tasks as t', 'ta.task_id', 't.id')
      .where('ta.user_id', uid)
      .where('t.status', 'completed')
      .whereNotNull('t.estimated_hours')
      .where('t.estimated_hours', '>', 0)
      .whereRaw(
        `(SELECT COALESCE(SUM(tl.hours),0) FROM time_logs tl WHERE tl.task_id = t.id AND tl.user_id = ${uid}) < t.estimated_hours`
      )
      .count('t.id as n').first();
    const achievements = Number((achieveRow as any)?.n ?? 0);

    // Escalations: shown to admins, managers and the employee themselves
    let escalations: { confirmed: number; pending: number } | null = null;
    if (['admin', 'manager'].includes(req.user!.role) || Number(req.user!.id) === Number(req.params.id)) {
      const rows = await db('employee_escalations').where({ user_id: req.params.id }).whereIn('status', ['confirmed', 'pending']).groupBy('status').select('status', db.raw('COUNT(*) as n')).catch(() => []);
      const by = Object.fromEntries(rows.map((r: any) => [r.status, Number(r.n)]));
      escalations = { confirmed: by.confirmed ?? 0, pending: by.pending ?? 0 };
    }
    res.json({ ...user, categories, pod_manager, overdue_tasks, achievements, escalations, certificates: [], awards: [] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT set page permissions for a user (admin; managers for employees only)
router.put('/:id/pages', requireRoles('admin', 'manager'), employeesOnlyForManagers, async (req: AuthRequest, res: Response) => {
  const { pages } = req.body;
  if (!Array.isArray(pages)) { res.status(400).json({ error: 'pages array required' }); return; }
  try {
    const userId = Number(req.params.id);
    await savePagePermissions(userId, pages);
    io.to(`user:${userId}`).emit('permissions_updated');
    const u = await getDB()('users').where({ id: userId }).first();
    if (u) await audit('user', 'update', u, req.user!, { page_access: pages }, u);
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// The change log for projects and people (admins only), newest first
router.get('/audit-log/list', requireRoles('admin'), async (req: AuthRequest, res: Response) => {
  const { kind, q } = req.query as any;
  const rows = getDB()('audit_log').orderBy('id', 'desc').limit(500);
  if (kind === 'project' || kind === 'user') rows.where({ kind });
  if (q) rows.where((w: any) => w.where('name', 'like', `%${String(q).slice(0, 60)}%`).orWhere('actor_name', 'like', `%${String(q).slice(0, 60)}%`));
  res.json((await rows).map((r: any) => ({ ...r, details: JSON.parse(r.details || '{}') })));
});

export default router;
