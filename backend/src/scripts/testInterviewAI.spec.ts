/// <reference types="node" />
// The one-interview test command, with a scripted AI (no network).
for (const k of Object.keys(process.env)) if (/^(INTERVIEW_AI|ASSISTANT_AI|OPENAI_)/.test(k)) delete process.env[k];
process.env.SQLITE_FILE = ':memory:';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { initDB, getDB } from '../db';
import { AIError, MockAIProvider } from '../assistant/ai';
import { approveConsent } from '../services/interviewConsent';
import { enqueueEvaluation } from '../services/interviewEvaluation';
import { DIMENSIONS } from '../services/interviewRubrics';
import { format, readAI, readArgs, testInterview, verifySaved } from './testInterviewAI';

const db = () => getDB(); const FLAG = '--confirm-internal-test'; let job = 0; let n = 0;
const boss = { id: 1, role: 'admin', name: 'Boss' } as any;
before(async () => { await initDB(); [job] = await db()('rec_jobs').insert({ public_id: 'one', title: 'SEO', status: 'published' }); });
after(async () => { await db().destroy(); });
beforeEach(async () => { await approveConsent(db(), boss, 'v2'); await db()('rec_ai_evaluations').del(); });

const LINES = [{ question: 0, start: 1, end: 5, text: 'Secretwords help pages show up in search results.' }];
async function interview(over: { consent?: boolean; version?: string; transcript?: string | null } = {}) {
  n++; const now = new Date();
  const [a] = await db()('rec_applications').insert({ ref: `T${n}`, access_hash: `t${n}`.padStart(64, '0'), job_id: job, name: 'Priya Secretname', email: 'secret@x.test', phone: '1', resume_file: 'r', resume_name: 'r', status: 'under_review' });
  const [iv] = await db()('rec_interviews').insert({ application_id: a, status: 'submitted', consent_at: now, consent_version: over.version ?? 'v2', ai_evaluation_consent: over.consent ?? true, seconds_per_question: 60, started_at: now });
  await db()('rec_interview_questions').insert([{ interview_id: iv, position: 0, category: 'T', text: 'What is SEO?' }, { interview_id: iv, position: 1, category: 'T', text: 'And ads?' }]);
  if (over.transcript !== null) await db()('rec_transcripts').insert({ interview_id: iv, status: over.transcript ?? 'completed', text: 'x', segments: JSON.stringify(LINES), model: 'm', updated_at: now });
  return Number(iv);
}
const good = () => JSON.stringify({ questions: [{ position: 0, evidence: 'partial', summary: 's', technical_accuracy: 6, technical_accuracy_band: 'Adequate', quality_explanation: 'q', lines: ['L1'], correct_concepts: [], incorrect_concepts: [], missing_concepts: [] }],
  scores: Object.fromEntries(DIMENSIONS.map((d, i) => [d, i ? { score: 6, band: 'Adequate', explanation: 'x', lines: ['L1'] } : { score: null, band: null, explanation: 'x', lines: [] }])), strengths: [], knowledge_gaps: [], improvement_areas: [], follow_up_questions: [],
  evidence_quality: { level: 'weak', explanation: 'x' }, assessment_confidence: { level: 'low', explanation: 'x' } });
const says = (reply: () => string) => { const ai = new MockAIProvider(reply); return { provider: 'openai', model: 'gpt-5.4-nano', ai, calls: ai.calls }; };
const row = (iv: number) => db()('rec_ai_evaluations').where({ interview_id: iv }).first();
const refused = async (iv: number, why: RegExp) => { const ai = says(good); await assert.rejects(testInterview(db(), iv, ai), why); assert.equal(ai.calls.length, 0); assert.equal(await row(iv), undefined); };

