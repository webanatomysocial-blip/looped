/// <reference types="node" />
// AI interview evaluation with a scripted AI (no network): what is sent, what is accepted back, the job queue, versions,
// deletion and who may read it. SQLite by default; DB_CLIENT=mysql only against the isolated test database.
import fs from 'fs';
import os from 'os';
import path from 'path';
const MYSQL = process.env.DB_CLIENT === 'mysql';
if (!MYSQL) process.env.SQLITE_FILE = ':memory:';
process.env.RECRUITMENT_STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-ai-'));
process.env.RECRUITMENT_EMAILS = 'off';
process.env.JWT_SECRET = 'interview-ai-test';
for (const k of Object.keys(process.env)) if (/^(INTERVIEW_AI|ASSISTANT_AI|OPENAI_)/.test(k)) delete process.env[k];
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import express from 'express';
import jwt from 'jsonwebtoken';
import { initDB, getDB } from '../db';
import { AIError, MockAIProvider, AICompletionRequest } from '../assistant/ai';
import { listenLocal } from '../testServer';
import * as R from './recruitment';
import * as C from './interviewConsent';
import * as E from './interviewEvaluation';
import { evaluateTranscript, jobText, redact, PROMPT_VERSION, EvaluationInput } from './interviewEvaluator';
import { DEFAULT_RUBRIC, DIMENSIONS, bandOf, rubricFor, saveRubric } from './interviewRubrics';

const db = () => getDB();
const U: Record<string, number> = {};
const admin = () => ({ id: U.admin, role: 'admin', name: 'admin' }) as R.Actor;
let role = 0; let job = 0; let n = 0; let server: Server; let base = '';

before(async () => {
  if (MYSQL && (process.env.DB_HOST !== '127.0.0.1' || Number(process.env.DB_PORT) !== 3399 || !/_test$/.test(process.env.DB_NAME || ''))) throw new Error('refused: not the isolated MySQL test database');
  await initDB();
  for (const [name, r] of [['admin', 'admin'], ['mgr', 'manager'], ['emp', 'employee'], ['emp2', 'employee'], ['client', 'client']]) {
    const [id] = await db()('users').insert({ name, email: `${name}@ai.test`, password_hash: 'x', role: r }); U[name] = Number(id);
  }
  [role] = await db()('rec_roles').insert({ name: 'Performance marketer' });
  [job] = await db()('rec_jobs').insert({ public_id: 'job-ai', title: 'Performance marketer', status: 'published', role_id: role, description: 'Run paid campaigns', skills: 'Google Ads', experience: '2-4 years' });
  const app = express(); app.use(express.json());
  app.use('/api/recruitment', (await import('../routes/recruitment')).default);
  app.use('/api/public/careers', (await import('../routes/publicRecruitment')).default);
  app.use('/api/my-interviews', (await import('../routes/myInterviews')).default);
  server = await listenLocal(app); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.close(); await db().destroy(); fs.rmSync(process.env.RECRUITMENT_STORAGE_DIR!, { recursive: true, force: true }); });
beforeEach(async () => { await C.approveConsent(db(), admin(), 'v2'); await db()('rec_ai_evaluations').del(); await db()('rec_transcripts').del(); });

const LINES = [
  { part: 0, question: 0, start: 0, end: 6.5, text: 'I have run Google Ads campaigns for three clients over two years.' },
  { part: 0, question: 0, start: 6.5, end: 12, text: 'I cut the cost per lead by thirty percent by adding negative keywords.' },
  { part: 0, question: 1, start: 40, end: 47.25, text: 'Quality score is only decided by how much you bid on the keyword.' },
];
async function interview(over: { consent?: string; agreed?: boolean | null; status?: string; lines?: any[]; transcript?: string } = {}) {
  n++;
  const [a] = await db()('rec_applications').insert({ ref: `LP-AI${n}`, access_hash: `ai${n}`.padStart(64, '0'), job_id: job, name: 'Priya Secretname', email: 'priya-secret@x.test', phone: '+919876543210', current_ctc: '777777 LPA', resume_file: 'r.pdf', resume_name: 'r.pdf', status: 'under_review' });
  const now = new Date();
  const [iv] = await db()('rec_interviews').insert({ application_id: a, status: over.status ?? 'submitted', consent_at: now, consent_version: over.consent ?? 'v2', ai_evaluation_consent: over.agreed === undefined ? true : over.agreed, seconds_per_question: 120, started_at: now });
  await db()('rec_interview_questions').insert([{ interview_id: iv, position: 0, category: 'Previous Experience', text: 'Tell us about your work.' }, { interview_id: iv, position: 1, category: 'Technical', text: 'What decides Quality Score?' }]);
  const lines = over.lines ?? LINES;
  await db()('rec_transcripts').insert({ interview_id: iv, status: over.transcript ?? 'completed', text: lines.map((l) => l.text).join(' '), segments: JSON.stringify(lines), model: 'ggml-base.en.bin', updated_at: now });
  return { a: Number(a), iv: Number(iv) };
}
const good = (): any => ({
  questions: [
    { position: 0, evidence: 'sufficient', summary: 'Describes two years of campaign work.', technical_accuracy: null, technical_accuracy_band: null, quality_explanation: 'Specific and measured.', lines: ['L1', 'L2'], correct_concepts: [{ concept: 'Negative keywords', explanation: 'They cut wasted spend.', lines: ['L2'] }], incorrect_concepts: [], missing_concepts: [] },
    { position: 1, evidence: 'partial', summary: 'Names bidding only.', technical_accuracy: 2, technical_accuracy_band: 'Poor', quality_explanation: 'The main claim is wrong.', lines: ['L3'], correct_concepts: [], incorrect_concepts: [{ concept: 'Quality Score', explanation: 'It is not decided by the bid.', correction: 'It reflects ad relevance, expected click rate and landing page.', lines: ['L3'] }], missing_concepts: [{ concept: 'Landing page experience', explanation: 'One of the three parts.' }] },
  ],
  scores: Object.fromEntries(DIMENSIONS.map((d, i) => [d, { score: 5 + (i % 3), band: bandOf(5 + (i % 3)), explanation: 'Shown in the answers.', lines: ['L1'] }])),
  strengths: [{ point: 'Gives a measured result.', lines: ['L2'] }],
  knowledge_gaps: [{ point: 'What makes up Quality Score.', lines: ['L3'] }],
  evidence_quality: { level: 'moderate', explanation: 'Two answers, one short.' },
  assessment_confidence: { level: 'medium', explanation: 'Little speech on the second question.' },
  improvement_areas: [{ point: 'Learn what makes up Quality Score.', lines: ['L3'] }],
  follow_up_questions: [{ position: 1, question: 'How would you raise a low Quality Score?', reason: 'The answer was incorrect.' }],
});
const says = (...replies: (any | Error)[]) => {
  const ai = new MockAIProvider(() => { const r = replies.length > 1 ? replies.shift() : replies[0]; if (r instanceof Error) throw r; return typeof r === 'string' ? r : JSON.stringify(r); });
  return { provider: 'openai', model: 'test-model', ai, calls: ai.calls as AICompletionRequest[] };
};
const input = (): EvaluationInput => ({ job: jobText({ title: 'Performance marketer', description: 'Run paid campaigns', skills: 'Google Ads', experience: '2-4 years' }), rubric: DEFAULT_RUBRIC, lines: LINES,
  questions: [{ position: 0, text: 'Tell us about your work.' }, { position: 1, text: 'What decides Quality Score?' }] });
