// AI evaluation jobs for interviews. The transcription service is never touched: this worker looks for transcripts it
// has already finished. One row per distinct input (transcript, questions, job, rubric, prompt, model), so the same work is
// never done twice and older results stay. Results only inform reviewers: nothing here changes an application.
// Three locks, because it sends interview text to an outside AI provider: INTERVIEW_AI=on, an admin-approved notice, and only for
// interviews whose candidate ticked the optional AI evaluation box on a notice naming that provider (interviewConsent.ts).
// INTERVIEW_AI_CONSENT=off removes the last two, for internal testing only.
import crypto from 'crypto';
import type { Knex } from 'knex';
import { AIError, AIProvider, createAIProvider } from '../assistant/ai';
import { RecordingAIProvider } from '../assistant/aiUsage';
import { ServiceError } from './access';
import { agreedToAI, consentOff, mayUseAI, noticeApproved } from './interviewConsent';
import { ensureRubricSchema, levelTable, rubricFor } from './interviewRubrics';
import { EvaluationInput, evaluateTranscript, PROMPT_VERSION, jobText } from './interviewEvaluator';
import type { Actor } from './recruitment';

export const MAX_ATTEMPTS = 3;
const LEASE_MS = 10 * 60_000;           // renewed every minute while a job runs, so only a dead instance lets it lapse
const RETRY_MS = 2 * 60_000;            // 2 minutes, then 4
const AUTO_WINDOW_MS = 24 * 3600_000;   // switching the feature on never evaluates (and pays for) the whole archive
const INSTANCE = crypto.randomUUID();
const sha = (v: unknown) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');

export async function ensureEvaluationSchema(db: Knex) {
  await ensureRubricSchema(db);
  if (await db.schema.hasTable('rec_ai_evaluations')) return;
  await db.schema.createTable('rec_ai_evaluations', (t) => {
    t.increments('id').primary();
    t.integer('interview_id').unsigned().notNullable().references('id').inTable('rec_interviews').onDelete('CASCADE');
    t.string('status', 12).notNullable().defaultTo('pending');   // pending | processing | completed | failed | superseded
    t.string('input_key', 64).notNullable();                      // hash of everything below that decides the result
    t.string('transcript_hash', 64).notNullable(); t.string('transcript_model', 100);
    t.string('rubric_version', 40).notNullable(); t.text('rubric', 'mediumtext').notNullable();   // JSON: the rubric and job text as used
    t.string('prompt_version', 30).notNullable();
    t.string('provider', 20).notNullable(); t.string('model', 100).notNullable(); t.string('model_used', 100);   // asked for, and what the provider says answered
    t.text('result', 'mediumtext');                                // JSON, see interviewEvaluator
    t.string('error_code', 30); t.text('error');
    t.integer('input_tokens').notNullable().defaultTo(0); t.integer('output_tokens').notNullable().defaultTo(0);
    t.integer('attempts').notNullable().defaultTo(0); t.timestamp('next_attempt_at').nullable();
    t.string('claimed_by', 40); t.timestamp('lease_until').nullable();
    t.integer('requested_by').unsigned().nullable();               // null = started by itself after transcription
    t.timestamp('created_at').defaultTo(db.fn.now()); t.timestamp('updated_at').defaultTo(db.fn.now()); t.timestamp('completed_at').nullable();
    t.unique(['interview_id', 'input_key'], { indexName: 'rec_ai_evaluations_input_uq' });
    t.index(['status'], 'rec_ai_evaluations_status_idx');
  });
}

export type EvaluationAI = { provider: string; model: string; ai: AIProvider };

