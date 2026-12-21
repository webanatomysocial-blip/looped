// Rejected candidates who never received their rejection email: lists them, and with --apply sends it once.
//
//   node dist/scripts/resendRejections.js            dry run: lists every rejected candidate and what happened to their email
//   node dist/scripts/resendRejections.js --apply    sends the rejection email to the ones marked "will send"
//
// "Sent" means the history has a "Rejection email sent to ..." entry. Every attempt (sent or failed) is recorded again.
import dotenv from 'dotenv';
dotenv.config();
import { Knex } from 'knex';
import { initDB, getDB } from '../db';
import { defaultMailer, log } from '../services/recruitment';

export async function rejectionsToSend(db: Knex) {
  const apps = await db('rec_applications as a').leftJoin('rec_jobs as j', 'j.id', 'a.job_id')
    .where('a.status', 'rejected').orderBy('a.id').select('a.*', 'j.title as job_title');
  const out = [];
  for (const a of apps) {
    const mails = await db('rec_history').where({ application_id: a.id, action: 'email' }).where('comment', 'like', 'Rejection email%').orderBy('id', 'desc').select('comment');
    const sent = mails.some((m: any) => /^Rejection email sent to /.test(m.comment));
    // Took the video interview (or was invited to it) / reached the final interview
    const steps = (await db('rec_history').where({ application_id: a.id }).select('to_status')).map((h: any) => h.to_status);
    const interviewed = !!(await db('rec_interviews').where({ application_id: a.id }).first('id')) || steps.includes('prelim_pending');
    const final = steps.some((s: string) => s && s.startsWith('final'));
    const failures = mails.filter((m: any) => /^Rejection email FAILED/.test(m.comment)).length;
    out.push({ a, sent, last: mails[0]?.comment ?? 'no email attempt recorded', interviewed, final, failures });
  }
  return out;
}

const sendOne = async (db: Knex, a: any) => {
  // Closed because the video interview was not completed: that email, not the general rejection
  const expired = await db('rec_history').where({ application_id: a.id, to_status: 'rejected', comment: 'Video interview not taken within the time allowed' }).first('id');
  const res = await (expired ? defaultMailer.interviewNotCompleted! : defaultMailer.rejected!)(a, a.job_title ?? 'the role');
  await log(db, { application_id: a.id, action: 'email', actor: { id: 0, name: 'System', role: 'admin' } as any, comment: `Rejection email ${res}` });
  return res;
};

// Runs hourly on the server: a rejection email that FAILED (e.g. Gmail refused the login) is tried again, up to 5 times.
// Ones never attempted, or not sent because email is switched off, are left alone.
export async function retryFailedRejections(db: Knex) {
  for (const r of await rejectionsToSend(db)) {
    if (r.sent || !/^Rejection email FAILED/.test(r.last) || r.failures >= 5) continue;
    console.log(`[recruitment] retrying rejection email #${r.a.id}: ${await sendOne(db, r.a)}`);
  }
}

async function main() {
  const apply = process.argv.includes('--apply');
  await initDB();
  const db = getDB();
  const rows = await rejectionsToSend(db);
  const todo = rows.filter((r) => !r.sent);
  console.log(`${rows.length} rejected candidates, ${rows.length - todo.length} already emailed, ${todo.length} not.\n`);
  for (const r of rows) console.log(`${r.sent ? 'ok       ' : 'will send'}  #${r.a.id} ${r.a.ref}  ${r.a.job_title ?? '?'}  ${r.final ? '[final interview]' : r.interviewed ? '[video interview]' : ''}  last: ${r.last}`);
  if (!apply) { console.log(`\nDry run: nothing sent. Run again with --apply to email the ${todo.length} marked "will send".`); process.exit(0); }
  for (const r of todo) {
    const res = await sendOne(db, r.a);
    console.log(`#${r.a.id} ${r.a.ref}: ${res}`);
  }
  process.exit(0);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
