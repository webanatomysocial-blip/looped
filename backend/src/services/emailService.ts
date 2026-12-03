import nodemailer from 'nodemailer';

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_APP_PASSWORD,
  },
});

// Recruitment emails go from their own mailbox (e.g. careers@webanatomy.in on Hostinger) when it is set up; otherwise from Gmail
const careersUser = process.env.RECRUITMENT_SMTP_USER;
const careers = careersUser ? nodemailer.createTransport({
  host: process.env.RECRUITMENT_SMTP_HOST || 'smtp.hostinger.com',
  port: Number(process.env.RECRUITMENT_SMTP_PORT || 465),
  secure: Number(process.env.RECRUITMENT_SMTP_PORT || 465) === 465,
  auth: { user: careersUser, pass: process.env.RECRUITMENT_SMTP_PASSWORD },
}) : null;
export const recruitmentMailReady = () => !!(careers || process.env.GMAIL_USER);

export async function sendEmail(opts: {
  to: { email: string; name: string }[];
  cc?: string[];
  subject: string;
  body: string;
  html?: string;
  fromName?: string;
  attachments?: { filename: string; path: string }[];
  recruitment?: boolean;
}): Promise<void> {
  const toList = opts.to.map((r) => `"${r.name}" <${r.email}>`).join(', ');
  const viaCareers = opts.recruitment && careers;
  const fromName = opts.fromName || (opts.recruitment ? process.env.RECRUITMENT_FROM_NAME || 'Webanatomy Careers' : process.env.MAIL_FROM_NAME || 'Loooped');
  const mail = (via: boolean) => ({
    from: `"${fromName}" <${via ? careersUser : process.env.GMAIL_USER}>`,
    to: toList,
    cc: opts.cc?.length ? opts.cc.join(', ') : undefined,
    // A copy of every candidate email lands in the careers inbox (sending through SMTP never fills its Sent folder)
    bcc: via ? careersUser : undefined,
    replyTo: via || !opts.recruitment || !careersUser ? undefined : careersUser,
    subject: opts.subject,
    text: opts.body,
    html: opts.html ?? `<div style="font-family:sans-serif;font-size:14px;line-height:1.6;color:#1a1a1a;">${opts.body.replace(/\n/g, '<br>')}</div>`,
    attachments: opts.attachments,
  });
  if (!viaCareers) { await transporter.sendMail(mail(false)); return; }
  try { await careers.sendMail(mail(true)); }
  catch (e: any) {
    // The careers mailbox hit its sending limit: send from Gmail instead (replies still go to careers@) rather than lose the email
    if (!/ratelimit|rate limit|quota|too many|\b4\d\d\b/i.test(String(e?.message ?? e)) || !process.env.GMAIL_USER) throw e;
    console.warn(`[email] careers mailbox limit reached, sent "${opts.subject}" from Gmail instead`);
    await transporter.sendMail(mail(false));
  }
}
