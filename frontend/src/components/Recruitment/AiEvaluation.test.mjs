// Renders every state of the AI evaluation from sample data (no browser, no server): npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
let show; let radar;
before(async () => {
  const out = path.join(here, `../../../node_modules/.cache/ai-evaluation-test-${process.pid}.mjs`);
  await build({ stdin: { resolveDir: here, loader: 'tsx', contents: `import React from 'react'; import { renderToStaticMarkup as r } from 'react-dom/server'; import { EvaluationView, RadarChart } from './AiEvaluation';
    export const show = (p) => r(<EvaluationView admin start={() => {}} {...p} />); export const radar = (s) => r(<RadarChart scores={s} />);` },
    bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', outfile: out, loader: { '.css': 'empty' }, banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" }, define: { 'import.meta.env': '{}' } });
  try { ({ show, radar } = await import(out)); } finally { fs.rmSync(out); }
});

const KEYS = ['technical_accuracy', 'problem_solving', 'practical_application', 'communication_clarity', 'role_knowledge'];
const scores = (...v) => Object.fromEntries(KEYS.map((k, i) => [k, { score: v[i], explanation: `why ${k}`, evidence: [] }]));
const ev = { question: 0, start: 65, end: 70, text: 'I added negative keywords.' };
const done = (over = {}) => ({ enabled: true, status: 'completed', transcript_status: 'completed', history: [{}], evaluation: { provider: 'openai', model: 'gpt-x', model_used: 'gpt-x-1', prompt_version: 'v2-ab', rubric_version: 'default:v3', completed_at: '2026-12-24T10:00:00Z', transcript_changed: false,
  result: { scores: scores(7, 6, 8, 5, 9), strengths: [{ point: 'Measured result', evidence: [ev] }], knowledge_gaps: [{ point: 'Quality Score', evidence: [] }], improvement_areas: [{ point: 'Practise bidding', evidence: [] }], follow_up_questions: [],
    evidence_quality: { level: 'moderate', explanation: 'Two answers.' }, assessment_confidence: { level: 'low', explanation: 'Short.' },
    questions: [{ position: 0, text: 'Your work?', evidence: 'sufficient', technical_accuracy: 7, summary: 'Sum', quality_explanation: 'Specific', correct_concepts: [{ concept: 'Negatives', explanation: 'cut waste', evidence: [ev] }], incorrect_concepts: [{ concept: 'Bids', explanation: 'wrong', correction: 'Relevance counts', evidence: [] }], missing_concepts: [{ concept: 'Landing page', explanation: 'left out' }], supporting_evidence: [ev], follow_up_questions: [{ question: 'How next?', reason: 'gap' }] }] }, ...over } });
const area = (html) => /<polygon points="([^"]+)" class="ai-radar-area"/.exec(html)?.[1].split(' ').map((p) => p.split(',').map(Number));