const row = (iv: number) => db()('rec_ai_evaluations').where({ interview_id: iv }).orderBy('id', 'desc').first();
const refused = async (change: (a: any) => void, why: RegExp) => { const a = good(); change(a); await assert.rejects(evaluateTranscript(says(a).ai, input()), (e: any) => e instanceof AIError && e.code === 'invalid_response' && why.test(e.message)); };

// ── The answer ──
test('a good answer: five scores with reasons; quotes and times come from the transcript, not the model', async () => {
  const r = (await evaluateTranscript(says(good()).ai, input())).result as any;
  assert.deepEqual(Object.keys(r.scores).sort(), [...DIMENSIONS].sort());
  assert.equal(r.sufficient_evidence, true);
  assert.deepEqual(r.questions[1].incorrect_concepts[0].evidence, [{ question: 1, start: 40, end: 47.25, text: LINES[2].text }]);
  assert.equal(r.questions[1].missing_concepts[0].concept, 'Landing page experience');
  assert.equal(r.follow_up_questions.length, 1); assert.equal(r.strengths[0].evidence[0].start, 6.5);
});

test('strict checks: wrong shape, made-up lines, unsupported scores and out-of-range scores are refused', async () => {
  await refused((a) => { a.recommendation = 'hire'; }, /recommendation/);
  await refused((a) => { a.scores.technical_accuracy.score = 11; }, /technical_accuracy/);
  await refused((a) => { a.scores.technical_accuracy.score = 7.5; }, /technical_accuracy/);
  await refused((a) => { delete a.scores.role_knowledge; }, /role_knowledge/);
  await refused((a) => { a.scores.confidence = a.scores.role_knowledge; }, /confidence/);
  await refused((a) => { a.scores.role_knowledge.lines = []; }, /needs at least one line/);
  await refused((a) => { a.strengths[0].lines = ['L99']; }, /L99 is not a transcript line/);
  await refused((a) => { a.questions[0].correct_concepts[0].lines = ['L3']; }, /L3 is not a line of this question/);
  await refused((a) => { a.questions.pop(); }, /exactly these positions/);
  await refused((a) => { a.questions[1] = a.questions[0]; }, /exactly these positions/);
  await refused((a) => { a.questions[1].evidence = 'insufficient'; }, /cannot have correct or incorrect/);
  await assert.rejects(evaluateTranscript(says('Sure! Here it is').ai, input()), /not valid JSON/);
});

test('each question gets accuracy, quality, evidence with times and its own follow-ups; overall gaps, evidence quality and assessment confidence', async () => {
  const r = (await evaluateTranscript(says(good()).ai, input())).result as any; const [q0, q1] = r.questions;
  assert.equal(q0.technical_accuracy, null); assert.equal(q1.technical_accuracy, 2); assert.equal(q1.quality_explanation, 'The main claim is wrong.');
  assert.deepEqual(q1.supporting_evidence, [{ question: 1, start: 40, end: 47.25, text: LINES[2].text }]); assert.ok(!('lines' in q1));
  assert.equal(q0.follow_up_questions.length, 0); assert.match(q1.follow_up_questions[0].question, /low Quality Score/);
  assert.equal(r.knowledge_gaps[0].evidence[0].start, 40); assert.equal(r.evidence_quality.level, 'moderate'); assert.equal(r.assessment_confidence.level, 'medium');
  await refused((a) => { a.questions[1].lines = []; }, /no line supports it/);
  await refused((a) => { a.questions[1].lines = ['L1']; }, /L1 is not a line of this question/);
  await refused((a) => { a.evidence_quality.level = 'insufficient'; }, /exactly when every answer/);
  await refused((a) => { a.evidence_quality.level = 'weak'; a.assessment_confidence.level = 'high'; }, /cannot be high/);
  await refused((a) => { delete a.assessment_confidence; }, /assessment_confidence/);
});

test('role-specific: the job post is sent and kept with the result; changing it makes a new evaluation', async () => {
  const { iv } = await interview(); const ai = says(good()); await E.enqueueEvaluation(db(), iv, ai); await E.runOnce(db(), ai);
  const sent = JSON.parse(ai.calls[0].user).job;
  assert.equal(sent.title, 'Performance marketer'); assert.equal(sent.skills, 'Google Ads'); assert.equal(sent.experience, '2-4 years');
  assert.equal(JSON.parse((await row(iv)).rubric).job.experience, '2-4 years');
  await db()('rec_jobs').where({ id: job }).update({ experience: '8+ years' });
  try { assert.equal((await E.requestEvaluation(db(), admin(), iv, ai)).status, 'pending'); } finally { await db()('rec_jobs').where({ id: job }).update({ experience: '2-4 years' }); }
});

