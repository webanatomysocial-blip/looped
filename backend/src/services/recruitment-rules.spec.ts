/// <reference types="node" />
// Recruitment rules from the audit: rejecting at every stage, new/extended interview links, the three-calendar-month
// reapplication rule with its admin override, India-time deadlines and all-or-nothing candidate deletion.
import os from 'os';
import fs from 'fs';
import path from 'path';
process.env.SQLITE_FILE = ':memory:';
process.env.RECRUITMENT_STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-rules-'));
process.env.RECRUITMENT_EMAILS = 'off';
process.env.RESUME_AI_QUESTIONS = 'on';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initDB, getDB } from '../db';
import * as R from './recruitment';

const admin = { id: 1, role: 'admin', name: 'Admin' } as R.Actor;
const mgr = { id: 2, role: 'manager', name: 'Mgr' } as R.Actor;
const noMail: R.Mailer = { interviewInvite: async () => undefined, scheduled: async () => undefined, cancelled: async () => undefined, selected: async () => undefined, welcome: async () => undefined };
let jobA: any, jobB: any, jobA2: any; let n = 0;
const RESUME = { file: 'r.pdf', name: 'r.pdf', mime: 'application/pdf' };
const person = (email: string, phone = '+91 98765 43210') => ({ name: 'Asha', email, phone, experience_years: 1, current_ctc: '4 LPA', expected_ctc: '6 LPA', interview_mode: 'walkin' });

before(async () => {
  await initDB();
  const d = getDB();
  const job = async (title: string) => { const [id] = await d('rec_jobs').insert({ public_id: `job-${++n}`, title, status: 'published' }); return d('rec_jobs').where({ id }).first(); };
  jobA = await job('Web Developer'); jobB = await job('SEO Specialist');
  jobA2 = await job(' web developer ');   // the same role, posted again as a new opening
});
after(() => { getDB().destroy(); });

const apply = (job: any, email: string, phone?: string) => R.submitApplication(getDB(), job.public_id, person(email, phone), RESUME);
const app = (ref: string) => getDB()('rec_applications').where({ ref }).first();
async function at(ref: string, status: string, extra: object = {}) { await getDB()('rec_applications').where({ ref }).update({ status, ...extra }); return app(ref); }
// Rejected at a given moment (the history row is what the rule reads)
async function rejectedAt(ref: string, when: Date) {
  const a = await at(ref, 'rejected');
  await getDB()('rec_history').insert({ application_id: a.id, action: 'reject', from_status: 'under_review', to_status: 'rejected', actor_id: 1, actor_name: 'Admin', actor_role: 'admin', created_at: when });
  return a;
}

test('an admin can reject at every stage where candidates used to be stuck; a manager cannot; the reason is recorded', async () => {
  for (const status of ['prelim_pending', 'prelim_approved', 'final_scheduled']) {
    const { ref } = await apply(jobB, `stuck-${status}@x.test`, `90000000${n++}`);
    const a = await at(ref, status, status === 'prelim_pending' ? { interview_hash: 'h'.repeat(64), interview_expires_at: new Date(Date.now() - 1000) } : {});
    if (status === 'final_scheduled') await getDB()('rec_schedules').insert({ application_id: a.id, type: 'online', date: '2099-01-01', start_time: '10:00', end_time: '11:00', meeting_url: 'https://m.x/1', status: 'scheduled' });
    await assert.rejects(R.act(getDB(), mgr, a.id, 'reject', 'no'), /Only an admin/);
    await assert.rejects(R.act(getDB(), admin, a.id, 'reject', ''), /reason/);
    if (status === 'final_scheduled') await assert.rejects(R.act(getDB(), mgr, a.id, 'approve'), /Only an admin/, 'the final decision is the admin\'s');
    else await assert.rejects(R.act(getDB(), admin, a.id, 'approve'), /No decision/, 'no approval sneaks in at these stages');
    assert.equal((await R.act(getDB(), admin, a.id, 'reject', 'Did not attend', noMail)).status, 'rejected');
    const after = await app(ref);
    assert.equal(after.status, 'rejected'); assert.equal(after.interview_hash, null, 'an open interview link stops working');
    const h = await getDB()('rec_history').where({ application_id: a.id, to_status: 'rejected' }).first();
    assert.deepEqual([h.from_status, h.actor_role, h.comment], [status, 'admin', 'Did not attend']);
    if (status === 'final_scheduled') assert.equal((await getDB()('rec_schedules').where({ application_id: a.id }).first()).status, 'cancelled');
  }
});

