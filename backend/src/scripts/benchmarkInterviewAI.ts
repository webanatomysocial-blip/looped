// Compares OpenAI models with people's scores on the same 5 to 10 interviews. Works while INTERVIEW_AI is off and changes
// nothing in recruitment. Files hold interview text: they stay in the private recruitment folder.
//
//   node dist/scripts/benchmarkInterviewAI.js list                    finished interviews that can be used
//   node dist/scripts/benchmarkInterviewAI.js export 12 15 18 21 30   writes cases.json: fill in "human" (and "permission")
//   node dist/scripts/benchmarkInterviewAI.js check                   checks cases.json, sends nothing
//   node dist/scripts/benchmarkInterviewAI.js run [--models gpt-5.4-nano,gpt-5.4-mini] [--runs 2]   sends to OpenAI, writes the report
//   node dist/scripts/benchmarkInterviewAI.js run --models gpt-5.4-nano --prompts v2,v3 --runs 3   old vs new scoring instructions
import dotenv from 'dotenv';
dotenv.config();
import fs from 'fs';
import path from 'path';
import { initDB, getDB } from '../db';
import { createAIProvider } from '../assistant/ai';
import { storageDir } from '../services/recruitment';
import { mayUseAI } from '../services/interviewConsent';
import { DIMENSIONS, rubricFor } from '../services/interviewRubrics';
import { jobText } from '../services/interviewEvaluator';
import { readCases, report, runBenchmark } from '../services/interviewBenchmark';

const dir = path.join(storageDir(), 'ai-benchmark'); const file = path.join(dir, 'cases.json');
const save = (name: string, text: string, flag = 'w') => { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(dir, name), text, { mode: 0o600, flag }); return path.join(dir, name); };
const option = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1] ?? ''; };
const agreed = (r: any) => mayUseAI(r, 'openai');
const usable = () => getDB()('rec_interviews as i').join('rec_transcripts as t', 't.interview_id', 'i.id').join('rec_applications as a', 'a.id', 'i.application_id').join('rec_jobs as j', 'j.id', 'a.job_id')
  .where({ 'i.status': 'submitted', 't.status': 'completed' }).whereNull('i.recording_deleted_at');

async function main() {
  const command = process.argv[2];
  if (command === 'list') {
    await initDB();
    for (const r of await usable().orderBy('i.id', 'desc').limit(100).select('i.id', 'a.ref', 'j.title', 'i.consent_version', 'i.ai_evaluation_consent')) console.log(`${r.id}  ${r.ref}  ${r.title}  ${agreed(r) ? 'can be used' : 'did not agree to AI evaluation'}`);
  } else if (command === 'export') {
    const ids = process.argv.slice(3).map(Number);
    if (ids.length < 5 || ids.length > 10 || ids.some((n) => !Number.isInteger(n))) throw new Error('Give 5 to 10 interview numbers (see list)');
    await initDB(); const db = getDB(); const cases = [];
    for (const id of ids) {
      const r = await usable().where('i.id', id).first('i.consent_version', 'i.ai_evaluation_consent', 't.segments', 'a.name', 'j.role_id', 'j.title', 'j.description', 'j.responsibilities', 'j.qualifications', 'j.skills', 'j.experience');
      if (!r) throw new Error(`Interview ${id} has no finished transcript`);
      const { version, rubric } = await rubricFor(db, r.role_id ?? null);
      cases.push({
        case: `interview-${id}`, consent_covers_ai: agreed(r), permission: '',
        human: { reviewer: '', scores: Object.fromEntries(DIMENSIONS.map((d) => [d, null])) }, job: jobText(r), rubric_version: version, rubric,
        questions: await db('rec_interview_questions').where({ interview_id: id }).orderBy('position').select('position', 'text'),
        lines: JSON.parse(r.segments || '[]').map(({ question, start, end, text }: any) => ({ question, start, end, text })), names: r.name,
      });
    }
    console.log(`Written: ${save('cases.json', JSON.stringify(cases, null, 2), 'wx')}\nScore each interview from 0 to 10 (or "insufficient") before anyone sees AI scores. Nothing was sent.`);
  } else if (command === 'check' || command === 'run') {
    const cases = readCases(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (command === 'check') { console.log(`${cases.length} interviews are ready. Nothing was sent.`); return; }
    const models = option('models', 'gpt-5.4-nano,gpt-5.4-mini').split(',').map((m) => m.trim()).filter(Boolean); const runs = Number(option('runs', '2'));
    const styles = option('prompts', '').split(',').map((m) => m.trim()).filter(Boolean);
    if (!models.length || !Number.isInteger(runs) || runs < 1 || runs > 5) throw new Error('--models needs names and --runs a number from 1 to 5');
    if (styles.some((x) => x !== 'v2' && x !== 'v3')) throw new Error('--prompts takes v2 (old instructions) and/or v3 (with the manual\'s levels)');
    const apiKey = process.env.INTERVIEW_AI_API_KEY?.trim();
    if (!apiKey) throw new Error('INTERVIEW_AI_API_KEY is not set');
    const provider = (model: string) => createAIProvider({ provider: 'openai', model, apiKey, timeoutMs: 180_000, maxOutputTokens: 16_000 });
    const lineup = models.flatMap((model) => (styles.length ? styles : [undefined]).map((style) => ({ model, ai: provider(model), style: style as 'v2' | 'v3' | undefined })));
    const results = await runBenchmark(cases, lineup, runs, console.log);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    save(`results-${stamp}.json`, JSON.stringify(results, null, 2));
    console.log(`Report: ${save(`report-${stamp}.md`, report(cases, results, 'openai'))}`);
  } else console.log('Use: list | export <interview numbers> | check | run');
}
main().then(() => process.exit(0), (e) => { console.error(String(e?.message ?? e)); process.exit(1); });
