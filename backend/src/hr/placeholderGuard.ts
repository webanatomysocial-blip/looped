// One guard in front of every /api write: HR placeholder users (deleted HRMS employees kept for history) can't be
// edited, re-roled, given a password, deleted, assigned, added as members, linked to WhatsApp or chosen as anyone's
// manager/approver through any ordinary endpoint. Only the HR identity-mapping routes (/api/hr/...) handle them.
// Mounted globally on '/api' (JSON and form bodies, user paths) and again after multer on every signed-in upload
// route, because a multipart body only exists once multer has read it.
import type { Request, Response, NextFunction } from 'express';
import type { Knex } from 'knex';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import { HR_PLACEHOLDER_ROLE } from './schema';

// Body keys that carry Loop user ids anywhere in the API (user_id, assignee_ids, member_ids, assigned_to,
// task_manager_id, working_person_id, recipient_ids, loop_user_id, stage rows' user_id, …). camelCase is folded first.
const USER_KEY = /(^|_)(users?|assignees?|assigned_to|members?|workers?|person|managers?|approvers?|reviewers?|recipients?|interviewers?|owners?|employees?)(_ids?)?$/i;
const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const snake = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2');

// Every user id a route could read out of this value: numbers, numeric strings ("12", " 12 ", "12.0"),
// JSON-array strings ("[12,13]") and comma lists ("12,13") — the forms multipart fields arrive in.
function idsIn(v: unknown, out: Set<number>, depth: number): void {
  if (depth > 8 || v == null) return;
  if (Array.isArray(v)) { for (const x of v) idsIn(x, out, depth + 1); return; }
  if (typeof v === 'number') { if (Number.isInteger(v) && v > 0) out.add(v); return; }
  if (typeof v !== 'string') return;
  const t = v.trim();
  if (t.startsWith('[')) { try { idsIn(JSON.parse(t), out, depth + 1); } catch { /* not JSON */ } return; }
  for (const part of t.split(',')) { const n = Number(part.trim()); if (part.trim() && Number.isInteger(n) && n > 0) out.add(n); }
}
function collect(v: unknown, key: string, out: Set<number>, depth = 0): void {
  if (depth > 8 || v == null) return;
  if (USER_KEY.test(snake(key)) && typeof v !== 'object') { idsIn(v, out, depth); return; }
  if (USER_KEY.test(snake(key)) && Array.isArray(v) && v.every((x) => typeof x !== 'object' || x === null)) { idsIn(v, out, depth); return; }
  if (Array.isArray(v)) { for (const x of v) collect(x, key, out, depth + 1); return; }
  if (typeof v === 'object') for (const [k, x] of Object.entries(v as object)) collect(x, k, out, depth + 1);
}
const hasPlaceholderRole = (v: unknown, depth = 0): boolean =>
  depth <= 8 && v != null && typeof v === 'object' &&
  Object.entries(v as object).some(([k, x]) => (k === 'role' && typeof x === 'string' && x.trim().toLowerCase() === HR_PLACEHOLDER_ROLE) || hasPlaceholderRole(x, depth + 1));

// Only signed-in callers get the placeholder answer; anyone else falls through to the route's own 401, so the
// guard never tells an anonymous caller which ids are placeholders.
function signedIn(req: Request): boolean {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ') || !process.env.JWT_SECRET) return false;
  try { jwt.verify(h.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] }); return true; } catch { return false; }
}

/** Mount on '/api' after the body parsers and before the routes, and after multer on signed-in upload routes. */
export function placeholderGuard(getDB: () => Knex) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!WRITE.has(req.method) || req.originalUrl.startsWith('/api/hr/')) { next(); return; }
    try {
      let refuse = hasPlaceholderRole(req.body);
      if (!refuse) {
        const ids = new Set<number>();
        collect(req.body, '', ids);
        const target = /^\/api\/users\/(\d+)(\/|$|\?)/.exec(req.originalUrl);   // edit, password, pages, sessions, delete of a user
        if (target) ids.add(Number(target[1]));
        refuse = ids.size > 0 && !!(await getDB()('users').whereIn('id', [...ids]).where({ role: HR_PLACEHOLDER_ROLE }).first('id'));
      }
      if (refuse && signedIn(req)) {
        // multer already stored the upload: don't keep a file for a refused request
        const files = [(req as any).file, ...(Array.isArray((req as any).files) ? (req as any).files : Object.values((req as any).files ?? {}).flat())];
        for (const f of files) if (f?.path) fs.promises.unlink(f.path).catch(() => {});
        res.status(403).json({
          error: 'This person is a former employee kept only for HR history. They cannot be changed, assigned or contacted here.',
          code: 'HR_PLACEHOLDER',
        });
        return;
      }
      next();
    } catch (e) { next(e); }
  };
}