/** The configured AI, or why there is none. Only the dedicated key counts: the assistant's key is never borrowed. */
export function configuredAI(db: () => Knex, env: NodeJS.ProcessEnv = process.env): EvaluationAI | { off: string } {
  if (env.INTERVIEW_AI !== 'on') return { off: 'AI evaluation is switched off (INTERVIEW_AI is not "on")' };
  const provider = (env.INTERVIEW_AI_PROVIDER || 'openai').toLowerCase();
  const model = env.INTERVIEW_AI_MODEL;
  const apiKey = env.INTERVIEW_AI_API_KEY?.trim();
  if (!['openai', 'anthropic', 'gemini'].includes(provider)) return { off: 'INTERVIEW_AI_PROVIDER must be openai, anthropic or gemini' };
  if (!model) return { off: 'INTERVIEW_AI_MODEL is not set' };
  if (!apiKey) return { off: 'INTERVIEW_AI_API_KEY is not set' };
  const timeoutMs = Number(env.INTERVIEW_AI_TIMEOUT_MS) || 180_000;
  return { provider, model, ai: new RecordingAIProvider(createAIProvider({ provider: provider as 'openai', model, apiKey, timeoutMs, maxOutputTokens: 16_000 }), db) };
}

/** What would be evaluated now, or null when the interview has no finished transcript or the candidate did not agree to it. */
async function currentInput(db: Knex, interviewId: number, ai: { provider: string; model: string }) {
  if (!(await noticeApproved(db, ai.provider))) return null;
  const row = await db('rec_interviews as i').join('rec_applications as a', 'a.id', 'i.application_id').join('rec_jobs as j', 'j.id', 'a.job_id').join('rec_transcripts as t', 't.interview_id', 'i.id')
    .where('i.id', interviewId).where({ 'i.status': 'submitted', 't.status': 'completed' }).whereNull('i.recording_deleted_at').where(agreedToAI(ai.provider))
    .first('j.role_id', 'j.title', 'j.description', 'j.responsibilities', 'j.qualifications', 'j.skills', 'j.experience', 'a.name', 't.segments', 't.model as transcript_model');
  if (!row) return null;
  const { version, rubric } = await rubricFor(db, row.role_id ?? null);
  const questions = await db('rec_interview_questions').where({ interview_id: interviewId }).orderBy('position').select('position', 'text');
  const input: EvaluationInput = { names: row.name, job: jobText(row), rubric, questions, lines: JSON.parse(row.segments || '[]') };
  const transcript_hash = sha([row.transcript_model, input.lines]);
  const about = {
    transcript_hash, transcript_model: row.transcript_model, rubric_version: version, rubric: JSON.stringify({ ...rubric, levels: levelTable(), job: input.job }),   // the exact guide and levels used
    prompt_version: PROMPT_VERSION, provider: ai.provider, model: ai.model,
  };
  return { input, about, key: sha([transcript_hash, questions, rubric, input.job, PROMPT_VERSION, ai.provider, ai.model]) };
}

/** Queues an evaluation unless the very same one exists; a failed one starts again. */
export async function enqueueEvaluation(db: Knex, interviewId: number, ai: { provider: string; model: string }, requestedBy: number | null = null) {
  const cur = await currentInput(db, interviewId, ai);
  if (!cur) return null;
  const mine = () => db('rec_ai_evaluations').where({ interview_id: interviewId, input_key: cur.key });
  // Waiting jobs for an older transcript, rubric or model are no longer wanted
  await db('rec_ai_evaluations').where({ interview_id: interviewId, status: 'pending' }).whereNot({ input_key: cur.key }).update({ status: 'superseded', updated_at: new Date() });
  if (!(await mine().first('id'))) {
    await db('rec_ai_evaluations').insert({ interview_id: interviewId, input_key: cur.key, ...cur.about, requested_by: requestedBy })
      .catch((e: any) => { if (!/unique|duplicate/i.test(String(e?.message))) throw e; });
  }
  await mine().whereIn('status', ['failed', 'superseded']).update({ status: 'pending', attempts: 0, next_attempt_at: null, error: null, error_code: null, updated_at: new Date() });
  return mine().first('id', 'status');
}

export const removeEvaluations = (db: Knex, interviewId: number) => db('rec_ai_evaluations').where({ interview_id: interviewId }).del();