test('interview links: an admin issues a new one (old stops working) or extends the current one; never after submission', async () => {
  const { ref } = await apply(jobB, 'link@x.test', '9111111111');
  const a = await at(ref, 'prelim_pending', { interview_hash: R.sha('old-token-old-token-old'), interview_expires_at: new Date(Date.now() - 86_400_000) });
  await assert.rejects(R.renewInterviewLink(getDB(), mgr, a.id, 'new', noMail), /Only an admin/);
  const r = await R.renewInterviewLink(getDB(), admin, a.id, 'new', noMail);
  assert.match(r.link!, /\/careers\/interview\/[\w-]{40,}$/);
  await assert.rejects(R.byInterviewToken(getDB(), 'old-token-old-token-old'), /not valid/, 'the old link is dead');
  const token = r.link!.split('/').pop()!;
  assert.equal((await R.byInterviewToken(getDB(), token)).id, a.id);
  // Extend keeps the same link and moves the expiry
  await getDB()('rec_applications').where({ id: a.id }).update({ interview_expires_at: new Date(Date.now() + 1000) });
  const e = await R.renewInterviewLink(getDB(), admin, a.id, 'extend', noMail);
  assert.equal(e.link, null); assert.equal((await R.byInterviewToken(getDB(), token)).id, a.id, 'same link still works');
  assert.ok(new Date((await app(ref)).interview_expires_at).getTime() > Date.now() + 86_400_000);
  const acts = (await getDB()('rec_history').where({ application_id: a.id }).orderBy('id')).map((x: any) => `${x.action}:${x.actor_name}`);
  assert.deepEqual(acts.slice(-2), ['interview_link_renewed:Admin', 'interview_link_extended:Admin']);
  // A started interview keeps its questions; a submitted one can't be reopened by a new link
  const live = await getDB()('rec_applications').where({ id: a.id }).first();
  const iv = await R.startInterview(getDB(), live, { accepted: true, version: 'v1' });
  await R.renewInterviewLink(getDB(), admin, a.id, 'new', noMail);
  assert.equal((await getDB()('rec_interviews').where({ application_id: a.id })).length, 1, 'no second interview session');
  assert.equal((await getDB()('rec_interviews').where({ id: iv.id }).first()).current_position, 0);
  await getDB()('rec_interviews').where({ id: iv.id }).update({ status: 'submitted' });
  await assert.rejects(R.renewInterviewLink(getDB(), admin, a.id, 'new', noMail), /already been submitted/);
});

test('three calendar months, not 90 days: month ends clamp, the time of day is kept', () => {
  const d = (s: string) => new Date(s);
  assert.equal(R.addCalendarMonths(d('2026-11-30T10:00:00Z'), 3).toISOString(), '2027-02-28T10:00:00.000Z');
  assert.equal(R.addCalendarMonths(d('2027-11-30T10:00:00Z'), 3).toISOString(), '2028-02-29T10:00:00.000Z', 'leap year');
  assert.equal(R.addCalendarMonths(d('2026-01-31T00:00:00Z'), 3).toISOString(), '2026-04-30T00:00:00.000Z');
  assert.equal(R.addCalendarMonths(d('2026-12-15T23:59:00Z'), 3).toISOString(), '2027-03-15T23:59:00.000Z', 'across a year');
});

