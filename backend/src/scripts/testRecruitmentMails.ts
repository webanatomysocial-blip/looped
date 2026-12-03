// Sends one sample of every candidate email to a test inbox, to check the mail setup. No candidate, no CC, no database.
//
//   node dist/scripts/testRecruitmentMails.js you@example.com
process.env.RECRUITMENT_CC = '';   // samples never copy the hiring leads (read when recruitment.ts loads, so set first)
import dotenv from 'dotenv';
dotenv.config();

async function main() {
  const to = process.argv[2];
  if (!to || !to.includes('@')) { console.log('Usage: node dist/scripts/testRecruitmentMails.js you@example.com'); process.exit(1); }
  const { defaultMailer: m } = await import('../services/recruitment');
  const a = { name: 'Test Candidate', email: to, ref: 'LP-TEST' };
  const job = 'Sample Role (test email)';
  const day = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
  const s = { type: 'online', date: day, start_time: '11:00', end_time: '11:30', meeting_url: 'https://meet.google.com/test', instructions: 'This is a test email.', contact: '', address: '', location: '' };
  const samples: [string, () => Promise<any>][] = [
    ['Application received', () => m.welcome(a, job, 'https://looped.in/careers')],
    ['Video interview invite', () => m.interviewInvite(a, job, 'test-token', new Date(Date.now() + 3 * 86400_000))],
    ['Final interview scheduled', () => m.scheduled(a, job, s, false)],
    ['Final interview rescheduled', () => m.scheduled(a, job, { ...s, old: { date: day, start_time: '10:00' } }, true)],
    ['Interview cancelled', () => m.cancelled(a, job, 'this is a test')],
    ['Shortlisted', () => m.selected(a, job)],
    ['Rejected', () => m.rejected!(a, job)],
  ];
  let failed = 0;
  for (const [name, send] of samples) {
    const res = String(await send().catch((e: any) => `FAILED (${e?.message ?? e})`));
    if (!/^sent to /.test(res)) failed++;
    console.log(`${/^sent to /.test(res) ? 'OK    ' : 'NOT OK'}  ${name}: ${res}`);
  }
  console.log(failed ? `\n${failed} of ${samples.length} not sent: the mail setup needs fixing.` : `\nAll ${samples.length} sent. Check ${to} (and its spam folder).`);
  process.exit(failed ? 1 : 0);
}
main();
