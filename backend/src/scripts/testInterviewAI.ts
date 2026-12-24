// Evaluates exactly one internal test interview with the real AI provider, then checks what was saved.
//
//   node dist/scripts/testInterviewAI.js <interview id> --confirm-internal-test                 development
//   node dist/scripts/testInterviewAI.js <interview id> --confirm-internal-test --allow-live    live app
//
// Needs INTERVIEW_AI_API_KEY and INTERVIEW_AI_MODEL. Never starts the background worker, never touches another interview,
// and never skips consent or the admin's approval. Prints numbers only: no names, transcript text or keys.
import dotenv from 'dotenv';
if (require.main === module) dotenv.config();
import type { Knex } from 'knex';
import { initDB, getDB } from '../db';
import { consentOff, mayUseAI, noticeApproved } from '../services/interviewConsent';
import { configuredAI, enqueueEvaluation, EvaluationAI, runOnce } from '../services/interviewEvaluation';
import { DIMENSIONS } from '../services/interviewRubrics';
import { PRICES } from '../services/interviewBenchmark';

const FLAG = '--confirm-internal-test'; const LIVE = '--allow-live';
export const USAGE = `Use: node dist/scripts/testInterviewAI.js <interview id> ${FLAG} (on the live app also ${LIVE})`;

/** Exactly one interview number and the flag, plus the second flag in production; anything else is refused. */
export function readArgs(args: string[], env: NodeJS.ProcessEnv = process.env): number {
  const ids = args.filter((a) => a !== FLAG && a !== LIVE);
  if (!ids.length) throw new Error(`Interview ID is missing. ${USAGE}`);
  if (ids.length > 1 || !/^[1-9]\d{0,9}$/.test(ids[0])) throw new Error(`Give exactly one interview ID, a whole number. ${USAGE}`);
  if (!args.includes(FLAG)) throw new Error(`Add ${FLAG} to confirm that this interview is by an internal tester, not a real candidate.`);
  if (env.NODE_ENV === 'production' && !args.includes(LIVE)) throw new Error(`Refused: this is the live app. Add ${LIVE} to allow this one evaluation here.`);
  return Number(ids[0]);
}

/** The AI for this run only. INTERVIEW_AI stays as it is, so no worker is switched on. */
export function readAI(db: () => Knex, env: NodeJS.ProcessEnv = process.env): EvaluationAI {
  const missing = ['INTERVIEW_AI_API_KEY', 'INTERVIEW_AI_MODEL'].filter((k) => !env[k]?.trim());
  if (missing.length) throw new Error(`Not configured: ${missing.join(' and ')}`);
  const ai = configuredAI(db, { ...env, INTERVIEW_AI: 'on' });
  if ('off' in ai) throw new Error(ai.off);
  return ai;
}

async function check(db: Knex, id: number, provider: string) {
  if (consentOff()) throw new Error('Refused: INTERVIEW_AI_CONSENT=off is set. This test never skips consent');
  const iv = await db('rec_interviews').where({ id }).first('status', 'recording_deleted_at', 'consent_version', 'ai_evaluation_consent');
  if (!iv) throw new Error(`Interview ${id} was not found`);
  const t = await db('rec_transcripts').where({ interview_id: id }).first('status');
  if (iv.status !== 'submitted' || iv.recording_deleted_at || t?.status !== 'completed') throw new Error(`Interview ${id} has no completed transcript (interview: ${iv.recording_deleted_at ? 'recording deleted' : iv.status}, transcript: ${t?.status ?? 'none'})`);
  if (!mayUseAI(iv, provider)) throw new Error(`Interview ${id} has no AI evaluation consent for this provider`);
  if (!(await noticeApproved(db, provider))) throw new Error('No admin-approved consent notice in use covers this AI provider');
}

/** What is wrong with a saved evaluation. Says where, never quotes what was said. */
export function verifySaved(row: any, segments: any[], positions: number[]): string[] {
  const out: string[] = [];
  if (row.status !== 'completed' || !row.completed_at) out.push('status: not completed');
  let r: any; try { r = JSON.parse(row.result); } catch { /* reported below */ }
  if (!r || typeof r !== 'object') return [...out, 'result: missing or not valid JSON'];
  for (const d of DIMENSIONS) {
    const s = r.scores?.[d];
    if (!s?.explanation) out.push(`scores.${d}: missing or without explanation`);
    else if (s.score !== null && !(Number.isInteger(s.score) && s.score >= 0 && s.score <= 10)) out.push(`scores.${d}: not a whole number from 0 to 10`);
    else if (s.score !== null && !s.evidence?.length) out.push(`scores.${d}: has no evidence`);
  }
  const got = (r.questions ?? []).map((q: any) => q.position);
  if (!got.length || JSON.stringify([...got].sort((a, b) => a - b)) !== JSON.stringify([...positions].sort((a, b) => a - b))) out.push('questions: not one analysis for each interview question');
  for (const q of r.questions ?? []) if (!q.summary || !q.quality_explanation) out.push(`question ${q.position}: explanation missing`);
  // Every quote anywhere in the result, found by its place in the structure
  const walk = (v: any, at: string) => {
    if (!v || typeof v !== 'object') return;
    if (typeof v.start === 'number' || typeof v.end === 'number') {
      if (!(Number.isFinite(v.start) && Number.isFinite(v.end) && v.start >= 0 && v.end >= v.start)) out.push(`${at}: time is not valid`);
      if (!segments.some((s) => s.question === v.question && s.start === v.start && s.end === v.end && s.text === v.text)) out.push(`${at}: does not match the transcript`);
      return;
    }
    for (const [k, x] of Object.entries(v)) walk(x, at ? `${at}.${k}` : k);
  };
  walk(r, '');
  return out;
}

