/// <reference types="node" />
// RESUME_AI_QUESTIONS: whether resume text leaves the server. Real start and real resume reading; only the network is fake.
import os from 'os';
import fs from 'fs';
import path from 'path';
process.env.SQLITE_FILE = ':memory:';
process.env.RECRUITMENT_STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-ai-'));
process.env.RECRUITMENT_EMAILS = 'off';
process.env.ASSISTANT_AI_PROVIDER = 'openai';
process.env.ASSISTANT_AI_API_KEY = 'fake-key';
process.env.ASSISTANT_AI_MODEL = 'fake-model';
for (const k of ['RESUME_AI_QUESTIONS', 'INTERVIEW_AI', 'INTERVIEW_AI_CONSENT']) delete process.env[k];
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { initDB, getDB } from '../db';
import * as R from './recruitment';
import { approveConsent } from './interviewConsent';
import { questionsFromResume, resumeText } from './resumeQuestions';

const boss = { id: 1, role: 'admin', name: 'Boss' } as R.Actor;
const YES = { version: 'v2', ai_resume: true };
const sent: string[] = []; const realFetch = globalThis.fetch;
let job: number; let bank: number; let n = 0;

const pdf = (text: string) => {
  const body = `BT /F1 10 Tf 10 100 Td (${text}) Tj ET`; let out = '%PDF-1.4\n'; const at: number[] = [];
  ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 5000 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${body.length}>>stream\n${body}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'].forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj${o}endobj\n`; });
  return `${out}xref\n0 6\n0000000000 65535 f \n${at.map((x) => `${String(x).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF`;
};

before(async () => {
  await initDB(); const d = getDB();
  [job] = await d('rec_jobs').insert({ public_id: 'j', title: 'Dev', status: 'published' });
  bank = (await R.roleQuestions(d, null)).length;
  const file = path.join(R.resumeDir(), 'r.pdf'); fs.mkdirSync(R.resumeDir(), { recursive: true });
  fs.writeFileSync(file, pdf('Built the billing service at Acme Corp and cut invoice errors. '.repeat(5)));
  assert.ok((await resumeText(file, 'application/pdf')).length > 200, 'the test resume is readable');
  globalThis.fetch = (async (_url: any, init: any) => {
    sent.push(String(init?.body));
    const text = JSON.stringify({ questions: ['How did you build the billing service at Acme?', 'How did you cut the invoice errors at Acme?'] });
    return new Response(JSON.stringify({ id: 'x', model: 'fake-model', status: 'completed', choices: [{ message: { content: text }, finish_reason: 'stop' }],
      output_text: text, output: [{ type: 'message', content: [{ type: 'output_text', text }] }], usage: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; return getDB().destroy(); });
beforeEach(async () => { sent.length = 0; for (const k of ['RESUME_AI_QUESTIONS', 'INTERVIEW_AI', 'INTERVIEW_AI_CONSENT']) delete process.env[k]; await approveConsent(getDB(), boss, 'v2'); });

async function start(consent: { version: string; ai_resume?: boolean; ai_evaluation?: boolean }) {
  const d = getDB();
  const [id] = await d('rec_applications').insert({ ref: `LP-R${++n}`, access_hash: R.sha(`r${n}`), job_id: job, name: 'Asha', email: `r${n}@x.test`, phone: '1', resume_file: 'r.pdf', resume_name: 'r.pdf', resume_mime: 'application/pdf', status: 'prelim_pending', interview_expires_at: new Date(Date.now() + 86_400_000) });
  const iv = await R.startInterview(d, await d('rec_applications').where({ id }).first(), { accepted: true, ...consent });
  const qs = await d('rec_interview_questions').where({ interview_id: iv.id });
  return { iv, total: qs.length, resume: qs.filter((q: any) => q.question_id == null).length };
}
const bankOnly = (r: { total: number; resume: number }) => { assert.equal(r.resume, 0); assert.equal(r.total, bank); assert.equal(sent.length, 0, 'nothing sent'); };

test('on, with an approved notice and a yes: resume questions are asked, whatever INTERVIEW_AI says', async () => {
  process.env.RESUME_AI_QUESTIONS = 'on';
  assert.equal((await start(YES)).resume, 2); assert.equal(sent.length, 1); assert.match(sent[0], /Acme Corp/);
  process.env.INTERVIEW_AI = 'off'; assert.equal((await start(YES)).resume, 2);
});

test('missing or anything but "on": question bank, nothing sent, even with INTERVIEW_AI=on; the yes is still recorded', async () => {
  process.env.INTERVIEW_AI = 'on';
  for (const v of [undefined, 'off', '', 'true', '1']) {
    if (v === undefined) delete process.env.RESUME_AI_QUESTIONS; else process.env.RESUME_AI_QUESTIONS = v;
    const r = await start(YES); bankOnly(r); assert.ok(r.iv.ai_resume_consent);
  }
});

test('on, without the candidate\'s yes to resume use: question bank, nothing sent, also with the testing switch', async () => {
  process.env.RESUME_AI_QUESTIONS = 'on';
  for (const sw of [undefined, 'off']) {
    if (sw) process.env.INTERVIEW_AI_CONSENT = sw;
    bankOnly(await start({ version: 'v2' })); bankOnly(await start({ version: 'v2', ai_resume: false, ai_evaluation: true }));
  }
});

test('on, but the notice is not approved or does not ask: question bank, nothing sent, also with the testing switch', async () => {
  process.env.RESUME_AI_QUESTIONS = 'on';
  for (const sw of [undefined, 'off']) {
    if (sw) process.env.INTERVIEW_AI_CONSENT = sw;
    await approveConsent(getDB(), boss, 'v2'); await getDB()('rec_settings').where({ name: 'consent_approval' }).del(); bankOnly(await start(YES));
    await approveConsent(getDB(), boss, 'v1'); bankOnly(await start({ version: 'v1', ai_resume: true }));
  }
});

test('the setting is checked again right before sending', async () => {
  let calls = 0; const ai = { name: 'mock', complete: async () => { calls++; return { text: '{}', model: 'm', usage: { inputTokens: 0, outputTokens: 0 } }; } };
  await assert.rejects(questionsFromResume('x'.repeat(300), 'Dev', ai), /switched off/); assert.equal(calls, 0);
});
