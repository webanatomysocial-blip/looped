import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import path from 'path';
import dotenv from 'dotenv';
import { createServer } from 'http';
import { io } from './socket';
import { guardUploads, signUploadLinks } from './services/uploads';
import { contactFormLimiter } from './middleware/rateLimits';
dotenv.config();
// Production only: the WhatsApp assistant's non-secret settings are compiled into the code (assistant/productionDefaults.ts).
// Values already set in the server's .env always win, and the AI key must stay in the server's .env, never in git.
const assistantSettingsFileLoaded: boolean = require('./assistant/productionDefaults').applyProductionDefaults();

import { initDB, getDB } from './db';
import { redactUrl } from './services/redact';
import { repairSkippedStageTickets, recoverInterruptedTransitions } from './services/xlr8';
import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import projectRoutes from './routes/projects';
import taskRoutes, { publicTaskRouter } from './routes/tasks';
import approvalRoutes from './routes/approvals';
import assetRoutes from './routes/assets';
import notificationRoutes from './routes/notifications';
import messageRoutes from './routes/messages';
import reportRoutes from './routes/reports';
import categoryRoutes from './routes/categories';
import internalChatRoutes from './routes/internal-chat';
import emailRoutes from './routes/emails';
import contentRoutes from './routes/content';
import seoRoutes, { publicSeoRouter } from './routes/seo';
import adsRoutes, { publicAdsRouter } from './routes/ads';
import capacityRoutes from './routes/capacity';
import timeLogsRoutes from './routes/time-logs';
import contactFormsRoutes, { publicContactFormsRouter } from './routes/contact-forms';
import localSeoRoutes from './routes/local-seo';
import appSettingsRoutes from './routes/app-settings';
import xlr8Routes from './routes/xlr8';
import calendarRoutes from './routes/calendar';
import regularisationRoutes from './routes/regularisation';
import assistantRoutes from './assistant/routes';
import { requirePage } from './middleware/auth';
import { placeholderGuard } from './hr/placeholderGuard';
import { apiLimiter, writeLimiter, sensitiveLimiter, publicLinkLimiter } from './middleware/rateLimits';
import { startEmailScheduler, startRecurringTaskScheduler, scheduleWaitingReviewers } from './services/scheduler';

const app = express();
const httpServer = createServer(app);
io.attach(httpServer);

// Socket.io: user joins their own room by user id, and chat rooms by chat id
io.on('connection', (socket) => {
  socket.on('join', ({ userId, chatIds }: { userId: number; chatIds: number[] }) => {
    socket.join(`user:${userId}`);
    for (const id of chatIds) socket.join(`chat:${id}`);
  });
  socket.on('join-chat', ({ chatId }: { chatId: number }) => socket.join(`chat:${chatId}`));

  // WebRTC call signaling
  socket.on('call-offer', ({ to, from, offer, chatId, callerName, callType }) => {
    io.to(`user:${to}`).emit('call-incoming', { from, offer, chatId, callerName, callType });
  });
  socket.on('call-answer', ({ to, answer }) => {
    io.to(`user:${to}`).emit('call-answered', { answer });
  });
  socket.on('ice-candidate', ({ to, candidate }) => {
    io.to(`user:${to}`).emit('ice-candidate', { candidate });
  });
  socket.on('call-end', ({ to }) => {
    io.to(`user:${to}`).emit('call-ended');
  });
  socket.on('call-reject', ({ to }) => {
    io.to(`user:${to}`).emit('call-rejected');
  });
});

const PORT = process.env.PORT || 5000;