export async function requestEvaluation(db: Knex, actor: Actor, interviewId: number, ai = configuredAI(() => db)) {
  const iv = await db('rec_interviews').where({ id: interviewId }).first('application_id', 'consent_version', 'ai_evaluation_consent');
  if (!iv) throw new ServiceError(404, 'Interview not found');
  if ('off' in ai) throw new ServiceError(503, ai.off);
  if (!(await noticeApproved(db, ai.provider))) throw new ServiceError(409, 'No admin-approved consent notice covers this AI provider. Approve one in Recruitment settings first');
  if (!mayUseAI(iv, ai.provider)) throw new ServiceError(409, 'This candidate did not agree to AI-assisted evaluation, so the interview cannot be evaluated by AI');
  const job = await enqueueEvaluation(db, interviewId, ai, actor.id);
  if (!job) throw new ServiceError(409, 'This interview has no finished transcript to evaluate');
  if (job.status === 'pending') await (await import('./recruitment')).log(db, { application_id: iv.application_id, action: 'ai_evaluation_requested', actor });
  return job;
}

/** For reviewers (the route allows admins and managers only): the newest evaluation, and the versions before it. */
export async function evaluationFor(db: Knex, interviewId: number, ai = configuredAI(() => db)) {
  if (!(await db('rec_interviews').where({ id: interviewId }).first('id'))) throw new ServiceError(404, 'Interview not found');
  const rows = await db('rec_ai_evaluations').where({ interview_id: interviewId }).whereNot({ status: 'superseded' }).orderBy('updated_at', 'desc').orderBy('id', 'desc')
    .select('id', 'status', 'transcript_hash', 'transcript_model', 'rubric_version', 'rubric', 'prompt_version', 'provider', 'model', 'model_used', 'result', 'error_code', 'error', 'attempts', 'requested_by', 'created_at', 'completed_at');
  const t = await db('rec_transcripts').where({ interview_id: interviewId }).first('status', 'model', 'segments');
  const hash = t?.status === 'completed' ? sha([t.model, JSON.parse(t.segments || '[]')]) : null;
  const shape = ({ result, transcript_hash, rubric, ...r }: any) => ({ ...r, guide: { dimensions: JSON.parse(rubric).dimensions, expected_concepts: JSON.parse(rubric).expected_concepts, levels: JSON.parse(rubric).levels ?? null }, transcript_changed: transcript_hash !== hash, result: result ? JSON.parse(result) : null });
  return {
    enabled: !('off' in ai), disabled_reason: 'off' in ai ? ai.off : null, transcript_status: t?.status ?? null,
    status: rows[0]?.status ?? 'not_started', evaluation: rows[0] ? shape(rows[0]) : null,
    // A newer run that is waiting or failed must not hide the last finished one from reviewers
    last_completed: rows[0]?.status !== 'completed' && rows.find((r: any) => r.status === 'completed' && r.result) ? shape(rows.find((r: any) => r.status === 'completed' && r.result)) : null,
    history: rows.slice(1).map((r: any) => { const { result, guide, ...rest } = shape(r); return rest; }),
  };
}

// One atomic UPDATE decides the owner, as for transcripts
const claimable = (q: Knex.QueryBuilder, now: Date) => q.where('attempts', '<', MAX_ATTEMPTS).andWhere((w) => w
  .where((p) => p.where('status', 'pending').andWhere((n) => n.whereNull('next_attempt_at').orWhere('next_attempt_at', '<=', now)))
  .orWhere((p) => p.where('status', 'processing').andWhere('lease_until', '<', now)));
const scope = (db: Knex, only?: number) => db('rec_ai_evaluations').modify((q) => { if (only !== undefined) q.where({ interview_id: only }); });
export async function claim(db: Knex, now = new Date(), only?: number) {
  const next = await claimable(scope(db, only), now).orderBy('id').first('id');
  if (!next) return null;
  const n = await claimable(db('rec_ai_evaluations').where({ id: next.id }), now)
    .update({ status: 'processing', claimed_by: INSTANCE, lease_until: new Date(now.getTime() + LEASE_MS), attempts: db.raw('attempts + 1'), updated_at: now });
  return n === 1 ? db('rec_ai_evaluations').where({ id: next.id }).first() : null;
}

