// Company policy PDFs (attendance, leave), for signed-in staff only; viewed inside Settings.
import { Router } from 'express';
import path from 'path';
import fs from 'fs';
import { authenticate, AuthRequest } from '../middleware/auth';

// Built: copied into dist/assets by `npm run build` (the image ships only dist/). Dev: backend/assets
const DIR = [path.resolve(__dirname, '../assets/policies'), path.resolve(__dirname, '../../assets/policies')].find((d) => fs.existsSync(d)) ?? path.resolve(__dirname, '../assets/policies');
const FILES: Record<string, string> = { attendance: 'attendance.pdf', leave: 'leave.pdf' };

const router = Router();
router.use(authenticate);
router.get('/:name', (req: AuthRequest, res) => {
  const file = FILES[String(req.params.name)];
  if (!file || req.user?.role === 'client') { res.status(404).json({ error: 'Not found' }); return; }
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(path.join(DIR, file), (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'Not found' }); });
});
export default router;