test('statements about the person or a hiring decision are refused; ordinary terms are not', async () => {
  for (const bad of ['The candidate sounds confident.', 'She was nervous at first.', 'Their accent is strong.', 'He seems honest about it.', 'The candidate should be hired.', 'We recommend rejecting this application.'])
    await refused((a) => { a.scores.communication_clarity.explanation = bad; }, /do not mention/);
  for (const fine of ['Explains a 95% confidence interval correctly.', 'They picked an accent colour for the button.', 'Knows when to reject a null hypothesis.']) {
    const a = good(); a.scores.communication_clarity.explanation = fine;
    await evaluateTranscript(says(a).ai, input());
  }
});

test('a refused answer gets one correction round that names the problem, and both calls are counted', async () => {
  const bad = good(); bad.strengths[0].lines = ['L99'];
  const ai = says(bad, good());
  await evaluateTranscript(ai.ai, input());
  assert.equal(ai.calls.length, 2); assert.match(ai.calls[1].user, /L99 is not a transcript line/);
  const twice = says(bad); await assert.rejects(evaluateTranscript(twice.ai, input())); assert.equal(twice.calls.length, 2);
});

test('insufficient evidence: a silent interview is never sent; one silent question is marked, not scored low', async () => {
  const none = says(good());
  const r = await evaluateTranscript(none.ai, { ...input(), lines: [{ question: 0, start: 0, end: 1, text: 'Um, hello.' }] });
  assert.equal(none.calls.length, 0); assert.equal(r.model, null);
  const res = r.result as any;
  assert.equal(res.sufficient_evidence, false);
  assert.ok(DIMENSIONS.every((d) => res.scores[d].score === null && res.scores[d].explanation)); assert.ok(res.questions.every((q: any) => q.evidence === 'insufficient'));

  const one = good(); one.questions.pop(); one.knowledge_gaps = []; one.improvement_areas = []; one.follow_up_questions = []; one.scores.problem_solving = { score: null, band: null, explanation: 'No problem was discussed.', lines: [] };
  const ai = says(one);
  const p = (await evaluateTranscript(ai.ai, { ...input(), lines: LINES.slice(0, 2) })).result as any;
  assert.deepEqual(JSON.parse(ai.calls[0].user).questions.map((q: any) => q.position), [0], 'the silent question is not sent');
  assert.equal(p.questions[1].evidence, 'insufficient'); assert.equal(p.scores.problem_solving.score, null); assert.equal(p.sufficient_evidence, false);
  await refused((a) => { for (const q of a.questions) { q.evidence = 'insufficient'; q.correct_concepts = []; q.incorrect_concepts = []; q.technical_accuracy = null; } }, /must be null when every answer/);
});

test('lines no question was on screen for are counted, not silently dropped', async () => {
  const r = (await evaluateTranscript(says(good()).ai, { ...input(), lines: [...LINES, { question: null, start: 90, end: 91, text: 'extra' }] })).result;
  assert.equal(r.unmatched_lines, 1);
});

// ── Jobs ──
test('only finished transcripts of submitted interviews are queued, each once; old ones wait for an admin', async () => {
  const ai = says(good());
  const ok = await interview();
  const running = await interview({ transcript: 'processing' }); const failed = await interview({ transcript: 'failed' });
  const paused = await interview({ status: 'paused' });
  const old = await interview(); await db()('rec_transcripts').where({ interview_id: old.iv }).update({ updated_at: new Date(Date.now() - 3 * 86_400_000) });
  await E.queueFinished(db(), ai); await E.queueFinished(db(), ai);
  assert.deepEqual((await db()('rec_ai_evaluations').pluck('interview_id')).map(Number), [ok.iv]);
  for (const x of [running, failed, paused]) await assert.rejects(E.requestEvaluation(db(), admin(), x.iv, ai), /no finished transcript/);
  assert.equal((await E.requestEvaluation(db(), admin(), old.iv, ai)).status, 'pending');
});

test('a run stores the result with every version, changes no application and sends no personal details', async () => {
  const { a, iv } = await interview(); const ai = says(good());
  const before = await db()('rec_applications').where({ id: a }).first(); const tBefore = await db()('rec_transcripts').where({ interview_id: iv }).first();
  await E.queueFinished(db(), ai);
  assert.equal(await E.runOnce(db(), ai), 'completed');
  assert.equal(await E.runOnce(db(), ai), null);
  const e = await row(iv);
  assert.equal(e.prompt_version, PROMPT_VERSION); assert.equal(e.rubric_version, 'built-in:v3'); assert.equal(e.provider, 'openai');
  assert.equal(e.model, 'test-model'); assert.equal(e.model_used, 'mock'); assert.equal(e.transcript_model, 'ggml-base.en.bin'); assert.equal(e.transcript_hash.length, 64);
  assert.ok(JSON.parse(e.rubric).dimensions.problem_solving && e.completed_at);
  assert.deepEqual(await db()('rec_applications').where({ id: a }).first(), before, 'the application is untouched');
  assert.deepEqual(await db()('rec_transcripts').where({ interview_id: iv }).first(), tBefore, 'the transcript is untouched');
  assert.equal(await db()('rec_evaluations').where({ application_id: a }).first(), undefined, 'never mixed with people\'s ratings');
  assert.doesNotMatch(JSON.stringify(ai.calls), /Secretname|priya-secret|9876543210|777777/);
});