test('a rejected candidate cannot apply for the same role for three months (by email in any case, or by phone); other roles are open', async () => {
  const { ref } = await apply(jobA, 'Ravi@Example.com', '+91 90000 11111');
  const rejected = new Date(Date.now() - 30 * 86_400_000);   // a month ago: still inside the three months
  await rejectedAt(ref, rejected);
  const until = R.addCalendarMonths(rejected, 3);
  // The exact boundary: blocked a moment before, free from that moment
  assert.ok(await R.reapplyBlockedUntil(getDB(), jobA, 'ravi@example.com', '', new Date(until.getTime() - 1)));
  assert.equal(await R.reapplyBlockedUntil(getDB(), jobA, 'ravi@example.com', '', until), null);
  const day = until.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  await assert.rejects(apply(jobA, 'RAVI@example.COM', '+91 99999 00000'), new RegExp(`not selected[\\s\\S]*apply for it again from ${day}`), 'same email, other case; the message gives the date');
  await assert.rejects(apply(jobA2, 'someone.else@x.test', '090000-11111'), /apply for it again/, 'same phone, written differently, same role reposted');
  assert.ok(await apply(jobB, 'ravi@example.com', '+91 90000 11111'), 'another role is open right away');
});

test('a withdrawal with no recorded date does not block; a reopened application no longer counts', async () => {
  const { ref } = await apply(jobA, 'withdrew@x.test', '9222222222');
  await at(ref, 'withdrawn');
  assert.equal(await R.reapplyBlockedUntil(getDB(), jobA, 'withdrew@x.test', '9222222222'), null);
  assert.ok(await apply(jobA, 'withdrew@x.test', '9222222222'), 'same job again after withdrawing');
  const { ref: r2 } = await apply(jobA, 'reopened@x.test', '9333333333');
  await rejectedAt(r2, new Date());
  await at(r2, 'under_review');   // reopened by an admin
  assert.equal(await R.reapplyBlockedUntil(getDB(), jobA, 'reopened@x.test', ''), null);
});

test('only an admin may let a rejected candidate reapply early; it needs a reason and is recorded', async () => {
  const { ref } = await apply(jobA, 'override@x.test', '9444444444');
  const a = await rejectedAt(ref, new Date());
  await assert.rejects(apply(jobA, 'override@x.test', '9444444444'), /apply for it again/);
  await assert.rejects(R.allowReapply(getDB(), mgr, a.id, 'please'), /Only an admin/);
  await assert.rejects(R.allowReapply(getDB(), admin, a.id, ' '), /reason/);
  await R.allowReapply(getDB(), admin, a.id, 'Strong portfolio received');
  const h = await getDB()('rec_history').where({ application_id: a.id, action: 'reapply_allowed' }).first();
  assert.equal(h.actor_role, 'admin'); assert.equal(h.comment, 'Strong portfolio received'); assert.ok(h.override);
  assert.ok(await apply(jobA, 'override@x.test', '9444444444'), 'allowed now');
});

test('two applications sent at the same moment for the same job: only one is accepted', async () => {
  const results = await Promise.allSettled([apply(jobB, 'twice@x.test', '9555555555'), apply(jobB, 'twice@x.test', '9555555555'), apply(jobB, 'Twice@X.test', '9555555555')]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await getDB()('rec_applications').where({ job_id: jobB.id, email: 'twice@x.test' })).length, 1);
});

test('job deadlines follow the India calendar, not UTC', async () => {
  assert.equal(R.todayIST(new Date('2026-11-19T18:29:00Z')), '2026-11-19', '23:59 in India: still the 19th');
  assert.equal(R.todayIST(new Date('2026-11-19T18:31:00Z')), '2026-11-20', '00:01 in India: already the 20th (UTC still says the 19th)');
  const [id] = await getDB()('rec_jobs').insert({ public_id: 'closed-yesterday', title: 'Closed', status: 'published', deadline: '2000-01-01' });
  await assert.rejects(R.submitApplication(getDB(), 'closed-yesterday', person('late@x.test'), RESUME), /not open/);
  void id;
});