export type Report = { interview: number; status: string; note: string | null; model: string; questions: number; scores: Record<string, number | null> | null; tokens: { input: number; output: number } | null; cost: number | null; seconds: number; errors: string[] };

export async function testInterview(db: Knex, id: number, ai: EvaluationAI): Promise<Report> {
  await check(db, id, ai.provider);
  const started = Date.now();
  const job = await enqueueEvaluation(db, id, ai);   // checks consent, approval and transcript again
  if (!job) throw new Error(`Interview ${id} cannot be evaluated`);
  const get = () => db('rec_ai_evaluations').where({ id: job.id }).first();
  const count = async () => Number((await db('rec_ai_evaluations').where({ interview_id: id }).count({ n: '*' }).first() as any).n);
  let note = job.status === 'completed' ? 'Already evaluated with the same input: nothing was sent' : null;
  let ran = false;
  if (job.status === 'pending') {
    ran = (await runOnce(db, ai, new Date(), id)) !== null;
    if (!ran) note = 'Not run: it is waiting for a retry or another process has it';
    // A failed try must not stay in the queue, or a worker switched on later would send it by itself
    else await db('rec_ai_evaluations').where({ interview_id: id, status: 'pending' }).update({ status: 'failed', next_attempt_at: null, updated_at: new Date() });
  } else if (job.status === 'processing') note = 'Not run: another process is evaluating it now';
  const row = await get(); const seconds = (Date.now() - started) / 1000; const errors: string[] = [];
  const base = { interview: id, note, model: row?.model_used || ai.model, seconds };
  if (row?.status !== 'completed') {
    if (row?.result) errors.push('a result was saved although the evaluation did not complete');
    if (row?.error_code) errors.push(`${row.error_code}: ${row.error}`);
    if (!row) errors.push('the evaluation was deleted while it ran');
    if (row?.status === 'superseded') errors.push('the transcript, rubric or job changed while it ran: run the test again');
    return { ...base, status: row?.status ?? 'missing', questions: 0, scores: null, tokens: null, cost: null, errors };
  }
  const t = await db('rec_transcripts').where({ interview_id: id }).first('segments');
  errors.push(...verifySaved(row, JSON.parse(t?.segments || '[]'), (await db('rec_interview_questions').where({ interview_id: id }).pluck('position')).map(Number)));
  // Asking again must find the same evaluation, not make another
  const before = await count(); const again = await enqueueEvaluation(db, id, ai);
  if (again?.id !== job.id || again?.status !== 'completed' || (await count()) !== before) errors.push('duplicate check: asking again did not return the same evaluation');
  let r: any = {}; try { r = JSON.parse(row.result) ?? {}; } catch { /* already in errors */ }
  const price = PRICES[row.model]; const tokens = row.input_tokens || row.output_tokens ? { input: row.input_tokens, output: row.output_tokens } : null;
  return {
    ...base, status: row.status, questions: r.questions?.length ?? 0, scores: Object.fromEntries(DIMENSIONS.map((d) => [d, r.scores?.[d]?.score ?? null])), tokens,
    cost: price && tokens ? (tokens.input * price.input + tokens.output * price.output) / 1e6 : null, errors,
  };
}

export function format(r: Report): string {
  return [
    `Interview: ${r.interview}`, `Status: ${r.status}${r.note ? ` (${r.note})` : ''}`, `Model: ${r.model}`, `Questions evaluated: ${r.questions}`,
    ...DIMENSIONS.map((d) => `  ${d.replace(/_/g, ' ')}: ${r.scores ? (r.scores[d] === null ? 'unavailable' : `${r.scores[d]}/10`) : '-'}`),
    `Tokens: ${r.tokens ? `${r.tokens.input} in, ${r.tokens.output} out` : 'not reported'}`, ...(r.cost === null ? [] : [`Approximate cost: $${r.cost.toFixed(4)}`]),
    `Duration: ${r.seconds.toFixed(1)} s`, r.errors.length ? `Validation errors:\n${r.errors.map((e) => `  - ${e}`).join('\n')}` : 'Validation errors: none',
  ].join('\n');
}

async function main() {
  const id = readArgs(process.argv.slice(2));
  const ai = readAI(getDB);      // before the database is opened
  await initDB();
  const r = await testInterview(getDB(), id, ai);
  console.log(format(r));
  return r.status === 'completed' && !r.errors.length ? 0 : 1;
}
if (require.main === module) main().then((code) => process.exit(code), (e) => { console.error(String(e?.message ?? 'Unexpected error')); process.exit(1); });
