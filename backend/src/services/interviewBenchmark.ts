// Compares AI models with people's own scores on the same interviews. Pure logic; the command is
// scripts/benchmarkInterviewAI.ts. It never touches applications or stored evaluations.
import { z } from 'zod';
import type { AICompletionRequest, AIProvider } from '../assistant/ai';
import { DIMENSIONS, Dimension, rubricSchema } from './interviewRubrics';
import { evaluateTranscript, PROMPT_VERSION, PromptStyle, promptVersion } from './interviewEvaluator';

// US dollars per million tokens, standard tier, from OpenAI's model pages on 24-12-2026
export const PRICES: Record<string, { input: number; output: number }> = { 'gpt-5.4-nano': { input: 0.2, output: 1.25 }, 'gpt-5.4-mini': { input: 0.75, output: 4.5 } };

const humanScore = z.union([z.number().min(0).max(10), z.literal('insufficient')], { error: 'needs a score from 0 to 10, or "insufficient"' });
export const caseSchema = z.object({
  case: z.string().min(1), consent_covers_ai: z.boolean(),
  permission: z.string(),      // for interviews under the old notice: how and when this candidate agreed to AI processing
  job: z.object({ title: z.string(), description: z.string(), responsibilities: z.string(), qualifications: z.string(), skills: z.string(), experience: z.string() }),
  rubric_version: z.string(), rubric: rubricSchema,
  questions: z.array(z.object({ position: z.number(), text: z.string() })).min(1),
  lines: z.array(z.object({ question: z.number().nullable(), start: z.number(), end: z.number(), text: z.string() })).min(1),
  names: z.string().optional(),
  human: z.object({ reviewer: z.string().trim().min(1, 'say who scored it'), scores: z.object(Object.fromEntries(DIMENSIONS.map((d) => [d, humanScore])) as Record<Dimension, typeof humanScore>) }),
});
export type Case = z.infer<typeof caseSchema>;

/** Checks the whole file before the first paid call. */
export function readCases(raw: unknown): Case[] {
  const list = Array.isArray(raw) ? raw : [];
  const problems: string[] = []; const out: Case[] = [];
  if (list.length < 5 || list.length > 10) problems.push(`needs 5 to 10 interviews, found ${list.length}`);
  for (const [i, c] of list.entries()) {
    const p = caseSchema.safeParse(c); const name = c?.case ?? `#${i + 1}`;
    if (!p.success) { problems.push(...p.error.issues.map((x) => `${name}: ${x.path.join('.')} ${x.message}`)); continue; }
    if (!p.data.consent_covers_ai && p.data.permission.trim().length < 10) problems.push(`${name}: this candidate has not agreed to AI evaluation. Do not use someone who declined. If the old notice never asked them, ask first, then write in "permission" how and when they agreed`);
    out.push(p.data);
  }
  if (new Set(out.map((c) => c.case)).size !== out.length) problems.push('case names must be different');
  if (problems.length) throw new Error(`The benchmark file is not ready:\n- ${problems.join('\n- ')}`);
  return out;
}

export type Run = { model: string; model_used: string | null; case: string; run: number; at: string; seconds: number; calls: number; input_tokens: number; output_tokens: number; error: string | null; scores: Record<Dimension, number | null> | null; result: unknown };

/** One model at a time, one interview at a time, so times are comparable and rate limits are not hit. */
export async function runBenchmark(cases: Case[], models: { model: string; ai: AIProvider; style?: PromptStyle }[], runs = 2, note: (s: string) => void = () => undefined): Promise<Run[]> {
  const out: Run[] = [];
  // A style compares instructions: the same model under old (v2) and new (v3) instructions is reported as two columns
  for (const { model: name, ai, style } of models) for (const c of cases) for (let run = 1; run <= runs; run++) {
    const used = { calls: 0, input_tokens: 0, output_tokens: 0 };
    const counted: AIProvider = { name: ai.name, complete: async (q: AICompletionRequest) => { used.calls++; const r = await ai.complete(q); used.input_tokens += r.usage.inputTokens; used.output_tokens += r.usage.outputTokens; return r; } };
    const model = style ? `${name} ${promptVersion(style)}` : name;
    const at = new Date(); const base = { model, case: c.case, run, at: at.toISOString() };
    const seconds = () => (Date.now() - at.getTime()) / 1000;
    try {
      const r = await evaluateTranscript(counted, c, style);
      out.push({ ...base, model_used: r.model, seconds: seconds(), ...used, error: null, scores: Object.fromEntries(DIMENSIONS.map((d) => [d, (r.result.scores as any)[d].score])) as Run['scores'], result: r.result });
    } catch (e: any) { out.push({ ...base, model_used: null, seconds: seconds(), ...used, error: String(e?.code ?? 'unexpected'), scores: null, result: null }); }
    note(`${model} ${c.case} run ${run}: ${out.at(-1)!.error ?? 'ok'}`);
  }
  return out;
}

const mean = (n: number[]) => (n.length ? n.reduce((a, b) => a + b, 0) / n.length : null);

