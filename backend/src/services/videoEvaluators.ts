// Video-interview evaluators: admins and managers assign staff to a candidate's recorded interview. Those people see the
// candidate under My Interviews, watch the recording, and rate it (1–5 + comment). Their rating is saved as a normal
// evaluation (rec_evaluations), so HR sees it next to their own on the candidate's Video interview tab.
import { Knex } from 'knex';
import { createNotification } from '../db';
import * as R from './recruitment';
import { ServiceError } from './access';

export async function ensureVideoEvaluatorSchema(db: Knex): Promise<void> {
  if (await db.schema.hasTable('rec_video_evaluators')) return;
  await db.schema.createTable('rec_video_evaluators', (t) => {
    t.increments('id').primary();
    t.integer('application_id').unsigned().notNullable().index();
    t.integer('user_id').unsigned().notNullable().index();
    t.integer('assigned_by').unsigned().nullable();
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.unique(['application_id', 'user_id'], { indexName: 'rec_video_eval_uq' });
  });
}

export async function evaluatorsFor(db: Knex, appId: number) {
  return db('rec_video_evaluators as v').join('users as u', 'u.id', 'v.user_id').where('v.application_id', appId).orderBy('u.name').select('u.id', 'u.name');
}

// Replaces the list; newly added people get a Loop notification
export async function setEvaluators(db: Knex, actor: R.Actor, appId: number, ids: unknown) {
  if (actor.role !== 'admin' && actor.role !== 'manager') throw new ServiceError(403, 'Only admins and managers can assign evaluators');
  const a = await db('rec_applications').where({ id: appId }).first('id', 'name', 'ref');
  if (!a) throw new ServiceError(404, 'Application not found');
  const want = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 20);
  const staff = want.length ? (await db('users').whereIn('id', want).whereIn('role', ['admin', 'manager', 'employee']).whereNull('deactivated_at').pluck('id')).map(Number) : [];
  if (staff.length !== want.length) throw new ServiceError(400, 'Evaluators must be active staff members');
  const before = (await db('rec_video_evaluators').where({ application_id: appId }).pluck('user_id')).map(Number);
  await db.transaction(async (trx) => {
    await trx('rec_video_evaluators').where({ application_id: appId }).whereNotIn('user_id', staff.concat([0])).del();
    const add = staff.filter((id) => !before.includes(id));
    if (add.length) await trx('rec_video_evaluators').insert(add.map((user_id) => ({ application_id: appId, user_id, assigned_by: actor.id })));
  });
  const added = staff.filter((id) => !before.includes(id));
  for (const id of added) await createNotification(id, `Please evaluate the video interview of ${a.name} (${a.ref}) in My Interviews.`, 'info');
  if (added.length || before.some((id) => !staff.includes(id))) await R.log(db, { application_id: appId, action: 'video_evaluators', actor, comment: `${staff.length} evaluator(s)` });
  return evaluatorsFor(db, appId);
}

async function assigned(db: Knex, actor: R.Actor, appId: number) {
  if (!(await db('rec_video_evaluators').where({ application_id: appId, user_id: actor.id }).first('id'))) throw new ServiceError(404, 'Candidate not found');
}

// The AI evaluation, read-only, for an assigned evaluator: the same view reviewers get, without the reasons only admins see
export async function evaluatorAiEvaluation(db: Knex, actor: R.Actor, appId: number) {
  await assigned(db, actor, appId);
  const iv = await db('rec_interviews').where({ application_id: appId }).first('id');
  if (!iv) throw new ServiceError(404, 'Candidate not found');
  const r: any = await (await import('./interviewEvaluation')).evaluationFor(db, iv.id);
  return { ...r, disabled_reason: null, evaluation: r.evaluation && { ...r.evaluation, error: null, requested_by: null } };
}

