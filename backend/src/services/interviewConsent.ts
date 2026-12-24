// The consent notices candidates accept before the video interview. Each interview stores the version it was accepted
// under. A published text is never edited: a change is a new version, shown only after an admin approves it.
import type { Knex } from 'knex';
import { ServiceError } from './access';
import { getSettings, Actor } from './recruitment';

type Notice = {
  text: string;      // paragraphs separated by an empty line; "# " starts a heading
  label: string;     // the required checkbox: recording
  ai: string | null; // the outside provider this notice names
  choices?: { resume: string; evaluation: string };   // optional checkboxes; the interview goes ahead without them
};

export const NOTICES: Record<string, Notice> = {
  v1: {
    text: 'This interview is recorded (video and audio) from the moment you start until you submit. The recording, your answers and '
      + 'interview activity (such as leaving the interview tab or exiting fullscreen) are stored securely and are seen only by our recruitment team '
      + 'for evaluating your application. They are deleted after the retention period. Activity indicators are reviewed by people and are never used '
      + 'to reject a candidate automatically.',
    label: 'I have read this and I agree to the recording of my interview.',
    ai: null,
  },
  v2: {
    text: [
      'This interview is recorded (video and audio) from the moment you start until you submit. The recording, your answers and interview activity (such as leaving the interview tab or exiting fullscreen) are stored securely and are seen by our recruitment team for evaluating your application. They are deleted after the retention period. Activity indicators are reviewed by people and are never used to reject a candidate automatically.',
      '# Use of AI in the recruitment process',
      'We use AI technology provided by OpenAI to assist our recruitment team.',
      '# Resume and interview preparation',
      'With your permission, relevant text from your resume may be shared with OpenAI to help generate interview questions based on your experience and the position.',
      '# Interview transcription and evaluation',
      'After your interview, our system converts your recorded spoken answers into text. If you separately agree to AI-assisted evaluation, the interview questions, your transcribed answers and relevant evaluation criteria may be shared with OpenAI.',
      'The AI may generate preliminary scores, observations and suggestions about the content of your answers.',
      'Your original interview audio and video recordings are not sent to OpenAI for this evaluation.',
      'We take steps to remove identifying information before sharing text, although complete removal of personal information cannot be guaranteed.',
      'OpenAI may process or retain submitted information according to the applicable service and data-retention settings.',
      '# Human decision-making',
      'AI-generated results are used only to assist our recruitment team. Human reviewers assess your interview and make all recruitment decisions. AI does not independently approve or reject candidates.',
      '# Your choice',
      'Participation in AI-assisted evaluation is optional. You can complete your interview and receive human review even if you decline AI-assisted evaluation.',
    ].join('\n\n'),
    label: 'I have read this and I agree to the recording of my interview.',
    ai: 'openai',
    choices: {
      resume: 'Optional: relevant text from my resume may be shared with OpenAI to help generate my interview questions.',
      evaluation: 'Optional: I agree to AI-assisted evaluation. My interview questions and transcribed answers may be shared with OpenAI.',
    },
  },
};

export const noticeFor = (version: string) => NOTICES[version] ?? NOTICES.v1;
/** Internal testing only: INTERVIEW_AI_CONSENT=off skips the AI consent and notice approval checks. Never for real candidates. */
export const consentOff = () => process.env.INTERVIEW_AI_CONSENT === 'off';
/** Versions that name this provider. The candidate must also have ticked the optional evaluation box. */
export const versionsAllowing = (provider: string) => Object.keys(NOTICES).filter((v) => NOTICES[v].ai === provider);

/** Interviews (table alias i) whose answers may go to this provider. */
export const agreedToAI = (provider: string) => (q: Knex.QueryBuilder) => {
  if (consentOff()) q.where((w) => w.whereNull('i.ai_evaluation_consent').orWhere('i.ai_evaluation_consent', true));   // an explicit no still counts
  else q.whereIn('i.consent_version', versionsAllowing(provider)).where('i.ai_evaluation_consent', true);
};
/** The same rule for one interview row. */
export const mayUseAI = (iv: { consent_version: string; ai_evaluation_consent: unknown }, provider: string) => consentOff()
  ? iv.ai_evaluation_consent == null || !!iv.ai_evaluation_consent
  : !!iv.ai_evaluation_consent && versionsAllowing(provider).includes(iv.consent_version);

export async function consentStatus(db: Knex) {
  const { consent_version } = await getSettings(db);
  const approval = await db('rec_settings').where({ name: 'consent_approval' }).first('value');
  return { current: consent_version, approval: approval ? JSON.parse(approval.value) : null, notices: Object.entries(NOTICES).map(([version, n]) => ({ version, ...n })) };
}

/** Whether the notice in use names this provider and an admin approved it. Going back to v1 stops AI evaluation at once. */
export async function noticeApproved(db: Knex, provider: string): Promise<boolean> {
  return consentOff() || approvedNoticeNames(db, provider);
}
/** The same check without the internal-testing switch: resume text always needs a real approval. */
export async function approvedNoticeNames(db: Knex, provider: string): Promise<boolean> {
  const s = await consentStatus(db);
  return s.approval?.version === s.current && versionsAllowing(provider).includes(s.current);
}

/** An admin approves a notice: new interviews show it from now on. Interviews already started keep what was accepted. */
export async function approveConsent(db: Knex, actor: Actor, version: unknown) {
  if (actor.role !== 'admin') throw new ServiceError(403, 'Only an admin can approve the consent notice');
  if (typeof version !== 'string' || !Object.hasOwn(NOTICES, version)) throw new ServiceError(400, 'Unknown consent version');
  const approval = JSON.stringify({ version, by_id: actor.id, by: actor.name.slice(0, 120), at: new Date().toISOString() });
  await db.transaction(async (trx) => {
    await trx('rec_settings').whereIn('name', ['consent_version', 'consent_approval']).del();
    await trx('rec_settings').insert([{ name: 'consent_version', value: version }, { name: 'consent_approval', value: approval }]);
  });
  return consentStatus(db);
}