export function summarise(cases: Case[], runs: Run[], model: string) {
  const mine = runs.filter((r) => r.model === model); const ok = mine.filter((r) => r.scores);
  const human = new Map(cases.map((c) => [c.case, c.human.scores]));
  const diffs = (d: Dimension) => ok.flatMap((r) => { const h = human.get(r.case)![d]; const a = r.scores![d]; return typeof h === 'number' && a !== null ? [a - h] : []; });
  const all = DIMENSIONS.flatMap(diffs);
  const judged = ok.flatMap((r) => DIMENSIONS.map((d) => ({ human: human.get(r.case)![d] === 'insufficient', ai: r.scores![d] === null })));
  // How far apart the same model's own runs are on the same interview
  const spread = cases.flatMap((c) => DIMENSIONS.flatMap((d) => { const v = ok.filter((r) => r.case === c.case).map((r) => r.scores![d]).filter((x): x is number => x !== null); return v.length > 1 ? [Math.max(...v) - Math.min(...v)] : []; }));
  const price = PRICES[model.split(' ')[0]]; const sum = (k: 'input_tokens' | 'output_tokens') => mine.reduce((n, r) => n + r[k], 0);
  const cost = price ? (sum('input_tokens') * price.input + sum('output_tokens') * price.output) / 1e6 : null;
  return {
    model, runs: mine.length, valid: ok.length, first_try: ok.filter((r) => r.calls <= 1).length, compared: all.length,
    average_gap: mean(all.map(Math.abs)), within_one: all.length ? all.filter((x) => Math.abs(x) <= 1).length / all.length : null, bias: mean(all),
    gap_by_dimension: Object.fromEntries(DIMENSIONS.map((d) => [d, mean(diffs(d).map(Math.abs))])) as Record<Dimension, number | null>,
    evidence_agreement: judged.length ? judged.filter((j) => j.human === j.ai).length / judged.length : null,
    scored_without_evidence: judged.filter((j) => j.human && !j.ai).length, run_to_run: mean(spread),
    seconds: mean(mine.map((r) => r.seconds)), cost, cost_per_interview: cost !== null && mine.length ? cost / mine.length : null,
  };
}

export function report(cases: Case[], runs: Run[], provider: string): string {
  const models = [...new Set(runs.map((r) => r.model))]; const s = models.map((m) => summarise(cases, runs, m));
  const n = (v: number | null, digits = 2) => (v === null ? 'n/a' : v.toFixed(digits)); const pct = (v: number | null) => (v === null ? 'n/a' : `${Math.round(v * 100)}%`);
  const line = (label: string, f: (x: (typeof s)[number]) => string) => `| ${label} | ${s.map(f).join(' | ')} |`;
  const head = (first: string) => [`| ${first} | ${models.join(' | ')} |`, `|---|${models.map(() => '---').join('|')}|`];
  const avg = (m: string, c: string, d: Dimension) => { const ok = runs.filter((r) => r.model === m && r.case === c && r.scores); const v = ok.map((r) => r.scores![d]).filter((x): x is number => x !== null); return !ok.length ? 'failed' : v.length ? n(mean(v), 1) : 'insufficient'; };
  return [
    '# Interview AI benchmark', '',
    `${cases.length} interviews, provider ${provider}, prompt ${PROMPT_VERSION}, rubrics ${[...new Set(cases.map((c) => c.rubric_version))].join(', ')}, ${runs[0]?.at ?? ''} to ${runs.at(-1)?.at ?? ''}`,
    `Human scores by: ${[...new Set(cases.map((c) => c.human.reviewer))].join(', ')}`, '',
    '## Summary', '', ...head('Measure'),
    line('Average gap from human score (points, lower is better)', (x) => n(x.average_gap)), line('Within 1 point of the human score', (x) => pct(x.within_one)),
    line('Bias (+ scores higher than people)', (x) => n(x.bias)), line('Agrees with people on "enough evidence"', (x) => pct(x.evidence_agreement)),
    line('Scored where people said insufficient', (x) => String(x.scored_without_evidence)), line('Difference between its own runs (points)', (x) => n(x.run_to_run)),
    line('Usable answers', (x) => `${x.valid} of ${x.runs}`), line('Usable without a correction round', (x) => `${x.first_try} of ${x.runs}`),
    line('Average time (seconds)', (x) => n(x.seconds, 1)), line('Cost per interview (USD, estimate)', (x) => n(x.cost_per_interview, 4)), '',
    '## Average gap by dimension', '', ...head('Dimension'), ...DIMENSIONS.map((d) => line(d.replace(/_/g, ' '), (x) => n(x.gap_by_dimension[d]))), '',
    '## Every score', '', `| Interview | Dimension | Human | ${models.join(' | ')} |`, `|---|---|---|${models.map(() => '---').join('|')}|`,
    ...cases.flatMap((c) => DIMENSIONS.map((d) => `| ${c.case} | ${d.replace(/_/g, ' ')} | ${c.human.scores[d]} | ${models.map((m) => avg(m, c.case, d)).join(' | ')} |`)), '',
    '## Read with care', '',
    '- 5 to 10 interviews can show a clear problem or a large difference. They cannot prove a small one.',
    '- One person\'s scores are an opinion. Where possible, have two people score separately and agree on the final number.',
    '- Scores are only part of it: read the concepts and explanations in the results file before choosing a model.', '',
  ].join('\n');
}