// The candidates this person was asked to evaluate, with the questions and their own evaluations
export async function myVideoReviews(db: Knex, actor: R.Actor) {
  const rows = await db('rec_video_evaluators as v').join('rec_applications as a', 'a.id', 'v.application_id').leftJoin('rec_jobs as j', 'j.id', 'a.job_id')
    .leftJoin('rec_interviews as i', 'i.application_id', 'a.id').where('v.user_id', actor.id).orderBy('v.id', 'desc')
    .select('a.id as application_id', 'a.name as candidate', 'a.ref', 'a.experience_years', 'a.data_deleted_at', 'j.title as job', 'v.created_at as assigned_at',
      'i.id as interview_id', 'i.status as interview_status', 'i.submitted_at', 'i.recording_deleted_at', 'i.segments');
  const mine = rows.length ? await db('rec_evaluations').whereIn('application_id', rows.map((r: any) => r.application_id)).where({ reviewer_id: actor.id }).orderBy('id', 'desc') : [];
  const out = [];
  for (const r of rows) {
    out.push({
      application_id: r.application_id, candidate: r.candidate, ref: r.ref, job: r.job ?? '', experience_years: r.experience_years, assigned_at: r.assigned_at,
      interview_id: r.interview_id ?? null, interview_status: r.interview_status ?? null, submitted_at: r.submitted_at ?? null,
      recording_available: !!r.interview_id && !r.recording_deleted_at && !r.data_deleted_at, has_resume: !r.data_deleted_at,
      questions: r.interview_id ? await R.questionTimes(db, { id: r.interview_id, segments: r.segments }) : [],
      evaluations: mine.filter((e: any) => Number(e.application_id) === Number(r.application_id)),
    });
  }
  return out;
}

// Signed links to the recording and resume, only for an assigned evaluator (logged like HR's own views)
export async function evaluatorMedia(db: Knex, actor: R.Actor, appId: number) {
  await assigned(db, actor, appId);
  const iv = await db('rec_interviews').where({ application_id: appId }).first('id', 'segments', 'recording_deleted_at', 'final_file', 'processing_status');
  const resume = { resume: `/api/recruitment/media/${R.signMedia('resume', appId, 0)}` };
  if (!iv || iv.recording_deleted_at) return { status: iv ? 'deleted' : null, final: null, parts: [], ...resume };
  await R.audit(db, { application_id: appId, action: 'recording_opened', actor });
  const parts = JSON.parse(iv.segments || '[]').filter((s: any) => s.bytes > 0).map((s: any) => ({ segment: s.n, done: s.done, url: `/api/recruitment/media/${R.signMedia('recording', iv.id, s.n)}`,
    audio_url: s.audio ? `/api/recruitment/media/${R.signMedia('audio', iv.id, s.n)}` : null }));
  return { status: iv.processing_status ?? null, final: iv.final_file ? `/api/recruitment/media/${R.signMedia('final', iv.id, 0)}` : null, parts, ...resume, transcript: await (await import('./transcription')).transcriptFor(db, iv.id) };
}

// One evaluation: a 1–5 rating and a comment, optionally pinned to a moment of the video
export async function submitVideoEvaluation(db: Knex, actor: R.Actor, appId: number, body: any) {
  await assigned(db, actor, appId);
  const overall = Number(body?.overall);
  if (!Number.isInteger(overall) || overall < 1 || overall > 5) throw new ServiceError(400, 'Please rate the candidate from 1 to 5');
  const comments = String(body?.comments ?? '').trim().slice(0, 4000);
  if (!comments) throw new ServiceError(400, 'Please add a comment');
  const at = Number(body?.video_at);
  await db('rec_evaluations').insert({ application_id: appId, reviewer_id: actor.id, reviewer_name: actor.name, overall, comments,
    video_at: body?.video_at != null && Number.isFinite(at) && at >= 0 && at < 86400 ? Math.floor(at) : null });
  await R.log(db, { application_id: appId, action: 'video_evaluation', actor, comment: `${overall}/5` });
  return { ok: true };
}
