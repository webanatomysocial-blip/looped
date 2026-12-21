/// <reference types="node" />
// Video interview reminders: silent 2 days, reminder on day 3, final with 24 h left, rejected when the link runs out.
// Also: design roles need a portfolio.
process.env.SQLITE_FILE = ':memory:';
process.env.RECRUITMENT_EMAILS = 'off';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initDB, getDB } from '../db';
import * as R from './recruitment';

const db = () => getDB();
const DAY = 86_400_000;
const sent: string[] = [];
const mail: any = { interviewInvite: async () => {}, scheduled: async () => {}, cancelled: async () => {}, selected: async () => {}, welcome: async () => {},
  rejected: async (a: any) => { sent.push(`rejected:${a.email}`); }, interviewNotCompleted: async (a: any) => { sent.push(`not_completed:${a.email}`); }, interviewReminder: async (a: any, _j: string, _l: string, _e: Date, final: boolean) => { sent.push(`${final ? 'final' : 'first'}:${a.email}`); } };
const person = (email: string, phone: string, extra: any = {}) => ({ name: 'Asha K', email, phone, experience_years: 1, current_ctc: '4', expected_ctc: '6', interview_mode: 'walkin', ...extra });
const PDF = { file: 'r.pdf', name: 'r.pdf', mime: 'application/pdf' };

before(async () => {
  await initDB();
  const [role] = await db()('rec_roles').insert({ name: 'Dev' });
  await db()('rec_questions').insert({ department_id: role, category: 'G', text: 'Q1', active: true });
  await db()('rec_jobs').insert({ public_id: 'dev-job', title: 'Developer', role_id: role, status: 'published' });
  await db()('rec_jobs').insert({ public_id: 'ui-job', title: 'UI/UX Designer', role_id: role, status: 'published' });
});

after(() => db().destroy());

test('design roles need a portfolio link or PDF; other roles do not', async () => {
  await assert.rejects(R.submitApplication(db(), 'ui-job', person('d1@x.test', '9800000001'), PDF, mail), /portfolio/);
  await assert.rejects(R.submitApplication(db(), 'ui-job', person('d1@x.test', '9800000001', { portfolio_url: 'my site' }), PDF, mail), /https/);
  const { ref } = await R.submitApplication(db(), 'ui-job', person('d1@x.test', '9800000001', { portfolio_url: 'https://behance.net/asha' }), PDF, mail);
  assert.equal((await db()('rec_applications').where({ ref }).first()).portfolio_url, 'https://behance.net/asha');
  await R.submitApplication(db(), 'ui-job', person('d2@x.test', '9800000002', { portfolio_upload: { file: 'p.pdf', name: 'work.pdf' } }), PDF, mail);
  await R.submitApplication(db(), 'dev-job', person('dev@x.test', '9800000003'), PDF, mail);
});

test('reminder on day 3, final with 24 hours left, then rejected; each once, by email and WhatsApp', async () => {
  const { ref } = await R.submitApplication(db(), 'dev-job', person('late@x.test', '9811100000'), PDF, mail);
  const a = await db()('rec_applications').where({ ref }).first();
  const start = Date.now(); const at = (d: number) => new Date(start + d * DAY);
  sent.length = 0;
  await R.runInterviewReminders(db(), at(1.9), mail);
  assert.deepEqual(sent.filter((x) => x.includes('late@')), [], 'silent for the first 2 days');
  await R.runInterviewReminders(db(), at(2.1), mail);
  await R.runInterviewReminders(db(), at(3), mail);
  assert.deepEqual(sent.filter((x) => x.includes('late@')), ['first:late@x.test'], 'one reminder on day 3');
  await R.runInterviewReminders(db(), at(6.1), mail);
  await R.runInterviewReminders(db(), at(6.5), mail);
  assert.deepEqual(sent.filter((x) => x.includes('late@')), ['first:late@x.test', 'final:late@x.test']);
  const wa = await db()('whatsapp_outbox').where('event_key', 'like', `rec-%-reminder:${a.id}`).select('event_key', 'payload');
  assert.equal(wa.length, 2);
  assert.match(JSON.parse(wa[1].payload).text, /24-hour window/);
  assert.equal(JSON.parse(wa[0].payload).to, '919811100000@s.whatsapp.net');
  await R.runInterviewReminders(db(), at(7.1), mail);
  assert.equal((await db()('rec_applications').where({ id: a.id }).first()).status, 'rejected');
  assert.ok(sent.includes('not_completed:late@x.test'), 'the interview-not-completed email, not the general rejection');
});

test('no reminders once the interview is taken; an old expired link and a half-finished interview are closed; a paused one waits for staff', async () => {
  const { ref } = await R.submitApplication(db(), 'dev-job', person('took@x.test', '9822200000'), PDF, mail);
  const a = await db()('rec_applications').where({ ref }).first();
  await db()('rec_interviews').insert({ application_id: a.id, status: 'submitted', consent_at: new Date(), consent_version: 'v1', seconds_per_question: 60, started_at: new Date() });
  sent.length = 0;
  await R.runInterviewReminders(db(), new Date(Date.now() + 3 * DAY), mail);
  assert.deepEqual(sent.filter((x) => x.includes('took@')), []);

  const old = await R.submitApplication(db(), 'dev-job', person('old@x.test', '9833300000'), PDF, mail);
  await db()('rec_applications').where({ ref: old.ref }).update({ interview_expires_at: new Date(Date.now() - DAY) });
  await R.runInterviewReminders(db(), new Date(), mail);
  assert.equal((await db()('rec_applications').where({ ref: old.ref }).first()).status, 'rejected');
  assert.ok(sent.includes('not_completed:old@x.test'));

  for (const [email, phone, status, want] of [['half@x.test', '9844400000', 'in_progress', 'rejected'], ['held@x.test', '9855500000', 'paused', 'prelim_pending']]) {
    const x = await R.submitApplication(db(), 'dev-job', person(email, phone), PDF, mail);
    const row = await db()('rec_applications').where({ ref: x.ref }).first();
    await db()('rec_interviews').insert({ application_id: row.id, status, consent_at: new Date(), consent_version: 'v1', seconds_per_question: 60, started_at: new Date() });
    await db()('rec_applications').where({ id: row.id }).update({ interview_expires_at: new Date(Date.now() - DAY) });
    await R.runInterviewReminders(db(), new Date(), mail);
    assert.equal((await db()('rec_applications').where({ id: row.id }).first()).status, want, status);
  }
});