test('pentagon: five axes, each point at its score out of 10', () => {
  const p = area(radar(scores(10, 10, 10, 10, 10))); assert.equal(p.length, 5);
  for (const [x, y] of p) assert.ok(Math.abs(Math.hypot(x - 190, y - 158) - 100) < 0.2);
  assert.deepEqual(area(radar(scores(5, 0, 0, 0, 0)))[0], [190, 108], 'half way up');
  const html = radar(scores(7, 6, 8, 5, 9)); for (const v of ['7/10', '6/10', '8/10', '5/10', '9/10']) assert.ok(html.includes(v));
});
test('pentagon: missing evidence is a gap marked n/a, never a zero', () => {
  const html = radar(scores(7, null, 8, 5, 9)); assert.equal(area(html), undefined);
  assert.match(html, /n\/a/); assert.match(html, /Problem Solving: not enough evidence/); assert.doesNotMatch(html, /[^1]0\/10/);
  assert.equal((html.match(/ai-radar-line/g) ?? []).length, 3); assert.equal((html.match(/ai-radar-dot/g) ?? []).length, 4);
});
test('completed: every part is shown; times play the video only when there is one', () => {
  const p = { data: done(), transcript: { status: 'completed', segments: [{ question: 0, text: 'My full answer.' }, { question: 1, text: 'Other.' }] }, questions: [{ position: 0, video_at: 3 }] };
  const html = show({ ...p, seek: () => {} });
  for (const t of ['Strengths', 'Knowledge gaps', 'Areas for improvement', 'Evidence quality: Moderate', 'Assessment confidence: Low', 'Completed', 'gpt-x-1', 'v2-ab', 'default:v3', 'My full answer.', 'Accuracy 7/10', 'Specific', 'Negatives', 'Landing page', 'Relevance counts', 'How next?', '1:05']) assert.ok(html.includes(t), t);
  assert.ok(!html.includes('Other.')); assert.match(html, /Play the video at 1:05/); assert.doesNotMatch(show(p), /Play the video/);
  assert.doesNotMatch(html, /approve|reject|shortlist/i, 'no decision here');
  assert.match(show({ data: done({ transcript_changed: true }) }), /out of date/);
});
test('at a glance: average of the scored metrics only, confidence, top strengths and concerns', () => {
  const html = show({ data: done() });
  assert.match(html, /Overall/); assert.match(html, /7<small>\/10<\/small>/); assert.match(html, /Average of 5 of 5 metrics/); assert.match(html, /Low confidence/);
  assert.match(html, /Strong points.*Measured result/s); assert.match(html, /Concerns.*Quality Score/s);
  const d = done(); d.evaluation.result.scores = scores(8, null, 6, null, null); assert.match(show({ data: d }), /7<small>.*Good.*Average of 2 of 5/s);
});
test('completed: explains how the scores are worked out, with the guide this evaluation used', () => {
  const data = done(); data.evaluation.guide = { dimensions: Object.fromEntries(KEYS.map((k) => [k, `guide for ${k}`])), expected_concepts: ['Quality Score'] };
  const html = show({ data });
  for (const t of ['How scoring works', 'What the numbers mean', 'plain average', 'Expected for this role']) assert.ok(html.includes(t), t);
  for (const k of KEYS) assert.equal(html.split(`guide for ${k}`).length, 3, 'in the list and inside the metric');
  assert.match(show({ data: done() }), /How scoring works/, 'still shown without a guide');
});
test('loading, load error, waiting, failed, not evaluated and unavailable', () => {
  const at = (status, over = {}) => ({ data: { enabled: true, status, transcript_status: 'completed', evaluation: null, history: [], ...over } });
  assert.match(show({ data: null }), /Loading/); assert.match(show({ data: null, error: 'Access denied' }), /role="alert">Access denied/);
  for (const s of ['pending', 'processing']) assert.match(show(at(s)), /being evaluated/);
  assert.match(show(at('pending', { evaluation: { attempts: 1 } })), /tried again by itself/); assert.match(show(at('pending', { enabled: false })), /switched off/);
  const failed = at('failed', { evaluation: { error: 'Timed out' } });
  assert.match(show(failed), /Timed out.*Evaluate again/); assert.doesNotMatch(show({ ...failed, admin: false }), /Timed out|<button/, 'managers read only');
  assert.match(show(at('not_started')), /not been evaluated yet.*Evaluate with AI/); assert.match(show(at('not_started', { transcript_status: 'processing' })), /transcript is not ready/);
  const off = show(at('not_started', { enabled: false, disabled_reason: 'Switched off here' })); assert.match(off, /unavailable.*Switched off here/); assert.doesNotMatch(off, /<button/);
});
test('legacy v2 evaluation (no bands, no levels) shows every saved part, as the API returns it', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(here, '../../../../backend/src/services/fixtures/legacy-v2-evaluation.json'), 'utf8'));
  const data = { enabled: true, status: 'completed', transcript_status: 'completed', disabled_reason: null, history: [],
    evaluation: { id: 1, ...fx.row, transcript_changed: false, completed_at: '2026-11-02T09:30:00Z', guide: { dimensions: fx.rubric.dimensions, expected_concepts: fx.rubric.expected_concepts, levels: null }, result: fx.result } };
  const html = show({ data, transcript: { status: 'completed', segments: [] }, questions: [] });
  for (const t of ['Completed', 'v2-2b895ca8', 'built-in:v2', 'gpt-4.1-mini-2025-04-14', 'Average of 4 of 5 metrics', 'Medium confidence',
    'One correct method, but Quality Score is described wrongly.', 'Too little said about tools to judge this.',
    'Describes two years of campaign work.', 'Accuracy 2/10', 'Negative keywords', 'It reflects ad relevance, expected click rate and landing page.', 'Landing page experience', 'How would you raise a low Quality Score?',
    'Gives a measured result.', 'What makes up Quality Score.', 'Learn what makes up Quality Score.', 'Evidence quality: Moderate', 'How scoring works', fx.rubric.dimensions.problem_solving, 'Expected for this role'])
    assert.ok(html.includes(t), t);
  assert.match(html, /5.8<small>\/10<\/small>.*Adequate/s, 'average of 4, 6, 7, 6');
  assert.doesNotMatch(html, /undefined|NaN|\[object Object\]/);
  assert.equal(JSON.stringify(data.evaluation.result), JSON.stringify(fx.result), 'rendering does not change the data');
});
test('a waiting or failed re-run still shows the last completed evaluation under it', () => {
  const last = done().evaluation;
  for (const status of ['failed', 'pending']) {
    const html = show({ data: { enabled: true, status, transcript_status: 'completed', history: [], evaluation: { status, error: 'x', attempts: 0 }, last_completed: last } });
    assert.match(html, status === 'failed' ? /could not be completed/ : /being evaluated/); assert.match(html, /last completed evaluation/); assert.ok(html.includes('why technical_accuracy'), status);
  }
  assert.doesNotMatch(show({ data: done() }), /last completed evaluation/);
});
