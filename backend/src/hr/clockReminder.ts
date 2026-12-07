// HRMS clock_in_reminder.php: a morning reminder to staff who have not clocked in yet.
// Runs inside the server (no cron URL): working days only, not to people on approved leave, once per person per day.
import cron from 'node-cron';
import type { Knex } from 'knex';
import { createNotification } from '../db';
import { sendEmail } from '../services/emailService';
import { HR_PLACEHOLDER_ROLE } from './schema';
import { getHrSetting, workingDayChecker } from './masters';
import { officeNow } from './attendance';

const WINDOW_MIN = 120;   // a server that starts late still sends, but not after this many minutes past the set time
const mins = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); };

export async function sendClockInReminders(db: Knex, now = officeNow(), mail = !!process.env.GMAIL_USER) {
  const at = (await getHrSetting(db, 'clock_in_reminder'))?.trim();
  if (!at || !/^\d{1,2}:\d{2}/.test(at)) return 0;
  const late = mins(now.time) - mins(at);
  if (late < 0 || late > WINDOW_MIN) return 0;
  if (!(await workingDayChecker(db, now.date, now.date))(now.date)) return 0;

  const clockedIn = db('hr_attendance_punches').where({ date: now.date, entry_type: 'in' }).select('user_id');
  const onLeave = db('hr_leave_requests').where('status', 'approved').where('start_date', '<=', now.date).where('end_date', '>=', now.date).select('user_id');
  const people = await db('users').whereIn('role', ['manager', 'employee']).whereNot('role', HR_PLACEHOLDER_ROLE).whereNull('deactivated_at')
    .whereNotIn('id', clockedIn).whereNotIn('id', onLeave).select('id', 'name', 'email');
  let sent = 0;
  for (const p of people) {
    try { await db('hr_clock_in_reminders').insert({ user_id: p.id, date: now.date }); } catch { continue; }   // another copy already sent it
    await createNotification(p.id, 'Good morning! You have not clocked in yet today. Please clock in from your dashboard.', 'info');
    if (mail && p.email) {
      await sendEmail({ to: [{ email: p.email, name: p.name }], subject: `Reminder: clock in for ${now.date.split('-').reverse().join('-')}`,
        body: `Good morning ${p.name},\n\nThis is a quick reminder to record your clock-in for today in Loop.\nTracking attendance accurately keeps payroll correct and avoids late marks.\n` })
        .catch(() => console.error('[hr] clock-in reminder email failed'));
    }
    sent++;
  }
  return sent;
}

export function startClockInReminder(getDb: () => Knex) {
  cron.schedule('* * * * *', () => { sendClockInReminders(getDb()).catch(() => console.error('[hr] clock-in reminder failed')); });
}