test('missing interview ID, more than one, or not a number', () => {
  assert.throws(() => readArgs([]), /ID is missing/); assert.throws(() => readArgs([FLAG]), /ID is missing/);
  for (const bad of [['1', '2', FLAG], ['1,2', FLAG], ['all', FLAG], ['0', FLAG], ['-1', FLAG], ['1', '--force', FLAG]]) assert.throws(() => readArgs(bad), /exactly one interview ID/);
  assert.equal(readArgs(['94', FLAG]), 94);
});
test('missing confirmation flag', () => { assert.throws(() => readArgs(['94']), /--confirm-internal-test/); });
test('interview not found', () => refused(999_999, /999999 was not found/));
test('incomplete transcript', async () => { for (const t of [null, 'pending', 'processing', 'failed']) await refused(await interview({ transcript: t }), /no completed transcript/); });
test('missing AI consent: declined, or the old notice; INTERVIEW_AI_CONSENT=off does not help', async () => {
  await refused(await interview({ consent: false }), /no AI evaluation consent/); await refused(await interview({ version: 'v1' }), /no AI evaluation consent/);
  process.env.INTERVIEW_AI_CONSENT = 'off'; try { await refused(await interview(), /never skips consent/); } finally { delete process.env.INTERVIEW_AI_CONSENT; }
});
test('missing administrator approval', async () => { await approveConsent(db(), boss, 'v1'); await refused(await interview(), /No admin-approved consent notice/); });
test('production needs both flags; development needs only the confirmation', () => {
  const live = { NODE_ENV: 'production' };
  assert.throws(() => readArgs(['94', FLAG], live), /live app\. Add --allow-live/);
  assert.throws(() => readArgs(['94', '--allow-live'], live), /Add --confirm-internal-test/); assert.throws(() => readArgs(['94', '--allow-live'], {}), /Add --confirm-internal-test/);
  assert.throws(() => readArgs(['94'], live), /Add --confirm-internal-test/); assert.throws(() => readArgs(['1', '2', FLAG, '--allow-live'], live), /exactly one/);
  assert.equal(readArgs(['94', FLAG, '--allow-live'], live), 94); assert.equal(readArgs(['94', FLAG], { NODE_ENV: 'development' }), 94); assert.equal(readArgs(['94', FLAG], {}), 94);
});
test('missing API configuration is refused; the assistant\'s key is not borrowed and the worker stays off', () => {
  const on = { INTERVIEW_AI_API_KEY: 'sk-secret', INTERVIEW_AI_MODEL: 'm' };
  assert.throws(() => readAI(db, {}), /INTERVIEW_AI_API_KEY and INTERVIEW_AI_MODEL/);
  assert.throws(() => readAI(db, { INTERVIEW_AI_MODEL: 'm', OPENAI_API_KEY: 'k', ASSISTANT_AI_API_KEY: 'k' }), /INTERVIEW_AI_API_KEY/);
  assert.throws(() => readAI(db, { ...on, INTERVIEW_AI_MODEL: ' ' }), /INTERVIEW_AI_MODEL/);
  assert.equal(readAI(db, { ...on, NODE_ENV: 'production', ASSISTANT_AI_PROVIDER: 'openai', ASSISTANT_AI_API_KEY: 'other' }).provider, 'openai');
  assert.equal(readAI(db, on).model, 'm'); assert.equal(process.env.INTERVIEW_AI, undefined);
});

test('one interview is evaluated, saved and checked; no other interview is touched, even one already waiting', async () => {
  const other = await interview(); const waiting = await interview(); const mine = await interview();
  const ai = says(good); await enqueueEvaluation(db(), waiting, ai); const before = await row(waiting);
  const r = await testInterview(db(), mine, ai);
  assert.deepEqual(r.errors, []); assert.equal(r.status, 'completed'); assert.equal(r.questions, 2); assert.equal(r.scores!.technical_accuracy, null); assert.equal(r.scores!.role_knowledge, 6);
  assert.equal(ai.calls.length, 1); assert.equal((await row(mine)).status, 'completed');
  assert.deepEqual(await row(waiting), before); assert.equal(await row(other), undefined);
  const text = format(r); assert.match(text, /technical accuracy: unavailable/); assert.match(text, /Validation errors: none/); assert.doesNotMatch(text, /Secret|x\.test|sk-/i);
});
test('duplicate evaluation: the second run sends nothing and keeps the one record', async () => {
  const iv = await interview(); const ai = says(good); await testInterview(db(), iv, ai); const r = await testInterview(db(), iv, ai);
  assert.equal(ai.calls.length, 1); assert.match(r.note!, /nothing was sent/); assert.equal(r.status, 'completed'); assert.deepEqual(r.errors, []);
  assert.equal((await db()('rec_ai_evaluations').where({ interview_id: iv })).length, 1);
});
test('API failure or a malformed reply: failed, no result, nothing left waiting; a later run can succeed', async () => {
  const iv = await interview();
  for (const [reply, code] of [[() => { throw new AIError('timeout', 'Too slow', true); }, /^timeout/], [() => 'not json', /^invalid_response/]] as const) {
    const r = await testInterview(db(), iv, says(reply)); assert.equal(r.status, 'failed'); assert.equal(r.scores, null); assert.match(r.errors[0], code);
    const saved = await row(iv); assert.equal(saved.status, 'failed'); assert.equal(saved.result, null); assert.equal(saved.completed_at, null);
  }
  assert.equal((await testInterview(db(), iv, says(good))).status, 'completed');
});
test('the check finds a wrong quote, time, score or missing question, without repeating what was said', async () => {
  const iv = await interview(); await testInterview(db(), iv, says(good)); const saved = await row(iv);
  const bad = (change: (r: any) => void) => { const r = JSON.parse(saved.result); change(r); return verifySaved({ ...saved, result: JSON.stringify(r) }, LINES, [0, 1]).join('; '); };
  assert.equal(bad(() => undefined), '');
  assert.match(bad((r) => { r.questions[0].supporting_evidence[0].text = 'Secret other'; }), /^questions\.0\.supporting_evidence\.0: does not match the transcript$/);
  assert.match(bad((r) => { r.scores.role_knowledge.evidence[0].start = 9; }), /time is not valid.*does not match/);
  assert.match(bad((r) => { r.scores.role_knowledge.score = 11; }), /role_knowledge: not a whole number/); assert.match(bad((r) => { r.questions.pop(); }), /not one analysis/);
  assert.match(verifySaved({ ...saved, result: null }, LINES, [0, 1]).join(), /missing or not valid/);
});
