/// <reference types="node" />
// Scoring consistency (rubric v3): the manual's levels per metric reach the AI, bands must match scores, evidence rules
// hold, and the old v2 instructions stay available, unchanged, for the benchmark. Scripted models only (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIError, MockAIProvider } from '../assistant/ai';
import { BANDS, DEFAULT_RUBRIC, DIMENSIONS, LEVELS, bandOf, levelTable } from './interviewRubrics';   // built-in:v3 itself: interviewEvaluation.spec
import { evaluateTranscript, jobText, PROMPT_VERSION, promptVersion } from './interviewEvaluator';
import { runBenchmark, summarise } from './interviewBenchmark';

const input = (rubric = DEFAULT_RUBRIC) => ({
  job: jobText({ title: 'SEO Intern', skills: 'keyword research, on-page SEO' }), rubric,
  questions: [{ position: 0, text: 'How do you choose target keywords?' }],
  lines: [{ question: 0, start: 0, end: 9, text: 'I list topics, check search volume and intent in a keyword tool, then pick terms we can rank for.' }],
});
// A model reply where every metric gets `score` (band filled in correctly unless told otherwise)
const reply = (score: number | null, over: { band?: any; lines?: string[]; q?: any; qband?: any; noQband?: boolean } = {}) => JSON.stringify({
  questions: [{ position: 0, evidence: score === null ? 'insufficient' : 'sufficient', summary: 'Explains a keyword process.', technical_accuracy: 'q' in over ? over.q : score, ...(over.noQband ? {} : { technical_accuracy_band: 'qband' in over ? over.qband : (('q' in over ? over.q : score) === null ? null : bandOf('q' in over ? over.q : score)) }), quality_explanation: 'See the levels.', lines: score === null ? [] : ['L1'], correct_concepts: [], incorrect_concepts: [], missing_concepts: [] }],
  scores: Object.fromEntries(DIMENSIONS.map((d) => [d, { score, band: 'band' in over ? over.band : score === null ? null : bandOf(score), explanation: 'Matches the level; nothing more was shown.', lines: over.lines ?? (score === null ? [] : ['L1']) }])),
  strengths: [], knowledge_gaps: [], improvement_areas: [], follow_up_questions: [],
  evidence_quality: { level: score === null ? 'insufficient' : 'moderate', explanation: 'One answer.' },
  assessment_confidence: { level: score === null ? 'low' : 'medium', explanation: 'One short answer.' },
});

test('each of the five metrics has its own five levels from the manual, and they reach the AI word for word', async () => {
  const ai = new MockAIProvider(reply(7));
  await evaluateTranscript(ai, input());
  const system = ai.calls[0].system!;
  for (const d of DIMENSIONS) {
    assert.equal(LEVELS[d].length, 5);
    for (const [i, b] of BANDS.entries()) assert.ok(system.includes(`- ${b.min}-${b.max} ${b.name}: ${LEVELS[d][i]}`), `${d} ${b.name}`);
  }
  const all = DIMENSIONS.flatMap((d) => LEVELS[d]);
  assert.equal(new Set(all).size, all.length, 'no generic description shared between metrics');
  assert.match(LEVELS.practical_application[0], /measured result/); assert.match(LEVELS.problem_solving[0], /compares options/);
  assert.match(system, /Never credit knowledge the candidate did not show/); assert.match(system, /long, confident-sounding or sophisticated answer/);
});

test('weak, average, good and excellent answers: each score is kept with its band', async () => {
  for (const [score, name] of [[2, 'Poor'], [4, 'Weak'], [5, 'Adequate'], [7, 'Good'], [9, 'Excellent']] as const) {
    const { result } = await evaluateTranscript(new MockAIProvider(reply(score)), input());
    for (const d of DIMENSIONS) { assert.equal((result.scores as any)[d].score, score); assert.equal((result.scores as any)[d].band, name); }
  }
});

