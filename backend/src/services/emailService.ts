import nodemailer from 'nodemailer';

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_APP_PASSWORD,
  },
});

// Every email, recruitment included, goes from the Gmail account (GMAIL_USER)
export const recruitmentMailReady = () => !!process.env.GMAIL_USER;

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
  const fromName = opts.fromName || (opts.recruitment ? process.env.RECRUITMENT_FROM_NAME || 'Webanatomy Careers' : process.env.MAIL_FROM_NAME || 'Loooped');
  await transporter.sendMail({
    from: `"${fromName}" <${process.env.GMAIL_USER}>`,
    to: toList,
    cc: opts.cc?.length ? opts.cc.join(', ') : undefined,
    subject: opts.subject,
    text: opts.body,
    html: opts.html ?? `<div style="font-family:sans-serif;font-size:14px;line-height:1.6;color:#1a1a1a;">${opts.body.replace(/\n/g, '<br>')}</div>`,
    attachments: opts.attachments,
  });
}