test('the same input is never evaluated twice; a new transcript, rubric or model is a new version and the old one stays', async () => {
  const { iv } = await interview(); const ai = says(good());
  await Promise.all([1, 2, 3].map(() => E.enqueueEvaluation(db(), iv, ai)));
  assert.equal((await db()('rec_ai_evaluations').where({ interview_id: iv })).length, 1);
  await E.runOnce(db(), ai);
  assert.equal((await E.requestEvaluation(db(), admin(), iv, ai)).status, 'completed'); assert.equal(await E.runOnce(db(), ai), null);
  await db()('rec_transcripts').where({ interview_id: iv }).update({ segments: JSON.stringify([...LINES, { part: 0, question: 1, start: 48, end: 50, text: 'And the landing page.' }]) });
  assert.equal((await E.evaluationFor(db(), iv, ai)).evaluation.transcript_changed, true, 'reviewers are told it is out of date');
  await E.queueFinished(db(), ai); assert.equal(await E.runOnce(db(), ai), 'completed');
  const v = await E.evaluationFor(db(), iv, ai);
  assert.deepEqual(Object.keys(v.evaluation.guide), ['dimensions', 'expected_concepts', 'levels'], 'what each score was judged on'); assert.match(v.evaluation.guide.levels.practical_application['9-10 Excellent'], /measured result/); assert.equal(v.evaluation.guide.dimensions.problem_solving, DEFAULT_RUBRIC.dimensions.problem_solving);
  assert.equal(v.evaluation.transcript_changed, false); assert.equal(v.history.length, 1); assert.ok(!('result' in v.history[0]));
  await E.enqueueEvaluation(db(), iv, { ...ai, model: 'other-model' });
  assert.equal((await row(iv)).model, 'other-model');
});

test('something changed while waiting: the old job is replaced and only the new one calls the AI', async () => {
  const { iv } = await interview(); const ai = says(good());
  await E.enqueueEvaluation(db(), iv, ai);
  await db()('rec_transcripts').where({ interview_id: iv }).update({ segments: JSON.stringify(LINES.map((l) => ({ ...l, end: l.end + 1 }))) });
  assert.equal(await E.runOnce(db(), ai), 'superseded'); assert.equal(ai.calls.length, 0);
  assert.equal(await E.runOnce(db(), ai), 'completed'); assert.equal(ai.calls.length, 1);
  // Transcription started again and gave the same text: the replaced job comes back
  const { iv: iv2 } = await interview(); await E.enqueueEvaluation(db(), iv2, ai);
  await db()('rec_transcripts').where({ interview_id: iv2 }).update({ status: 'pending' });
  assert.equal(await E.runOnce(db(), ai), 'superseded');
  await db()('rec_transcripts').where({ interview_id: iv2 }).update({ status: 'completed' });
  await E.queueFinished(db(), ai); assert.equal((await row(iv2)).status, 'pending');
});

test('timeouts and rate limits wait and retry, up to 3 times; an admin can start again; bad credentials fail at once', async () => {
  const { iv } = await interview(); const down = says(new AIError('timeout', 'AI provider timed out', true));
  await E.enqueueEvaluation(db(), iv, down);
  let t = Date.now();
  assert.equal(await E.runOnce(db(), down, new Date(t)), 'pending');
  assert.equal(await E.runOnce(db(), down, new Date(t + 60_000)), null, 'waits before the next attempt');
  assert.equal(await E.runOnce(db(), down, new Date(t += 3 * 60_000)), 'pending');
  assert.equal(await E.runOnce(db(), down, new Date(t += 3 * 60_000)), null, 'the second wait is longer');
  assert.equal(await E.runOnce(db(), down, new Date(t += 3 * 60_000)), 'failed');
  assert.equal((await row(iv)).error_code, 'timeout');
  await E.queueFinished(db(), down); assert.equal((await row(iv)).status, 'failed', 'never restarted by itself');
  await E.requestEvaluation(db(), admin(), iv, down);
  assert.equal(await E.runOnce(db(), says(good())), 'completed');

  const { iv: iv2 } = await interview(); const denied = says(new AIError('not_configured', 'AI provider rejected the credentials'));
  await E.enqueueEvaluation(db(), iv2, denied);
  assert.equal(await E.runOnce(db(), denied), 'failed'); assert.equal((await row(iv2)).attempts, 1);
  const { iv: iv3 } = await interview(); const odd = says(new Error('secret detail sk-123'));
  await E.enqueueEvaluation(db(), iv3, odd); await E.runOnce(db(), odd);
  assert.doesNotMatch((await row(iv3)).error, /sk-123/);
});

test('one owner per job; a dead instance\'s job is taken over, and its late answer cannot overwrite anything', async () => {
  const { iv } = await interview(); const ai = says(good());
  await E.enqueueEvaluation(db(), iv, ai);
  const [x, y] = await Promise.all([E.claim(db()), E.claim(db())]);
  assert.equal([x, y].filter(Boolean).length, 1);
  assert.equal(await E.claim(db()), null, 'a live lease is respected');
  // While this run waits for the AI its lease lapses and another run claims the job
  const slow = says(good()); const answer = slow.ai.complete.bind(slow.ai);
  slow.ai.complete = async (q) => { await E.claim(db(), new Date(Date.now() + 40 * 60_000)); return answer(q); };
  assert.equal(await E.runOnce(db(), slow, new Date(Date.now() + 20 * 60_000)), 'lost');
  assert.equal((await row(iv)).result, null);
  await db()('rec_ai_evaluations').where({ interview_id: iv }).update({ lease_until: new Date(Date.now() - 5000) });
  assert.equal(await E.runOnce(db(), ai), null);
  assert.equal((await row(iv)).status, 'failed'); assert.equal((await row(iv)).error_code, 'interrupted');
});

test('deleting the recording or the candidate\'s data, or retention, deletes evaluations; one deleted mid-run keeps nothing', async () => {
  const ai = says(good());
  const make = async () => { const x = await interview(); await E.enqueueEvaluation(db(), x.iv, ai); await E.runOnce(db(), ai); assert.equal((await row(x.iv)).status, 'completed'); return x; };
  const p = await make(); await R.deleteRecording(db(), admin(), p.iv); assert.equal(await row(p.iv), undefined);
  const q = await make(); await R.deleteCandidate(db(), q.a, admin()); assert.equal(await row(q.iv), undefined);
  const r = await make(); await db()('rec_interviews').where({ id: r.iv }).update({ started_at: new Date(Date.now() - 400 * 86_400_000) });
  await R.purgeOldRecordings(db()); assert.equal(await row(r.iv), undefined);
  const s = await interview(); await E.enqueueEvaluation(db(), s.iv, ai);
  const mid = says(good()); const answer = mid.ai.complete.bind(mid.ai);
  mid.ai.complete = async (x) => { await R.deleteRecording(db(), admin(), s.iv); return answer(x); };
  assert.equal(await E.runOnce(db(), mid), 'lost'); assert.equal(await row(s.iv), undefined);
});

