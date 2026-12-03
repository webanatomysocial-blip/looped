// "Thank you for applying" emails (sent after the video interview, with the private tracking link) that didn't arrive.
//
//   node dist/scripts/resendWelcome.js                      lists candidates who finished their interview in the last 24 hours
//   node dist/scripts/resendWelcome.js 48                   ... in the last 48 hours
//   node dist/scripts/resendWelcome.js --apply LP-AAA LP-BBB   sends the email again to those references only
//
// The tracking link is stored scrambled, so a resend makes a NEW link: the earlier one (also sent on WhatsApp) stops working.
import dotenv from 'dotenv';
dotenv.config();
import { initDB, getDB } from '../db';
import { defaultMailer, log, sha, newToken } from '../services/recruitment';

async function main() {
  await initDB();
  const db = getDB();
  const site = (process.env.PUBLIC_APP_URL || process.env.FRONTEND_URL || 'https://looped.in').replace(/\/$/, '');
  const at = process.argv.indexOf('--apply');
  if (at < 0) {
    const hours = Number(process.argv[2]) || 24;
    const rows = await db('rec_applications as a').leftJoin('rec_jobs as j', 'j.id', 'a.job_id')
      .where('a.whatsapp_confirmed_at', '>=', new Date(Date.now() - hours * 3600_000)).orderBy('a.whatsapp_confirmed_at')
      .select('a.id', 'a.ref', 'a.email', 'a.whatsapp_confirmed_at', 'j.title');
    console.log(`${rows.length} candidates finished their video interview in the last ${hours} hours (oldest first):\n`);
    for (const r of rows) {
      const m = await db('rec_history').where({ application_id: r.id, action: 'email' }).where('comment', 'like', 'Welcome email%').orderBy('id', 'desc').first('comment');
      const when = new Date(r.whatsapp_confirmed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
      console.log(`${r.ref}  ${when}  ${r.title ?? '?'}  ${r.email}  welcome email: ${m?.comment?.replace(/^Welcome email /, '') ?? 'not recorded (before this check existed)'}`);
    }
    console.log('\nNothing sent. To resend: node dist/scripts/resendWelcome.js --apply <ref> <ref> ...');
    process.exit(0);
  }
  const refs = process.argv.slice(at + 1).map((r) => r.trim().toUpperCase()).filter(Boolean);
  if (!refs.length) { console.log('Give the references to resend, e.g. --apply LP-AB12CD34EF'); process.exit(1); }
  for (const ref of refs) {
    const a = await db('rec_applications').where({ ref }).first();
    if (!a) { console.log(`${ref}: not found`); continue; }
    if (!a.whatsapp_confirmed_at) { console.log(`${ref}: hasn't finished the video interview yet, skipped`); continue; }
    const job = await db('rec_jobs').where({ id: a.job_id }).first('title');
    const token = newToken();
    await db('rec_applications').where({ id: a.id }).update({ access_hash: sha(token), updated_at: new Date() });
    const sent = await defaultMailer.welcome(a, job?.title ?? 'the role', `${site}/careers/track/${token}`);
    await log(db, { application_id: a.id, action: 'email', actor: { id: 0, name: 'System', role: 'admin' } as any, comment: `Welcome email ${sent} (resent with a new tracking link)` });
    console.log(`${ref}: ${sent}`);
  }
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
