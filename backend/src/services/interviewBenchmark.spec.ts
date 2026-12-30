/// <reference types="node" />
// The benchmark's checks and arithmetic, with scripted models (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIError, MockAIProvider } from '../assistant/ai';
import { DEFAULT_RUBRIC, DIMENSIONS, bandOf } from './interviewRubrics';
import { jobText } from './interviewEvaluator';
import { readCases, report, runBenchmark, summarise } from './interviewBenchmark';

const five = (score: any) => Object.fromEntries(DIMENSIONS.map((d) => [d, score]));
const cases = (n = 5): any[] => Array.from({ length: n }, (_, i) => ({ case: `c${i}`, consent_covers_ai: true, permission: '', job: jobText({ title: 'SEO' }), rubric_version: 'built-in:v2', rubric: DEFAULT_RUBRIC,
  questions: [{ position: 0, text: 'What is SEO?' }], lines: [{ question: 0, start: 0, end: 4, text: 'It helps pages show up in search results.' }], human: { reviewer: 'R', scores: five(6) } }));
const reply = (score: number | null) => JSON.stringify({ evidence_quality: { level: 'weak', explanation: 'x' }, assessment_confidence: { level: 'low', explanation: 'x' }, knowledge_gaps: [], questions: [{ position: 0, evidence: 'partial', summary: 's', technical_accuracy: 5, technical_accuracy_band: 'Adequate', quality_explanation: 'x', lines: ['L1'], correct_concepts: [], incorrect_concepts: [], missing_concepts: [] }],
  scores: Object.fromEntries(DIMENSIONS.map((d) => [d, { score, band: score === null ? null : bandOf(score), explanation: 'x', lines: score === null ? [] : ['L1'] }])), strengths: [], improvement_areas: [], follow_up_questions: [] });

test('the file is refused before any call: too few, unscored, or a candidate who never agreed', () => {
  assert.throws(() => readCases(cases(4)), /5 to 10/); assert.throws(() => readCases(cases(11)), /5 to 10/);
  const a = cases(); a[1].human.scores.problem_solving = null; assert.throws(() => readCases(a), /c1: human\.scores\.problem_solving needs a score/);
  const b = cases(); b[2].consent_covers_ai = false; assert.throws(() => readCases(b), /c2: this candidate has not agreed/);
  b[2].permission = 'Agreed by email on 24-12-2026'; assert.equal(readCases(b).length, 5);
  const c = cases(); c[1].case = 'c0'; assert.throws(() => readCases(c), /must be different/);
});

test('numbers: gap, bias, spread, evidence, failures and cost', async () => {
  const raw = cases(); raw[4].human.scores = five('insufficient'); const list = readCases(raw);
  let n = 0;
  const wobbly = new MockAIProvider(() => reply(n++ % 2 ? 9 : 7));       // people said 6: off by 1, then 3
  const same = new MockAIProvider(() => reply(6));
  const priced = { name: 'x', complete: async (q: any) => ({ ...(await same.complete(q)), usage: { inputTokens: 1_000_000, outputTokens: 1_000_000 } }) };
  const broken = { name: 'x', complete: async () => { throw new AIError('timeout', 't', true); } };
  const runs = await runBenchmark(list, [{ model: 'wobbly', ai: wobbly }, { model: 'gpt-5.4-nano', ai: priced }, { model: 'broken', ai: broken }], 2);
  assert.equal(runs.length, 30);
  const w = summarise(list, runs, 'wobbly');
  assert.equal(w.average_gap, 2); assert.equal(w.bias, 2); assert.equal(w.within_one, 0.5); assert.equal(w.run_to_run, 2); assert.equal(w.compared, 40);
  assert.equal(w.evidence_agreement, 0.8); assert.equal(w.scored_without_evidence, 10); assert.equal(w.cost, null);
  const p = summarise(list, runs, 'gpt-5.4-nano'); assert.equal(p.average_gap, 0); assert.ok(Math.abs(p.cost_per_interview! - 1.45) < 1e-9);
  const b = summarise(list, runs, 'broken'); assert.equal(b.valid, 0); assert.equal(b.average_gap, null);
  const text = report(list, runs, 'openai');
  assert.match(text, /\| c0 \| problem solving \| 6 \| 8\.0 \| 6\.0 \| failed \|/); assert.match(text, /Usable answers \| 10 of 10 \| 10 of 10 \| 0 of 10/);
});