test('deleting a candidate removes the files and keeps the record and its history', async () => {
  const { ref } = await apply(jobB, 'delete@x.test', '9666666666');
  const a = await app(ref);
  fs.writeFileSync(path.join(R.resumeDir(), a.resume_file), 'resume');
  await R.deleteCandidate(getDB(), a.id);
  const kept = await app(ref);
  assert.ok(kept && kept.data_deleted_at, 'record kept and marked');
  assert.ok(!fs.existsSync(path.join(R.resumeDir(), a.resume_file)), 'resume removed');
  assert.ok(await getDB()('rec_history').where({ application_id: a.id, action: 'data_deleted' }).first(), 'logged');
});

test('media links are never signed without the server secret', () => {
  const saved = process.env.JWT_SECRET;
  delete process.env.JWT_SECRET;
  try {
    assert.throws(() => R.signMedia('resume', 1, 0), /not configured/);
    assert.equal(R.checkMedia('resume', 1, 0, Date.now() / 1000 + 60, 'x'), false);
  } finally { if (saved) process.env.JWT_SECRET = saved; }
});

test('storage per applicant is measured from disk; only an admin can delete the files of several applicants at once', async () => {
  const mk = async (email: string, phone: string) => { const { ref } = await apply(jobB, email, phone); const a = await app(ref); fs.writeFileSync(path.join(R.resumeDir(), a.resume_file), Buffer.alloc(2048)); return a; };
  const a1 = await mk('bulk1@x.test', '9777777771'); const a2 = await mk('bulk2@x.test', '9777777772'); const keep = await mk('keep@x.test', '9777777773');
  const iv = await R.startInterview(getDB(), await at(a1.ref, 'prelim_pending', { interview_expires_at: new Date(Date.now() + 86_400_000) }), { accepted: true, version: 'v1' });
  fs.mkdirSync(path.join(R.storageDir(), 'recordings', String(iv.id), 'segment-0'), { recursive: true });
  fs.writeFileSync(path.join(R.storageDir(), 'recordings', String(iv.id), 'segment-0', '000000.part'), Buffer.alloc(5000));
  const sizes = await R.storageBytes(getDB(), [a1, a2]);
  assert.equal(sizes.get(a1.id), 2048 + 5000, 'resume + recording');
  assert.equal(sizes.get(a2.id), 2048);
  await assert.rejects(R.deleteCandidates(getDB(), mgr, [a1.id]), /Only an admin/);
  await assert.rejects(R.deleteCandidates(getDB(), admin, []), /at least one/);
  const r = await R.deleteCandidates(getDB(), admin, [a1.id, a2.id, a1.id]);
  assert.deepEqual([r.deleted, r.freed_bytes, r.failed], [2, 2048 + 5000 + 2048, []]);
  assert.ok((await app(a1.ref)).data_deleted_at && (await app(a2.ref)).data_deleted_at, 'records kept, marked');
  assert.ok(!fs.existsSync(path.join(R.storageDir(), 'recordings', String(iv.id))), 'recording files gone');
  assert.ok(await app(keep.ref), 'others untouched');
});

test('once: openings and questions that pointed at Loop departments move to careers roles; Loop departments untouched', async () => {
  const d = getDB();
  const [cat] = await d('employee_categories').insert({ name: 'Legacy Role' });
  const loop = Number((await d('employee_categories').count({ n: '*' }).first() as any).n);
  const [job] = await d('rec_jobs').insert({ public_id: 'legacy-job', title: 'Legacy', status: 'draft', category_id: cat });
  const [q] = await d('rec_questions').insert({ category: 'General', text: 'Legacy question?', active: true, department_id: cat });
  await d('rec_settings').where({ name: 'roles_separated' }).del();
  await R.ensureRecruitmentSchema(d);
  const role = await d('rec_roles').where({ name: 'Legacy Role' }).first();
  assert.ok(role, 'a careers role of the same name');
  const j = await d('rec_jobs').where({ id: job }).first();
  assert.equal(Number(j.role_id), Number(role.id)); assert.equal(j.category_id, null, 'no link to the Loop department any more');
  assert.equal(Number((await d('rec_questions').where({ id: q }).first()).department_id), Number(role.id));
  assert.equal(Number((await d('employee_categories').count({ n: '*' }).first() as any).n), loop, 'Loop departments unchanged');
  await R.ensureRecruitmentSchema(d);
  assert.equal((await d('rec_roles').where({ name: 'Legacy Role' })).length, 1, 'runs once');
});