// ── Consent and what is sent ──
test('consent: an interview under the old notice, or whose candidate declined, is never sent, by the worker, an admin or another provider', async () => {
  const ai = says(good()); const old = await interview({ consent: 'v1', agreed: null }); const declined = await interview({ agreed: false });
  await E.queueFinished(db(), ai); assert.equal(await row(old.iv), undefined); assert.equal(await row(declined.iv), undefined);
  await assert.rejects(E.requestEvaluation(db(), admin(), declined.iv, ai), /did not agree/);
  await assert.rejects(E.requestEvaluation(db(), admin(), old.iv, ai), /did not agree to AI-assisted evaluation/);
  const agreed = await interview();
  await assert.rejects(E.requestEvaluation(db(), admin(), agreed.iv, { ...ai, provider: 'gemini' }), /No admin-approved consent notice covers/, 'the notice names OpenAI only');
  assert.equal(await E.runOnce(db(), ai), null); assert.equal(ai.calls.length, 0);
});

test('consent notice: the old one stays until an admin approves the new one, which names OpenAI and says people decide', async () => {
  const [id] = await db()('rec_applications').insert({ ref: 'LP-CONSENT', access_hash: 'c'.repeat(64), job_id: job, name: 'C', email: 'c@x.test', phone: '1', resume_file: 'r', resume_name: 'r', status: 'prelim_pending', interview_expires_at: new Date(Date.now() + 86_400_000) });
  const a = await db()('rec_applications').where({ id }).first();
  await db()('rec_settings').whereIn('name', ['consent_version', 'consent_approval']).del();   // as on a new install
  assert.equal((await C.consentStatus(db())).current, 'v1'); assert.doesNotMatch((await R.interviewState(db(), a)).consent_text, /AI/);
  await assert.rejects(C.approveConsent(db(), { id: U.mgr, role: 'manager', name: 'm' } as R.Actor, 'v2'), /Only an admin/);
  await assert.rejects(C.approveConsent(db(), admin(), 'toString'), /Unknown/);
  const s = await C.approveConsent(db(), admin(), 'v2');
  assert.equal(s.approval.by_id, U.admin); assert.ok(s.approval.at);
  const st = await R.interviewState(db(), a);
  assert.match(st.consent_text, /OpenAI/); assert.match(st.consent_text, /Human reviewers assess your interview and make all recruitment decisions/); assert.match(st.consent_choices!.evaluation, /^Optional/);
  await assert.rejects(R.startInterview(db(), a, { accepted: true, version: 'v1' }), /accept the recording consent/);
  await C.approveConsent(db(), admin(), 'v1'); assert.equal((await C.consentStatus(db())).current, 'v1', 'can be taken back');
});

const call = async (who: string | null, method: string, url: string, body?: object) => {
  const u = who && await db()('users').where({ id: U[who] }).first();
  const token = u && jwt.sign({ id: u.id, role: u.role, email: u.email, name: u.name, tv: Number(u.token_version ?? 0) }, process.env.JWT_SECRET!, { algorithm: 'HS256' });
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  return { status: r.status, text: await r.text() };
};