/** Runs at most one job. Returns its new status, or null when none was free. only: leave every other interview alone. */
export async function runOnce(db: Knex, ai: EvaluationAI, now = new Date(), only?: number) {
  await scope(db, only).where({ status: 'processing' }).andWhere('lease_until', '<', now).andWhere('attempts', '>=', MAX_ATTEMPTS)
    .update({ status: 'failed', error_code: 'interrupted', error: 'Stopped repeatedly before finishing', claimed_by: null, lease_until: null, updated_at: now });
  const job = await claim(db, now, only); if (!job) return null;
  // The attempt number is part of ownership: a run that lost its lease can never overwrite the one that took over
  const finish = (values: object) => db('rec_ai_evaluations').where({ id: job.id, claimed_by: INSTANCE, attempts: job.attempts, status: 'processing' }).update({ claimed_by: null, lease_until: null, updated_at: new Date(), ...values });
  const renew = setInterval(() => { void db('rec_ai_evaluations').where({ id: job.id, claimed_by: INSTANCE, attempts: job.attempts, status: 'processing' }).update({ lease_until: new Date(Date.now() + LEASE_MS) }).catch(() => undefined); }, 60_000);
  renew.unref?.();
  try {
    const cur = await currentInput(db, job.interview_id, ai);
    if (!cur || cur.key !== job.input_key) {   // transcript, rubric or model changed while waiting
      await finish({ status: 'superseded' });
      if (cur) await enqueueEvaluation(db, job.interview_id, ai, job.requested_by);
      return 'superseded';
    }
    const r = await evaluateTranscript(ai.ai, cur.input);
    // A recording deleted meanwhile took this row with it, so nothing is written back
    const saved = await finish({ status: 'completed', result: JSON.stringify(r.result), model_used: r.model, input_tokens: r.usage.inputTokens, output_tokens: r.usage.outputTokens, error: null, error_code: null, next_attempt_at: null, completed_at: new Date() });
    return saved ? 'completed' : 'lost';
  } catch (e: any) {
    const known = e instanceof AIError;
    const last = (known && !e.retryable) || job.attempts >= MAX_ATTEMPTS;
    // AIError messages never hold provider replies or keys; anything else is only named
    await finish({ status: last ? 'failed' : 'pending', error_code: known ? e.code : 'unexpected', error: known ? e.message : 'Unexpected error while evaluating', next_attempt_at: last ? null : new Date(now.getTime() + RETRY_MS * 2 ** (job.attempts - 1)) });
    console.error(`[interview-ai] interview ${job.interview_id}: ${last ? 'failed' : 'will retry'} (${known ? e.code : e?.name ?? 'error'})`);
    return last ? 'failed' : 'pending';
  } finally { clearInterval(renew); }
}

/** Queues recently finished transcripts that were never evaluated. Older ones only when an admin asks. */
export async function queueFinished(db: Knex, ai: { provider: string; model: string }, now = new Date()) {
  const done = await db('rec_transcripts as t').join('rec_interviews as i', 'i.id', 't.interview_id').where({ 't.status': 'completed', 'i.status': 'submitted' }).whereNull('i.recording_deleted_at').where(agreedToAI(ai.provider))
    .where('t.updated_at', '>', new Date(now.getTime() - AUTO_WINDOW_MS)).select('t.interview_id', 't.model', 't.segments');
  for (const t of done) {
    if (await db('rec_ai_evaluations').where({ interview_id: t.interview_id, transcript_hash: sha([t.model, JSON.parse(t.segments || '[]')]) }).whereNot({ status: 'superseded' }).first('id')) continue;
    await enqueueEvaluation(db, t.interview_id, ai);
  }
}

export function startEvaluationWorker(db: Knex, everyMs = 30_000) {
  if (process.env.INTERVIEW_AI !== 'on') return;
  if (consentOff()) console.warn('[interview-ai] INTERVIEW_AI_CONSENT=off: consent is not checked. For internal testing only');
  let busy = false; let said = '';
  const tick = async () => {
    if (busy) return; busy = true;
    try {
      const ai = configuredAI(() => db);
      if ('off' in ai) { if (said !== ai.off) console.warn(`[interview-ai] ${said = ai.off}`); return; }
      await queueFinished(db, ai);
      while (await runOnce(db, ai)) { /* until nothing is ready */ }
    } catch (e: any) { console.error(`[interview-ai] worker error (${e?.code ?? e?.name ?? 'error'})`); } finally { busy = false; }
  };
  setInterval(tick, everyMs).unref();
  void tick();
}
