import { Router, Response } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth';
import { getDB } from '../db';
import { ServiceError } from '../services/access';
import { listTodos, createTodo, updateTodo, deleteTodo, snoozeTodo, snoozeFromLink } from '../services/todos';

const run = (fn: (req: AuthRequest) => Promise<any>) => async (req: AuthRequest, res: Response) => {
  try { res.json(await fn(req)); }
  catch (e: any) { if (e instanceof ServiceError) res.status(e.status).json({ error: e.message }); else { console.error('[todos]', e); res.status(500).json({ error: 'Could not complete this' }); } }
};
const me = (req: AuthRequest) => Number((req.user as any).id);

const router = Router();
router.use(authenticate);
router.get('/', run((req) => listTodos(getDB(), me(req))));
router.post('/', run((req) => createTodo(getDB(), me(req), req.body)));
router.patch('/:id', run((req) => updateTodo(getDB(), me(req), Number(req.params.id), req.body)));
router.delete('/:id', run((req) => deleteTodo(getDB(), me(req), Number(req.params.id))));
router.post('/:id/snooze', run((req) => snoozeTodo(getDB(), me(req), Number(req.params.id), Number(req.body?.minutes))));
export default router;

// Snooze link opened from the WhatsApp alarm (no login; the link is signed for that one alarm)
export const publicTodoRouter = Router();
publicTodoRouter.get('/snooze', async (req, res) => {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  let r: { ok: boolean; message: string };
  try { r = await snoozeFromLink(getDB(), req.query); } catch (e) { console.error('[todos] snooze link', e); r = { ok: false, message: 'Could not snooze right now. Please try again.' }; }
  res.status(r.ok ? 200 : 400).type('html').send(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Loop reminder</title><body style="font-family:system-ui;display:grid;place-items:center;min-height:90vh;margin:0;background:#f6f7fb"><div style="background:#fff;padding:28px 32px;border-radius:14px;box-shadow:0 4px 20px #0001;text-align:center;max-width:360px"><p style="font-size:13px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:${r.ok ? '#1f8f55' : '#b52028'};margin:0 0 8px">${r.ok ? 'Snoozed' : 'Link expired'}</p><p style="font-size:17px;margin:0">${esc(r.message)}</p></div>`);
});