test('a candidate who confirmed WhatsApp and writes to the bot is pointed to email once; anyone else is unchanged', async () => {
  const { candidateReply, CANDIDATE_EMAIL } = await import('../assistant/whatsapp/handler');
  const { ref } = await apply(jobB, 'wa@x.test', '9888888888');
  const a = await app(ref);
  const msg = { senderId: 'lid:123456789', senderPhoneId: '+919888888888', conversationId: '123456789@lid' };
  assert.equal(await candidateReply(getDB(), msg, 1000), undefined, 'not confirmed yet: usual handling');
  await getDB()('rec_applications').where({ id: a.id }).update({ whatsapp: '919888888888', whatsapp_confirmed_at: new Date() });
  const r = await candidateReply(getDB(), msg, 2000);
  assert.ok(r && r.includes(CANDIDATE_EMAIL) && r.includes(ref) && r.startsWith('Hi Asha'), String(r));
  assert.equal(await candidateReply(getDB(), msg, 3000), null, 'quiet after telling once');
  assert.ok(await candidateReply(getDB(), msg, 2000 + 6 * 3600_000 + 1), 'told again after 6 hours');
  // Recognised by the chat's phone address too
  assert.ok(await candidateReply(getDB(), { senderId: 'opaque:x', conversationId: '919888888888@s.whatsapp.net' }, 99 * 3600_000));
  assert.equal(await candidateReply(getDB(), { senderId: '+919000011111', conversationId: '919000011111@s.whatsapp.net' }, 5000), undefined, 'unknown number: unchanged (silent)');
});