// HR office heartbeat agent signs the raw body, so it is read before the JSON parser
app.post('/api/hr-masters/office/sync-agent', express.raw({ type: '*/*', limit: '4kb' }), (req, res) => require('./hr/masters').officeSyncAgent(req, res));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Public contact-forms endpoints (embed config + submit): mounted before the
// global CORS policy below, since embedded WordPress sites call these
// cross-origin and set their own permissive CORS headers per-route.
// Its own rate limit (the /api/public limiter below never sees these, so nothing is counted twice)
app.use('/api/public/contact-forms', contactFormLimiter, signUploadLinks, publicContactFormsRouter);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false,
    // OpenStreetMap blocks tile requests that arrive without a Referer
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  })
);
// Open roles are public and read-only: any site (the Web Anatomy website) may list them from the browser, without cookies
app.get(['/api/public/careers/jobs', '/api/public/careers/jobs/:id'], cors({ origin: '*', credentials: false, methods: ['GET'] }));
app.use(cors({
  origin: process.env.FRONTEND_URL || ['http://localhost:5173', 'https://agency.webanatomy.in'],
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.options(/.*/, cors({
  origin: process.env.FRONTEND_URL || ['http://localhost:5173', 'https://agency.webanatomy.in'],
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
// Logged without secrets: public links, signed media and upload links carry their secret in the address
morgan.token('safe-url', (req: any) => redactUrl(req.originalUrl || req.url || ''));
app.use(morgan(':method :safe-url :status :response-time ms - :res[content-length]'));

// Uploads served only via authenticated /api/assets/:id/download

// Rate limits (per session; see middleware/rateLimits.ts)
app.use('/api/public', publicLinkLimiter);
app.use('/api', apiLimiter, writeLimiter);
app.use(['/api/users', '/api/auth/logout-all'], sensitiveLimiter);
// Every /uploads link in an API answer is signed for the person who was just allowed to see it
app.use('/api', signUploadLinks);

// HR placeholders (former employees kept for history) can't be the target of any ordinary write
app.use('/api', placeholderGuard(getDB));

// API Routes
app.use('/api/hr', require('./hr/routes').default);
app.use('/api/employees', require('./hr/employees').default);
app.use('/api/hr-masters', require('./hr/masters').default);
app.use('/api/hr-attendance', require('./hr/attendance').default);
app.use('/api/hr-leave', require('./hr/leave').default);
app.use('/api/hr-self', require('./hr/selfService').default);
app.use('/api/hr-payroll', require('./hr/payroll').default);
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/approvals', approvalRoutes);
app.use('/api/assets', assetRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/messages', messageRoutes);
// APIs that serve exactly one website page also require that page's permission (S9)
app.use('/api/reports', requirePage('/reports'), reportRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/internal-chat', internalChatRoutes);
app.use('/api/emails', emailRoutes);
app.use('/api/content', requirePage('/content'), contentRoutes);
app.use('/api/seo', requirePage('/seo'), seoRoutes);
app.use('/api/public/seo', publicSeoRouter);
app.use('/api/public/task', publicTaskRouter);
app.use('/api/ads', requirePage('/ads'), adsRoutes);
app.use('/api/public/ads', publicAdsRouter);
app.use('/api/capacity', capacityRoutes);
app.use('/api/time-logs', timeLogsRoutes);
app.use('/api/contact-forms', requirePage('/contact-forms'), contactFormsRoutes);
app.use('/api/local-seo', requirePage('/local-seo'), localSeoRoutes);
app.use('/api/app-settings', appSettingsRoutes);
app.use('/api/xlr8', xlr8Routes);
app.use('/api/calendar', calendarRoutes);
app.use('/api/regularisation', regularisationRoutes);
app.use('/api/assistant', assistantRoutes);
// Recruitment: internal (admins and managers) and the public careers pages
app.use('/api/my-interviews', require('./routes/myInterviews').default);
app.use('/api/policies', require('./routes/policies').default);
app.use('/api/todos', require('./routes/todos').default);
app.use('/api/public/todo', require('./routes/todos').publicTodoRouter);
app.use('/api/escalations', require('./routes/escalations').default);
app.use('/api/recruitment', require('./routes/recruitment').default);
app.use('/api/public/careers', require('./routes/publicRecruitment').default);
// Phase 4.5: admin-only control centre API. No action handlers are registered, so nothing can be retried or executed.
let assistantConfig: import('./assistant/config').AssistantConfig | null = null;
let assistantProblems: string[] = [];
// Reads the assistant settings (server .env, then assistant.production.env, then an AI key saved from the dashboard)
function loadAssistant(): void {
  try {
    assistantConfig = require('./assistant/config').loadAssistantConfig();
    assistantProblems = [];
    const c = assistantConfig!;
    // Safe summary only: no key, no secret, no phone numbers
    console.log(`[assistant] configured: enabled=${c.enabled} provider=${c.ai.provider} model=${c.ai.model ?? 'none'} timezone=${c.timezone} execution=${c.queue.executionEnabled ? 'ENABLED' : 'disabled'}`);
    if (c.queue.executionEnabled && !c.enabled) console.warn('[assistant] execution is switched on but the assistant is off: nothing will run');
  } catch (e: any) {
    assistantConfig = null;
    assistantProblems = Array.isArray(e?.problems) ? e.problems : [String(e?.message ?? e)];
    console.warn('[assistant] configuration is INVALID, so the assistant stays OFF and nothing will run:');
    for (const p of assistantProblems) console.warn(`[assistant]   - ${p}`);
    if (process.env.ASSISTANT_EXECUTION_ENABLED === 'true') console.error('[assistant] execution was requested but the configuration is invalid: execution stays OFF');
  }
}
loadAssistant();

// Starts the assistant worker and WhatsApp once, when the configuration is valid. Safe to call again: it only starts what is not running.
let assistantStarted = false;
async function startAssistantServices(): Promise<void> {
  if (assistantStarted || !assistantConfig?.enabled) return;
  assistantStarted = true;
  const { ticketRegistry, stillVerified } = require('./assistant/actions');
  const { recoverOnStartup, startWorker } = require('./assistant/worker');
  const registry = ticketRegistry(getDB());
  const settings = {
    workerId: `web-${process.pid}`, maxAttempts: assistantConfig.queue.maxAttempts, leaseSeconds: assistantConfig.queue.leaseSeconds,
    contextTtlSeconds: assistantConfig.contextTtlSeconds, executionEnabled: assistantConfig.queue.executionEnabled,
  };
  const deps = { db: getDB(), registry, stillVerified: (id: number) => stillVerified(getDB(), id), settings };
  await recoverOnStartup(deps).catch(() => console.error('[assistant-worker] startup recovery failed'));
  startWorker(deps);
  await startWhatsAppNow();
}

// Starts WhatsApp when it is not running and records why it could not, in plain words, for the dashboard.
// Called at boot, after a key is saved, and from the dashboard's Start WhatsApp button. Never creates a second connection.
let whatsappProblems: string[] = [];
async function startWhatsAppNow(): Promise<{ ok: boolean; problems: string[] }> {
  const runtime = require('./assistant/whatsapp/runtime');
  // Already running here, as the owner of the connection or on standby behind the copy that owns it
  if (runtime.startedHere()) { whatsappProblems = []; return { ok: true, problems: [] }; }
  if (!assistantConfig?.enabled) {
    whatsappProblems = assistantProblems.length ? assistantProblems : ['The assistant is switched off (ASSISTANT_ENABLED is not "true")'];
    return { ok: false, problems: whatsappProblems };
  }
  let waConfig: any;
  try { waConfig = require('./assistant/whatsapp/config').loadWhatsAppConfig(); }
  catch (e: any) {
    whatsappProblems = Array.isArray(e?.problems) ? e.problems : [String(e?.message ?? 'WhatsApp settings are invalid')];
    console.warn('[whatsapp] configuration is INVALID, so WhatsApp stays OFF:');
    for (const p of whatsappProblems) console.warn(`[whatsapp]   - ${p}`);
    return { ok: false, problems: whatsappProblems };
  }
  if (!waConfig.enabled) { whatsappProblems = ['WhatsApp is switched off (ASSISTANT_WHATSAPP_ENABLED is not "true")']; return { ok: false, problems: whatsappProblems }; }
  const c = assistantConfig;
  try {
    await runtime.startWhatsApp(getDB(), {
      ai: new (require('./assistant/aiUsage').RecordingAIProvider)(require('./assistant/ai').createAIProvider(c.ai), getDB), timezone: c.timezone, contextTtlSeconds: c.contextTtlSeconds,
      confirmationTtlSeconds: c.confirmationTtlSeconds, queueExpirySeconds: c.queue.queueExpirySeconds, executionEnabled: c.queue.executionEnabled,
    }, waConfig);
    console.log('[whatsapp] adapter started; pairing is needed until a session exists');
    whatsappProblems = [];
    return { ok: true, problems: [] };
  } catch (e: any) {
    whatsappProblems = [`WhatsApp could not start: ${String(e?.message ?? 'error').replace(/\+?\d{8,}/g, '[number]').slice(0, 160)}`];
    console.error('[whatsapp] did not start:', whatsappProblems[0]);
    return { ok: false, problems: whatsappProblems };
  }
}

// A key saved in the dashboard: used when the server's .env has none, then the assistant starts without a restart
async function useStoredAiKey(): Promise<void> {
  if (process.env.ASSISTANT_AI_API_KEY || process.env.OPENAI_API_KEY) return;
  const key = await require('./assistant/settingsStore').loadAiKey(getDB());
  if (key) { process.env.ASSISTANT_AI_API_KEY = key; loadAssistant(); }
}
const assistantRegistry = new (require('./assistant/executor').HandlerRegistry)();
app.use('/api/assistant-admin', require('./assistant/adminApi').createAssistantAdminRouter({ getDB, registry: assistantRegistry, config: () => assistantConfig,
  setup: () => ({ problems: assistantProblems, whatsappProblems, nodeEnv: process.env.NODE_ENV ?? 'not set', settingsFileLoaded: assistantSettingsFileLoaded }),
  whatsappStart: () => startWhatsAppNow(),
  onAiKeySaved: async (key: string) => { process.env.ASSISTANT_AI_API_KEY = key; loadAssistant(); await startAssistantServices(); await startWhatsAppNow(); return { running: !!assistantConfig?.enabled, problems: assistantProblems }; }, whatsappStatus: () => require('./assistant/whatsapp/runtime').getWhatsAppStatus(), whatsappPairing: () => require('./assistant/whatsapp/runtime').getPairingCode(), whatsappNewPairing: () => require('./assistant/whatsapp/runtime').requestNewPairing(), whatsappGroups: () => require('./assistant/whatsapp/runtime').listWhatsAppGroups() }));

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// Serve uploaded files (assets, chat attachments) — always, dev and prod
// Signed links only (avatars excepted), always sandboxed: an uploaded page can never run as Loop
app.use('/uploads', guardUploads, express.static(path.join(__dirname, '../uploads'), { index: false, dotfiles: 'deny' }));

// Serve built frontend in production (frontend/dist → backend/public via build script)
if (process.env.NODE_ENV === 'production') {
  const frontendDist = path.join(__dirname, '../public');
  // Built files have a hash in their name, so they never change: cache for a year. index.html always revalidates.
  app.use('/assets', express.static(path.join(frontendDist, 'assets'), { immutable: true, maxAge: '365d', index: false }));
  app.use(express.static(frontendDist, { setHeaders: (res, file) => { if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); } }));
  // SPA fallback — use app.use (Express 5 no longer accepts '*' wildcard in app.get)
  app.use((req, res) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) {
      res.status(404).json({ error: 'Not found' });
    } else {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(frontendDist, 'index.html'));
    }
  });
}

initDB()
  .then(async () => {
    const recovered = await recoverInterruptedTransitions(getDB()).catch((e) => { console.error('[xlr8] recovery failed', e); return 0; });
    if (recovered) console.log(`[xlr8] restored ${recovered} interrupted ticket transition(s)`);
    await repairSkippedStageTickets(getDB()).catch((e) => console.error('[xlr8] skip repair failed', e));
    // Assistant worker and WhatsApp: only when the assistant is on (an AI key saved in the dashboard counts too)
    await useStoredAiKey().catch(() => console.error('[assistant] stored settings could not be read'));
    // The WhatsApp group chosen in the dashboard, if any, replaces the default group
    await require('./assistant/settingsStore').loadNotificationGroup(getDB()).then((jid: string | null) => require('./services/assignmentNotices').setChosenNotificationGroup(jid)).catch(() => undefined);
    await startAssistantServices();
    startEmailScheduler();
    startRecurringTaskScheduler();
    // Clock-in reminder (hr/clockReminder.ts) is built but switched off on request (7 Dec): not started here
    // Recruitment recordings past the retention period are deleted, once a day
    const purge = () => require('./services/recruitment').purgeOldRecordings(getDB()).catch(() => console.error('[recruitment] retention clean-up failed'));
    purge(); setInterval(purge, 24 * 3600_000).unref();
    // Holidays count like weekends for reminders, alerts and delay (utils/workHours)
    const hol = () => require('./utils/workHours').loadHolidays(getDB()).catch(() => console.error('[holidays] load failed'));
    hol(); setInterval(hol, 10 * 60_000).unref();
    // Halt requests nobody answered in time go to every manager (xlr8.escalateHaltRequests)
    const halts = () => require('./services/xlr8').escalateHaltRequests(getDB()).catch(() => console.error('[xlr8] halt hand-over failed'));
    halts(); setInterval(halts, 60_000).unref();
    // A rejection email that failed to send (e.g. a Gmail login problem) is retried every hour, up to 5 times
    const retryMail = () => require('./scripts/resendRejections').retryFailedRejections(getDB()).catch(() => console.error('[recruitment] email retry failed'));
    setInterval(retryMail, 3600_000).unref();
    // Video interview reminders (day 3, last 24 hours) and closing applications whose interview was never taken
    const remind = () => require('./services/recruitment').runInterviewReminders(getDB()).catch(() => console.error('[recruitment] interview reminders failed'));
    remind(); setInterval(remind, 3600_000).unref();
    // Stages finished after hours are handed to the next person at 9 am on the next working day (checked every minute)
    const release = () => require('./services/xlr8').releaseHeldTickets(getDB()).catch(() => console.error('[xlr8] held ticket release failed'));
    release(); setInterval(release, 60_000).unref();
    // To-do alarms: due ones are sent to the owner on WhatsApp (checked every minute)
    const alarms = () => require('./services/todos').runTodoAlarms(getDB()).catch(() => console.error('[todos] alarms failed'));
    alarms(); setInterval(alarms, 60_000).unref();
    // Task timers left running at night are stopped (at the clock-out time when there is one)
    setInterval(() => require('./services/tasks').stopForgottenTimers(getDB()).catch(() => console.error('[timers] night stop failed')), 10 * 60_000).unref();
    // Recordings that were being built when the server stopped are built again (their uploaded chunks are kept)
    require('./services/recruitment').resumeProcessing(getDB()).catch(() => console.error('[recruitment] recording processing could not resume'));
    // Interview transcripts (whisper.cpp, on this server): queued jobs, claimed with a lease so instances never collide
    require('./services/transcription').startTranscriptionWorker(getDB(), require('./services/recruitment').recordingDir);
    // AI evaluation of finished transcripts: does nothing unless INTERVIEW_AI=on
    require('./services/interviewEvaluation').startEvaluationWorker(getDB());
    scheduleWaitingReviewers(getDB()).catch((err) => console.error('[scheduler] Waiting reviews error:', err));
    httpServer.listen(PORT, () => console.log(`Agency API running on port ${PORT}`));
    httpServer.setTimeout(120000);
  })
  .catch((err) => {
    console.error('DB init failed:', err);
    process.exit(1);
  });

export default app;