// Each case below is a real candidate start through the public address, then a finished transcript and the worker
async function candidate(body: object) {
  const token = `scenario-interview-token-${++n}`;
  const [id] = await db()('rec_applications').insert({ ref: `LP-S${n}`, access_hash: R.sha(`x${token}`), interview_hash: R.sha(token), job_id: job, name: 'S', email: `s${n}@x.test`, phone: '1', resume_file: 'r', resume_name: 'r', status: 'prelim_pending', interview_expires_at: new Date(Date.now() + 86_400_000) });
  if (!(await db()('rec_questions').first())) await db()('rec_questions').insert([1, 2, 3].map((q) => ({ category: 'Technical', text: `Bank question ${q}?`, active: true })));
  const r = await fetch(`${base}/api/public/careers/interview/${token}/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, id: Number(id), iv: await db()('rec_interviews').where({ application_id: id }).first() };
}
async function finish(iv: number, ai: any) {
  await db()('rec_interviews').where({ id: iv }).update({ status: 'submitted' });
  await db()('rec_transcripts').insert({ interview_id: iv, status: 'completed', text: 'x', segments: JSON.stringify(LINES), model: 'm', updated_at: new Date() });
  await E.queueFinished(db(), ai); await E.runOnce(db(), ai);
}

test('both consents accepted: version, choices and time are kept, and the answers are evaluated without a decision', async () => {
  const c = await candidate({ consent: true, consent_version: 'v2', ai_resume: true, ai_evaluation: true });
  assert.equal(c.status, 200); assert.equal(c.iv.consent_version, 'v2'); assert.ok(c.iv.consent_at); assert.ok(c.iv.ai_evaluation_consent); assert.ok(c.iv.ai_resume_consent);
  const before = (await db()('rec_applications').where({ id: c.id }).first()).status;
  const ai = says(good()); await finish(c.iv.id, ai); assert.equal(ai.calls.length, 1);
  assert.equal((await db()('rec_applications').where({ id: c.id }).first()).status, before, 'never approved or rejected by AI');
});

test('recording accepted, AI declined: the interview goes ahead, people can evaluate it, nothing is sent', async () => {
  const c = await candidate({ consent: true, consent_version: 'v2', ai_resume: false, ai_evaluation: false });
  assert.equal(c.status, 200); assert.equal(c.iv.status, 'in_progress'); assert.equal(Number(c.iv.ai_evaluation_consent), 0); assert.equal(Number(c.iv.ai_resume_consent), 0);
  const ai = says(good()); await finish(c.iv.id, ai); assert.equal(ai.calls.length, 0);
  assert.equal((await call('admin', 'POST', `/api/recruitment/applications/${c.id}/evaluations`, { overall: 4, comments: 'Clear answers' })).status, 201);
});

test('missing recording consent: refused, even with both AI boxes ticked', async () => {
  for (const consent of [undefined, false, 'true']) {
    const c = await candidate({ consent, consent_version: 'v2', ai_resume: true, ai_evaluation: true });
    assert.equal(c.status, 400); assert.equal(c.iv, undefined);
  }
});

test('missing AI consent (not answered, or not a plain yes) counts as no', async () => {
  for (const extra of [{}, { ai_resume: 'true', ai_evaluation: 1 }]) {
    const c = await candidate({ consent: true, consent_version: 'v2', ...extra }); assert.equal(c.status, 200); assert.equal(Number(c.iv.ai_evaluation_consent), 0);
    const ai = says(good()); await finish(c.iv.id, ai); assert.equal(ai.calls.length, 0);
    await assert.rejects(E.requestEvaluation(db(), admin(), c.iv.id, ai), /did not agree/);
  }
});

test('old notice: AI choices sent with v1 are ignored; and a yes under v2 is not used once the notice is no longer approved', async () => {
  const yes = await candidate({ consent: true, consent_version: 'v2', ai_evaluation: true });
  await C.approveConsent(db(), admin(), 'v1');
  const old = await candidate({ consent: true, consent_version: 'v1', ai_resume: true, ai_evaluation: true });
  assert.equal(old.status, 200); assert.equal(old.iv.ai_evaluation_consent, null); assert.equal(old.iv.ai_resume_consent, null);
  const ai = says(good()); await finish(yes.iv.id, ai); await finish(old.iv.id, ai); assert.equal(ai.calls.length, 0);
  await assert.rejects(E.requestEvaluation(db(), admin(), yes.iv.id, ai), /No admin-approved consent notice covers/);
  await C.approveConsent(db(), admin(), 'v2'); await assert.rejects(E.requestEvaluation(db(), admin(), old.iv.id, ai), /did not agree/, 'v1 stays blocked after v2 is approved');
});

test('AI globally disabled: both consents given, still nothing is queued or sent', async () => {
  assert.equal(process.env.INTERVIEW_AI, undefined, 'off by default');
  const { iv } = await interview();
  E.startEvaluationWorker(db(), 5); await new Promise((r) => setTimeout(r, 40)); assert.equal(await row(iv), undefined);
  await assert.rejects(E.requestEvaluation(db(), admin(), iv), /switched off/);
});

test('internal testing with INTERVIEW_AI_CONSENT=off: no AI consent or approval needed, but an explicit no is kept and INTERVIEW_AI still decides', async () => {
  await C.approveConsent(db(), admin(), 'v1'); const old = await interview({ consent: 'v1', agreed: null }); const declined = await interview({ agreed: false }); const ai = says(good());
  process.env.INTERVIEW_AI_CONSENT = 'off';
  try {
    await E.queueFinished(db(), ai); assert.equal(await E.runOnce(db(), ai), 'completed'); assert.equal((await row(old.iv)).status, 'completed');
    assert.equal(await row(declined.iv), undefined); await assert.rejects(E.requestEvaluation(db(), admin(), declined.iv, ai), /did not agree/);
    await assert.rejects(E.requestEvaluation(db(), admin(), old.iv), /switched off/);
  } finally { delete process.env.INTERVIEW_AI_CONSENT; }
});

test('resume questions: the resume is read only after a yes on a notice that asks; otherwise the question bank', async (t) => {
  process.env.RESUME_AI_QUESTIONS = 'on'; t.after(() => { delete process.env.RESUME_AI_QUESTIONS; });
  let asked = 0; const ask = async () => { asked++; return ['Resume question one?', 'Resume question two?']; };
  const start = async (consent: any) => {
    const [id] = await db()('rec_applications').insert({ ref: `LP-Q${++n}`, access_hash: R.sha(`q${n}`), job_id: job, name: 'Q', email: `q${n}@x.test`, phone: '1', resume_file: 'r', resume_name: 'r', status: 'prelim_pending', interview_expires_at: new Date(Date.now() + 86_400_000) });
    const iv = await R.startInterview(db(), await db()('rec_applications').where({ id }).first(), { accepted: true, ...consent }, Math.random, ask);
    return (await db()('rec_interview_questions').where({ interview_id: iv.id })).filter((q: any) => q.question_id == null).length;
  };
  assert.equal(await start({ version: 'v2' }), 0); assert.equal(await start({ version: 'v2', ai_resume: false, ai_evaluation: true }), 0, 'the evaluation yes does not cover the resume');
  await C.approveConsent(db(), admin(), 'v1'); assert.equal(await start({ version: 'v1', ai_resume: true }), 0); assert.equal(asked, 0);
  process.env.INTERVIEW_AI_CONSENT = 'off';
  try { assert.equal(await start({ version: 'v1', ai_resume: true }), 0, 'the testing switch does not cover resumes'); } finally { delete process.env.INTERVIEW_AI_CONSENT; }
  await C.approveConsent(db(), admin(), 'v2'); assert.equal(await start({ version: 'v2', ai_resume: true }), 2); assert.equal(asked, 1);
});

test('only the job post, rubric, expected concepts, questions and answers are sent; spoken names and contact details are taken out', async () => {
  const ai = says(good());
  const lines = LINES.map((l, i) => i ? l : { ...l, text: "I'm Priya Secretname, priya@mail.com, 98765 43210. " + l.text });
  await evaluateTranscript(ai.ai, { ...input(), lines, names: 'Priya Secretname' });
  const sent = JSON.parse(ai.calls[0].user);
  assert.deepEqual(Object.keys(sent), ['job', 'rubric', 'expected_concepts', 'questions', 'unanswered_questions']);
  assert.deepEqual(Object.keys(sent.questions[0]), ['position', 'question', 'answer']); assert.deepEqual(Object.keys(sent.questions[0].answer[0]), ['id', 'text']);
  assert.match(sent.questions[0].answer[0].text, /^I'm \[name\] \[name\], \[email\],? ?\[number\]/);
  assert.equal(redact('In 2024 we spent 1,50,000 on 3 campaigns', 'Al Sen'), 'In 2024 we spent 1,50,000 on 3 campaigns');
  assert.equal(redact('Acme 2019 - 2021, https://linkedin.com/in/x see', ''), 'Acme 2019 - 2021, [link] see');
  assert.equal(redact('The sensor for Sen', 'Sen'), 'The sensor for [name]');
});

// ── Rubrics and settings ──
test('rubrics: own role, else default, else built-in; saving adds a version and leads to a new evaluation', async () => {
  const mine = { ...DEFAULT_RUBRIC, expected_concepts: ['Quality Score'] };
  const { iv } = await interview(); const ai = says(good());
  await E.enqueueEvaluation(db(), iv, ai); await E.runOnce(db(), ai);
  assert.equal((await saveRubric(db(), U.admin, null, DEFAULT_RUBRIC)).version, 'default:v1');
  assert.equal((await saveRubric(db(), U.admin, role, mine)).version, `role-${role}:v1`);
  assert.equal((await saveRubric(db(), U.admin, role, mine)).version, `role-${role}:v2`);
  assert.equal((await rubricFor(db(), 99999)).version, 'default:v1');
  await E.enqueueEvaluation(db(), iv, ai); await E.runOnce(db(), ai);
  assert.equal((await row(iv)).rubric_version, `role-${role}:v2`);
  assert.deepEqual(JSON.parse(ai.calls[1].user).expected_concepts, ['Quality Score']);
  await assert.rejects(saveRubric(db(), U.admin, role, { dimensions: {} }), /not valid/);
  await assert.rejects(saveRubric(db(), U.admin, 99999, mine), /Role not found/);
});

test('settings: off unless switched on; needs its own model and its own key, never another one', async () => {
  const c = (env: object) => E.configuredAI(db, env as any) as any; const on = { INTERVIEW_AI: 'on', INTERVIEW_AI_MODEL: 'm' };
  const others = { ASSISTANT_AI_PROVIDER: 'openai', ASSISTANT_AI_API_KEY: 'sk-assistant', OPENAI_API_KEY: 'sk-openai' };
  assert.match(c({ INTERVIEW_AI_API_KEY: 'k', INTERVIEW_AI_MODEL: 'm' }).off, /switched off/);
  assert.match(c({ INTERVIEW_AI: 'on', INTERVIEW_AI_API_KEY: 'k' }).off, /MODEL is not set/);
  for (const env of [{}, others, { ...others, INTERVIEW_AI_API_KEY: ' ' }, { ...others, INTERVIEW_AI_PROVIDER: 'gemini' }]) assert.match(c({ ...on, ...env }).off, /INTERVIEW_AI_API_KEY is not set/);
  assert.equal(c({ ...on, INTERVIEW_AI_API_KEY: 'k', INTERVIEW_AI_PROVIDER: 'anthropic' }).ai.name, 'anthropic');
  assert.match(c({ ...on, INTERVIEW_AI_API_KEY: 'k', INTERVIEW_AI_PROVIDER: 'mock' }).off, /must be/);
  // With every key present, the dedicated one is what reaches the provider
  const real = globalThis.fetch; let used = '';
  globalThis.fetch = (async (_u: any, o: any) => { used = JSON.stringify(o.headers); return new Response('{}', { status: 401 }); }) as any;
  try { const ai = c({ ...on, ...others, INTERVIEW_AI_API_KEY: 'sk-dedicated' }); assert.equal(ai.provider, 'openai'); await assert.rejects(ai.ai.complete({ system: 's', user: 'u', feature: 'interview_evaluation' })); } finally { globalThis.fetch = real; }
  assert.match(used, /sk-dedicated/); assert.doesNotMatch(used, /sk-assistant|sk-openai/);
});

// ── Access ──
test('access: admins and managers read, only admins start one or edit rubrics; nobody else, and nothing on candidate pages', async () => {
  const { a, iv } = await interview(); const ai = says(good()); await E.enqueueEvaluation(db(), iv, ai); await E.runOnce(db(), ai);
  await db()('rec_video_evaluators').insert({ application_id: a, user_id: U.emp });
  const url = `/api/recruitment/interviews/${iv}/ai-evaluation`;
  assert.equal((await call(null, 'GET', url)).status, 401);
  for (const who of ['emp', 'client']) for (const m of ['GET', 'POST']) assert.equal((await call(who, m, url)).status, 403, `${who} ${m}`);
  for (const who of ['admin', 'mgr']) {
    const r = await call(who, 'GET', url); assert.equal(r.status, 200);
    const j = JSON.parse(r.text); assert.equal(j.status, 'completed'); assert.equal(j.enabled, false); assert.equal(j.evaluation.result.questions.length, 2);
  }
  assert.equal((await call('mgr', 'POST', url)).status, 403);
  assert.equal((await call('admin', 'POST', url)).status, 503, 'switched off here');
  assert.equal((await call('admin', 'GET', '/api/recruitment/interviews/999999/ai-evaluation')).status, 404);
  assert.equal((await call('admin', 'POST', '/api/recruitment/ai-test')).status, 404, 'test uploads are off by default');
  assert.equal((await call('mgr', 'PUT', '/api/recruitment/consent', { version: 'v2' })).status, 403); assert.equal((await call('admin', 'GET', '/api/recruitment/consent')).status, 200);
  assert.equal((await call('mgr', 'GET', '/api/recruitment/ai-rubrics')).status, 200);
  assert.equal((await call('mgr', 'PUT', '/api/recruitment/ai-rubrics/default', DEFAULT_RUBRIC)).status, 403);
  assert.equal((await call('admin', 'PUT', '/api/recruitment/ai-rubrics/default', DEFAULT_RUBRIC)).status, 200);
  assert.equal((await call('admin', 'PUT', '/api/recruitment/ai-rubrics/default', { x: 1 })).status, 400);
  // The candidate's own page shows no trace of it
  const token = 'candidate-tracking-token-0001'; await db()('rec_applications').where({ id: a }).update({ access_hash: R.sha(token) });
  assert.doesNotMatch(JSON.stringify(await R.candidateView(db(), await R.byAccessToken(db(), token))), /ai_|evaluat|score/i);
});

// ── Older saved evaluations ──
test('legacy v2 evaluation (no bands, no levels): loads through the API unchanged, is never overwritten, and sits beside a new v3 one', async () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/legacy-v2-evaluation.json'), 'utf8'));
  const legacyJson = JSON.stringify(fx.result);
  assert.doesNotMatch(legacyJson + JSON.stringify(fx.rubric), /band|levels/, 'the fixture really is the old format');
  const { iv } = await interview();
  const t = await db()('rec_transcripts').where({ interview_id: iv }).first('model', 'segments');
  const hash = require('crypto').createHash('sha256').update(JSON.stringify([t.model, JSON.parse(t.segments)])).digest('hex');
  const when = new Date('2026-11-02T09:30:00Z');
  const [id] = await db()('rec_ai_evaluations').insert({ ...fx.row, interview_id: iv, input_key: 'legacy'.padEnd(64, '0'), transcript_hash: hash, transcript_model: t.model, rubric: JSON.stringify(fx.rubric), result: legacyJson, created_at: when, updated_at: when, completed_at: when });
  const url = `/api/recruitment/interviews/${iv}/ai-evaluation`;
  for (const who of ['admin', 'mgr']) {
    const r = await call(who, 'GET', url); assert.equal(r.status, 200, who);
    const j = JSON.parse(r.text);
    assert.equal(j.status, 'completed'); assert.equal(j.evaluation.id, Number(id));
    assert.deepEqual(j.evaluation.result, fx.result, 'returned exactly as saved: no band added, nothing dropped');
    assert.deepEqual(j.evaluation.guide, { dimensions: fx.rubric.dimensions, expected_concepts: fx.rubric.expected_concepts, levels: null });
    assert.equal(j.evaluation.prompt_version, 'v2-2b895ca8'); assert.equal(j.evaluation.rubric_version, 'built-in:v2'); assert.equal(j.evaluation.transcript_changed, false);
  }
  // The worker sees this transcript as already evaluated: nothing is queued, the AI is not called, the row is untouched
  const ai = says(good()); await E.queueFinished(db(), ai);
  assert.equal(await E.runOnce(db(), ai), null); assert.equal(ai.calls.length, 0);
  const kept = () => db()('rec_ai_evaluations').where({ id }).first('status', 'result', 'rubric', 'prompt_version');
  assert.deepEqual(await kept(), { status: 'completed', result: legacyJson, rubric: JSON.stringify(fx.rubric), prompt_version: 'v2-2b895ca8' });
  // An admin's re-run adds a v3 row; the old one stays as it was and is listed in history
  await E.enqueueEvaluation(db(), iv, ai, U.admin); assert.equal(await E.runOnce(db(), ai), 'completed');
  assert.deepEqual(await kept(), { status: 'completed', result: legacyJson, rubric: JSON.stringify(fx.rubric), prompt_version: 'v2-2b895ca8' });
  const now = await E.evaluationFor(db(), iv, ai);
  assert.equal(now.evaluation.prompt_version, PROMPT_VERSION); assert.ok(now.evaluation.guide.levels); assert.ok(now.evaluation.result.scores.technical_accuracy.band);
  assert.deepEqual(now.history.map((h: any) => [h.id, h.prompt_version, h.status]), [[Number(id), 'v2-2b895ca8', 'completed']]);
});
test('a failed re-run does not hide the last completed evaluation', async () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/legacy-v2-evaluation.json'), 'utf8'));
  const { iv } = await interview();
  const old = new Date(Date.now() - 3600_000);
  await db()('rec_ai_evaluations').insert({ ...fx.row, interview_id: iv, input_key: 'old'.padEnd(64, '0'), transcript_hash: 'x', rubric: JSON.stringify(fx.rubric), result: JSON.stringify(fx.result), created_at: old, updated_at: old });
  const ai = says(new AIError('not_configured', 'AI provider rejected the credentials'));
  await E.enqueueEvaluation(db(), iv, ai, U.admin); assert.equal(await E.runOnce(db(), ai), 'failed');
  const r = JSON.parse((await call('admin', 'GET', `/api/recruitment/interviews/${iv}/ai-evaluation`)).text);
  assert.equal(r.status, 'failed'); assert.deepEqual(r.last_completed.result, fx.result);
  const ok = says(good()); await E.enqueueEvaluation(db(), iv, ok, U.admin); assert.equal(await E.runOnce(db(), ok), 'completed');
  assert.equal((await E.evaluationFor(db(), iv, ok)).last_completed, null, 'not needed once the newest is completed');
});
test('assigned evaluators read the AI evaluation (read-only, no admin-only reasons); anyone else is refused', async () => {
  const { a, iv } = await interview(); const ai = says(good()); await E.enqueueEvaluation(db(), iv, ai); await E.runOnce(db(), ai);
  const url = `/api/my-interviews/video/${a}/ai-evaluation`;
  assert.equal((await call('emp', 'GET', url)).status, 404, 'not assigned yet');
  await db()('rec_video_evaluators').insert({ application_id: a, user_id: U.emp });
  const r = await call('emp', 'GET', url); assert.equal(r.status, 200);
  const j = JSON.parse(r.text); assert.equal(j.status, 'completed'); assert.equal(j.evaluation.result.questions.length, 2); assert.equal(j.disabled_reason, null);
  assert.equal((await call('emp2', 'GET', url)).status, 404, 'another employee');
  assert.equal((await call('client', 'GET', url)).status, 403); assert.equal((await call(null, 'GET', url)).status, 401);
  assert.equal((await call('emp', 'POST', `/api/recruitment/interviews/${iv}/ai-evaluation`)).status, 403, 'still cannot start one');
});