test('a band that does not match its score is refused, then corrected in the second round', async () => {
  let n = 0;
  const ai = new MockAIProvider(() => (n++ ? reply(9) : reply(9, { band: 'Good' })));
  const { result } = await evaluateTranscript(ai, input());
  assert.equal(ai.calls.length, 2); assert.match(ai.calls[1].user, /band must be "Excellent" for score 9/);
  assert.equal((result.scores as any).technical_accuracy.band, 'Excellent');
  await assert.rejects(evaluateTranscript(new MockAIProvider(reply(9, { band: 'Good' })), input()), (e: any) => e instanceof AIError && e.code === 'invalid_response');
});

test('insufficient or missing evidence: no score without a line, null instead of a made-up low score, and no band then', async () => {
  await assert.rejects(evaluateTranscript(new MockAIProvider(reply(6, { lines: [] })), input()), /a score needs at least one line/);
  await assert.rejects(evaluateTranscript(new MockAIProvider(reply(null, { band: 'Poor' })), input()), /band must be null/);
  const ok = await evaluateTranscript(new MockAIProvider(reply(null)), input());
  assert.ok(DIMENSIONS.every((d) => (ok.result.scores as any)[d].score === null)); assert.equal(ok.result.sufficient_evidence, false);
  const silent = new MockAIProvider(reply(7));
  const none = await evaluateTranscript(silent, { ...input(), lines: [{ question: 0, start: 0, end: 1, text: 'um yes' }] });
  assert.equal(silent.calls.length, 0, 'too little speech: never sent'); assert.equal(none.result.evidence_quality.level, 'insufficient');
});

test('unsupported scores are refused: above 10, below 0, or not a whole number', async () => {
  for (const bad of [11, -1, 7.5]) await assert.rejects(evaluateTranscript(new MockAIProvider(reply(bad as number, { band: 'Good', qband: 'Good' })), input()), (e: any) => e instanceof AIError);
});

test('role-specific criteria: the role\'s guide and expected concepts go with the same levels', async () => {
  const role = { dimensions: { ...DEFAULT_RUBRIC.dimensions, role_knowledge: 'Knows keyword research, search intent and on-page SEO for an intern.' }, expected_concepts: ['search intent', 'keyword difficulty'] };
  const ai = new MockAIProvider(reply(6));
  await evaluateTranscript(ai, input(role));
  const sent = JSON.parse(ai.calls[0].user);
  assert.equal(sent.rubric.role_knowledge, role.dimensions.role_knowledge); assert.deepEqual(sent.expected_concepts, role.expected_concepts);
  const plain = new MockAIProvider(reply(6)); await evaluateTranscript(plain, input());
  assert.equal(ai.calls[0].system, plain.calls[0].system, 'the scoring instructions do not change per role');
});

test('versions: rubric built-in:v3 and prompt v3 are recorded; the old v2 instructions are kept unchanged', async () => {
  assert.match(PROMPT_VERSION, /^v3-[0-9a-f]{8}$/);
  assert.equal(promptVersion('v2'), 'v2-2b895ca8', 'the exact instructions live used before this change');
  const t = levelTable();
  assert.deepEqual(Object.keys(t), [...DIMENSIONS]); assert.deepEqual(Object.keys(t.role_knowledge), ['9-10 Excellent', '7-8 Good', '5-6 Adequate', '3-4 Weak', '0-2 Poor']);
});

test('compatibility: a v2 reply (no band) is still read under v2 instructions; v3 needs the band', async () => {
  const noBand = JSON.parse(reply(6, { noQband: true })); for (const d of DIMENSIONS) delete noBand.scores[d].band;
  const v2 = new MockAIProvider(JSON.stringify(noBand));
  const r = await evaluateTranscript(v2, input(), 'v2');
  assert.equal((r.result.scores as any).problem_solving.score, 6); assert.doesNotMatch(v2.calls[0].system!, /Levels per dimension/);
  await assert.rejects(evaluateTranscript(new MockAIProvider(JSON.stringify(noBand)), input()), (e: any) => e instanceof AIError);
});