test('interview questions: 2 from the bank + 2–3 from the resume; any problem falls back to the full question bank', async () => {
  const { approveConsent } = await import('./interviewConsent'); const boss = { id: 1, role: 'admin', name: 'Boss' } as R.Actor;
  await approveConsent(getDB(), boss, 'v2');
  const bank = (await R.roleQuestions(getDB(), null)).length;
  const start = async (email: string, phone: string, ask: R.ResumeAsker) => {
    const { ref } = await apply(jobB, email, phone);
    const iv = await R.startInterview(getDB(), await at(ref, 'prelim_pending', { interview_expires_at: new Date(Date.now() + 86_400_000) }), { accepted: true, version: 'v2', ai_resume: true }, Math.random, ask);
    const qs = await getDB()('rec_interview_questions').where({ interview_id: iv.id }).orderBy('position');
    const ev = await getDB()('rec_events').where({ interview_id: iv.id, type: 'interview_started' }).first();
    return { qs, detail: String(ev.detail) };
  };
  const good = await start('ai1@x.test', '9666666661', async (_f, _m, _n, job) => [`At Acme, how did you speed up the ${job} dashboard?`, 'Walk us through the billing project you led and its result.', 'What did you change in the checkout flow at Zeta, and why?']);
  assert.equal(good.qs.length, 5);
  assert.ok(good.qs.slice(0, 2).every((q: any) => q.question_id != null), 'first two from the bank');
  assert.ok(good.qs.slice(2).every((q: any) => q.question_id == null && q.category === 'From your resume'));
  assert.match(good.detail, /2 from the question bank \+ 3 from the resume/);

  for (const [i, ask] of ([
    async () => { throw new Error('AI timed out'); },
    async () => ['Only one question about your Acme work?'],
  ] as R.ResumeAsker[]).entries()) {
    const r = await start(`ai-fb${i}@x.test`, `966666667${i}`, ask);
    assert.equal(r.qs.length, bank, 'falls back to the full question bank');
    assert.ok(r.qs.every((q: any) => q.question_id != null));
    assert.match(r.detail, /full question bank \(resume questions unavailable/);
  }
  // No AI configured (the default asker in tests): the full bank, never an error for the candidate
  const { ref } = await apply(jobB, 'ai-none@x.test', '9666666680');
  const iv = await R.startInterview(getDB(), await at(ref, 'prelim_pending', { interview_expires_at: new Date(Date.now() + 86_400_000) }), { accepted: true, version: 'v2', ai_resume: true });
  await approveConsent(getDB(), boss, 'v1');
  assert.equal(Number((await getDB()('rec_interview_questions').where({ interview_id: iv.id }).count({ n: '*' }).first() as any).n), bank);
});

test('resume questions: the AI answer is checked (JSON, 2–3 usable questions) and a thin resume is refused', async () => {
  const { questionsFromResume } = await import('./resumeQuestions');
  const text = 'Software engineer at Acme Corp 2021–2024. Built the billing service in Node.js and cut invoice errors by 40%. '.repeat(4);
  const ai = (reply: string) => ({ name: 'mock', complete: async () => ({ text: reply, model: 'm', usage: { inputTokens: 0, outputTokens: 0 } }) });
  assert.deepEqual(await questionsFromResume(text, 'Dev', ai(JSON.stringify({ questions: ['How did you build the billing service at Acme?', 'How did you measure the 40% drop in invoice errors?', 'x'] }))),
    ['How did you build the billing service at Acme?', 'How did you measure the 40% drop in invoice errors?'], 'too-short entries dropped');
  await assert.rejects(questionsFromResume(text, 'Dev', ai('not json')), /not JSON/);
  await assert.rejects(questionsFromResume(text, 'Dev', ai('{"questions": ["Tell me about Acme billing work please?"]}')), /fewer than 2/);
  await assert.rejects(questionsFromResume('short', 'Dev', ai('{}')), /too little/);
});

test('video evaluators: only assigned staff see the candidate and rate it; the rating lands in the evaluations', async () => {
  const V = await import('./videoEvaluators');
  const d = getDB();
  await V.ensureVideoEvaluatorSchema(d);
  const [ev] = await d('users').insert({ name: 'Eva Evaluator', email: 'eva@x.test', password_hash: 'x', role: 'employee' });
  const [other] = await d('users').insert({ name: 'Other', email: 'other@x.test', password_hash: 'x', role: 'employee' });
  const eva = { id: Number(ev), role: 'employee', name: 'Eva Evaluator' } as R.Actor;
  const { ref } = await apply(jobA, 'video-eval@x.test', '9555555555');
  const a = await app(ref);
  await assert.rejects(V.setEvaluators(d, eva, a.id, [ev]), /Only admins and managers/);
  await assert.rejects(V.setEvaluators(d, mgr, a.id, [999999]), /active staff/);
  assert.deepEqual((await V.setEvaluators(d, mgr, a.id, [ev])).map((u: any) => u.name), ['Eva Evaluator']);
  assert.ok(await d('notifications').where({ user_id: ev }).first(), 'evaluator notified');
  assert.equal((await V.myVideoReviews(d, eva)).length, 1);
  assert.equal((await V.myVideoReviews(d, { id: Number(other), role: 'employee', name: 'Other' })).length, 0);
  await assert.rejects(V.submitVideoEvaluation(d, { id: Number(other), role: 'employee', name: 'Other' }, a.id, { overall: 4, comments: 'x' }), /not found/);
  await assert.rejects(V.submitVideoEvaluation(d, eva, a.id, { overall: 9, comments: 'ok' }), /1 to 5/);
  await V.submitVideoEvaluation(d, eva, a.id, { overall: 4, comments: 'Clear answers' });
  const e = await d('rec_evaluations').where({ application_id: a.id, reviewer_id: ev }).first();
  assert.equal(e.overall, 4); assert.equal(e.comments, 'Clear answers');
  await V.setEvaluators(d, admin, a.id, []);
  assert.equal((await V.myVideoReviews(d, eva)).length, 0, 'removed evaluators lose access');
});

test('evaluator notices: a private WhatsApp on assignment, one private reminder after a working day once the recording is in', async () => {
  const N = await import('./assignmentNotices');
  const V = await import('./videoEvaluators');
  const d = getDB();
  await N.ensureOutboxSchema(d);
  const [u] = await d('users').insert({ name: 'Ravi Rater', email: 'ravi@x.test', password_hash: 'x', role: 'employee' });
  await d('assistant_identities').insert({ user_id: u, channel: 'whatsapp', external_sender_id: '+919812345678', status: 'active', active_sender_key: 'whatsapp:+919812345678', active_user_key: `${u}:whatsapp`, linked_via: 'admin', verified_at: new Date() });
  const { ref } = await apply(jobA, 'eval-remind@x.test', '9444444444');
  const a = await app(ref);
  await V.setEvaluators(d, mgr, a.id, [u]);
  const mon10 = new Date('2030-11-25T10:00:00+05:30');   // a Monday
  await d('rec_video_evaluators').where({ application_id: a.id }).update({ created_at: mon10 });
  await d('rec_interviews').insert({ application_id: a.id, status: 'submitted', consent_at: mon10, consent_version: 'v1', seconds_per_question: 120, started_at: mon10, submitted_at: mon10, segments: '[]' });
  const keys = async () => (await d('whatsapp_outbox').where('event_key', 'like', `veval:%:${a.id}:${u}`).pluck('event_key')).sort();
  await N.enqueueEvaluatorNotices(d, new Date('2030-11-25T11:00:00+05:30'));
  const linked = !!(await d('assistant_identities').where({ user_id: u }).first().catch(() => null));
  assert.ok(linked, 'test evaluator has WhatsApp linked');
  const want = (k: string[]) => k;
  assert.deepEqual(await keys(), want([`veval:0:${a.id}:${u}`]), 'assignment message only');
  await N.enqueueEvaluatorNotices(d, new Date('2030-11-25T18:00:00+05:30'));   // 8 working hours: not yet
  assert.deepEqual(await keys(), want([`veval:0:${a.id}:${u}`]));
  await N.enqueueEvaluatorNotices(d, new Date('2030-11-25T23:00:00+05:30'));   // night: nothing
  assert.deepEqual(await keys(), want([`veval:0:${a.id}:${u}`]));
  await N.enqueueEvaluatorNotices(d, new Date('2030-11-26T11:30:00+05:30'));   // one working day
  assert.deepEqual(await keys(), want([`veval:0:${a.id}:${u}`, `veval:1:${a.id}:${u}`]), 'one private reminder');
  assert.ok(!(await d('notifications').where({ user_id: u }).where('message', 'like', 'Reminder%').first()), 'no Loop reminder');
  const sent = await d('whatsapp_outbox').where('event_key', 'like', `veval:%:${a.id}:${u}`);
  assert.ok(sent.every((x: any) => JSON.parse(x.payload).to), 'private chats only');
  await V.submitVideoEvaluation(d, { id: Number(u), role: 'employee', name: 'Ravi Rater' } as R.Actor, a.id, { overall: 3, comments: 'ok' });
  const before = (await keys()).length;
  await N.enqueueEvaluatorNotices(d, new Date('2030-11-28T12:00:00+05:30'));
  assert.equal((await keys()).length, before, 'nothing after rating');
});

test('outcome emails: the hiring leads are copied on a shortlisting, never on a rejection', async () => {
  assert.ok(R.RECRUITMENT_CC.length > 0);
  const a = { name: 'Asha', email: 'asha@x.test', ref: 'LP-1' }; const out: string[] = []; const real = console.log;
  process.env.RECRUITMENT_EMAILS = 'log'; console.log = (x: any) => { out.push(String(x)); };
  try { await R.defaultMailer.rejected!(a, 'Dev'); await R.defaultMailer.interviewNotCompleted!(a, 'Dev'); await R.defaultMailer.selected(a, 'Dev'); }
  finally { console.log = real; process.env.RECRUITMENT_EMAILS = 'off'; }
  const cc = out.map((x) => /^Cc: (.*)$/m.exec(x)![1]);
  assert.deepEqual(cc, ['', '', R.RECRUITMENT_CC.join(', ')]); assert.ok(out.every((x) => x.includes('asha@x.test')), 'the candidate still gets theirs');
});
