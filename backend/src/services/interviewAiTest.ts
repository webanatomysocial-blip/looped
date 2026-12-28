// Testing only: evaluate an uploaded video without a candidate, an application or any message. Off unless
// AI_TEST_UPLOAD=on. Nothing is saved: the video and its sound are deleted when the answer is sent.
import fs from 'fs';
import type { Knex } from 'knex';
import { ServiceError } from './access';
import { configuredAI } from './interviewEvaluation';
import { evaluateTranscript, jobText, PROMPT_VERSION } from './interviewEvaluator';
import { rubricFor } from './interviewRubrics';
import { probe } from './recordingMedia';
import { transcribeFile } from './transcription';

export const aiTestOn = () => process.env.AI_TEST_UPLOAD === 'on';

/** "0:00 First question" per line; the time is when the question starts in the video. One question needs no time. */
export function parseQuestions(raw: unknown) {
  const rows = String(raw ?? '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = /^(?:(\d{1,3}):([0-5]\d))\s+(.+)$/.exec(l);
    return m ? { at: Number(m[1]) * 60 + Number(m[2]), text: m[3] } : { at: null, text: l };
  });
  if (!rows.length) throw new ServiceError(400, 'Add at least one question');
  if (rows.length === 1) rows[0].at ??= 0;
  if (rows.some((r) => r.at === null)) throw new ServiceError(400, 'With more than one question, start every line with the time it is asked in the video, such as 1:30');
  if (rows.some((r, i) => i && r.at! <= rows[i - 1].at!)) throw new ServiceError(400, 'Question times must go up from one line to the next');
  return rows.map((r, position) => ({ position, text: r.text.slice(0, 1000), at: r.at! }));
}

export async function evaluateUpload(db: Knex, file: string, body: { title?: string; description?: string; questions?: string }) {
  try {
    const questions = parseQuestions(body.questions);
    const ai = configuredAI(() => db, { ...process.env, INTERVIEW_AI: 'on' });   // this request only; the setting stays as it is
    if ('off' in ai) throw new ServiceError(503, `Not configured: ${ai.off}`);
    const pr = await probe(file);
    if (!pr.audio || pr.audio.seconds < 1) throw new ServiceError(400, 'The video has no sound');
    const at = (s: number) => [...questions].reverse().find((q) => q.at <= s + 0.5)?.position ?? 0;
    const lines = (await transcribeFile(file, `${file}-t`, pr.audio.seconds)).map((l) => ({ ...l, question: at(l.start) }));
    if (!lines.length) throw new ServiceError(400, 'No speech was heard in the video');
    const { version, rubric } = await rubricFor(db, null);
    const r = await evaluateTranscript(ai.ai, { job: jobText({ title: body.title || 'Test role', description: body.description }), rubric, questions, lines });
    return {
      evaluation: { provider: ai.provider, model: ai.model, model_used: r.model, prompt_version: PROMPT_VERSION, rubric_version: version, guide: rubric, result: r.result, completed_at: new Date(), transcript_changed: false },
      usage: r.usage, transcript: { status: 'completed', segments: lines }, questions: questions.map((q) => ({ position: q.position, video_at: q.at })),
    };
  } finally { fs.rmSync(file, { force: true }); }
}