test('benchmark: the same model under v2 and v3 instructions is compared side by side', async () => {
  const human = Object.fromEntries(DIMENSIONS.map((d) => [d, 6]));
  const cases: any[] = Array.from({ length: 5 }, (_, i) => ({ ...input(), case: `c${i}`, consent_covers_ai: true, permission: '', rubric_version: 'built-in:v3', human: { reviewer: 'R', scores: human } }));
  const v2reply = () => { const r = JSON.parse(reply(8, { noQband: true })); for (const d of DIMENSIONS) delete r.scores[d].band; return JSON.stringify(r); };
  const old = new MockAIProvider(v2reply); const next = new MockAIProvider(() => reply(6));
  const runs = await runBenchmark(cases, [{ model: 'gpt-5.4-nano', ai: old, style: 'v2' }, { model: 'gpt-5.4-nano', ai: next, style: 'v3' }], 1);
  const labels = [...new Set(runs.map((r) => r.model))];
  assert.deepEqual(labels, [`gpt-5.4-nano ${promptVersion('v2')}`, `gpt-5.4-nano ${promptVersion('v3')}`]);
  assert.equal(summarise(cases, runs, labels[0]).average_gap, 2); assert.equal(summarise(cases, runs, labels[1]).average_gap, 0);
  assert.doesNotMatch(old.calls[0].system!, /Levels per dimension/); assert.match(next.calls[0].system!, /Levels per dimension/);
});

test('per question: accuracy and its band agree; a wrong, missing or stray band is refused; old saved results still read', async () => {
  // correct: 3 is Weak (the metrics stay 7)
  const ok = await evaluateTranscript(new MockAIProvider(reply(7, { q: 3 })), input());
  assert.equal((ok.result.questions[0] as any).technical_accuracy, 3); assert.equal((ok.result.questions[0] as any).technical_accuracy_band, 'Weak');
  // mismatched, then corrected in the one correction round
  let n = 0; const fix = new MockAIProvider(() => (n++ ? reply(7, { q: 8 }) : reply(7, { q: 8, qband: 'Excellent' })));
  await evaluateTranscript(fix, input());
  assert.equal(fix.calls.length, 2); assert.match(fix.calls[1].user, /question 0: technical_accuracy_band must be "Good" for technical_accuracy 8/);
  await assert.rejects(evaluateTranscript(new MockAIProvider(reply(7, { q: 8, qband: 'Excellent' })), input()), (e: any) => e instanceof AIError && e.code === 'invalid_response');
  // missing band: the strict format refuses it
  await assert.rejects(evaluateTranscript(new MockAIProvider(reply(7, { noQband: true })), input()), /technical_accuracy_band/);
  // no technical question to judge: score and band both empty; a band with no score is refused
  const none = await evaluateTranscript(new MockAIProvider(reply(7, { q: null })), input());
  assert.equal((none.result.questions[0] as any).technical_accuracy, null); assert.equal((none.result.questions[0] as any).technical_accuracy_band, null);
  await assert.rejects(evaluateTranscript(new MockAIProvider(reply(7, { q: null, qband: 'Poor' })), input()), /technical_accuracy_band must be null/);
  // insufficient evidence: both empty (the metric scores are null too)
  const thin = await evaluateTranscript(new MockAIProvider(reply(null)), input());
  assert.equal((thin.result.questions[0] as any).technical_accuracy, null); assert.equal((thin.result.questions[0] as any).technical_accuracy_band, null);
  // invalid numbers
  for (const bad of [11, -1, 6.5]) await assert.rejects(evaluateTranscript(new MockAIProvider(reply(7, { q: bad, qband: 'Adequate' })), input()), (e: any) => e instanceof AIError);
  // results saved before this change have no band: the review screen never needs one
  const saved = { questions: [{ position: 0, technical_accuracy: 6 }] };
  assert.equal((saved.questions[0] as any).technical_accuracy_band ?? null, null);
});
