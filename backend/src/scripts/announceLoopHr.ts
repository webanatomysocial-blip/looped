// One-time group announcement: HR moves from HRMS to Loop. Queues one message in the WhatsApp outbox (sent by the
// running app), tagging every active Loop user with a linked WhatsApp. Safe to run twice: the event key is fixed.
//   node dist/scripts/announceLoopHr.js            preview only
//   node dist/scripts/announceLoopHr.js --send     queue it
import { initDB, getDB } from '../db';
import { jidForIdentity, mentionTag } from '../services/assignmentNotices';

export const ANNOUNCEMENT = [
  '📢 *HR is now on Loop*',
  'From today, Loop is our one place for everything HR. HRMS is retired, so please don\'t use it any more.',
  '⚠️ *NOTE: Please clock out in Loop today.*',
  '*Use Loop for:*',
  '• Clock in and clock out (on your dashboard), by 9:15 am',
  '• Leave and WFH requests, and your leave balance',
  '• Attendance and corrections',
  '• Holidays',
  '• Payslips and salary',
  '• Expenses, documents and the HR help desk',
  'All your HRMS history (attendance, leave, payslips) is already in Loop. If something looks wrong, raise it on the HR desk in Loop.',
  'Every working day at 9:16 am the morning report here will show who clocked in on time and who was late.',
  '⚠️ *NOTE: please clock out in Loop today.*',
].join('\n');

async function main() {
  await initDB();
  const db = getDB();
  const users = await db('users as u').join('assistant_identities as i', 'i.user_id', 'u.id')
    .whereNull('u.deactivated_at').whereIn('u.role', ['admin', 'manager', 'employee']).where({ 'i.status': 'active', 'i.channel': 'whatsapp' })
    .orderBy('u.name').select('u.name', 'i.external_sender_id');
  const tagged = users.map((u: any) => ({ jid: jidForIdentity(String(u.external_sender_id)), name: String(u.name) })).filter((t): t is { jid: string; name: string } => !!t.jid);
  const text = `${ANNOUNCEMENT}\n\n${tagged.map((t) => mentionTag(t.jid, t.name)).join(' ')}`;
  console.log(text, `\n\n(${tagged.length} people tagged)`);
  if (process.argv.includes('--send')) {
    const key = 'announcement:loop-hr-go-live';
    if (await db('whatsapp_outbox').where({ event_key: key }).first('id')) console.log('Already queued earlier: not sent again.');
    else {
      await db('whatsapp_outbox').insert({ event_key: key, kind: 'announcement', task_id: 0, payload: JSON.stringify({ text, mentions: tagged.map((t) => t.jid), tags: tagged }), status: 'pending', attempts: 0, next_attempt_at: new Date() });
      console.log('Queued: the app sends it to the group within a minute.');
    }
  } else console.log('Preview only. Add --send to post it.');
  await db.destroy();
}
main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
