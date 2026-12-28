/// <reference types="node" />
// Interview transcripts, made on this server: FFmpeg takes the sound out of each built recording part (which already
// carries the separately recorded Apple sound), whisper.cpp turns it into text with timestamps. Nothing leaves the
// server. Jobs live in rec_transcripts and are claimed with a lease, so several app instances never run the same one
// and a job whose instance died is picked up again once its lease runs out. Recording status is never touched here.
import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Knex } from 'knex';
import { ffmpegBin, probe } from './recordingMedia';

export const MAX_ATTEMPTS = 3;
const LEASE_MS = 15 * 60_000;          // renewed every minute while a job runs, so only a dead instance lets it lapse
const INSTANCE = crypto.randomUUID();

const whisperBin = () => process.env.WHISPER_BIN || '/usr/local/bin/whisper-cli';
export const whisperModel = () => process.env.WHISPER_MODEL || '/models/ggml-base.en.bin';
const threads = () => String(Number(process.env.WHISPER_THREADS) || 2);

class Permanent extends Error {}       // retrying cannot help (setup missing, no sound): fail at once

export async function ensureTranscriptSchema(db: Knex) {
  if (await db.schema.hasTable('rec_transcripts')) return;
  await db.schema.createTable('rec_transcripts', (t) => {
    t.increments('id').primary();
    t.integer('interview_id').unsigned().notNullable().unique().references('id').inTable('rec_interviews').onDelete('CASCADE');
    t.string('status', 12).notNullable().defaultTo('pending');   // pending | processing | completed | failed
    t.text('text', 'mediumtext');
    t.text('segments', 'mediumtext');                              // JSON [{ part, question, start, end, text }], seconds on the joined recording
    t.text('error');
    t.integer('attempts').notNullable().defaultTo(0);
    t.string('model', 100);
    t.string('claimed_by', 40); t.timestamp('lease_until').nullable();
    t.timestamp('created_at').defaultTo(db.fn.now()); t.timestamp('updated_at').defaultTo(db.fn.now());
  });
}

/** Queues (or re-queues) an interview; a job running right now is left alone. */
export async function enqueue(db: Knex, interviewId: number) {
  const row = await db('rec_transcripts').where({ interview_id: interviewId }).first('id', 'status');
  if (!row) return db('rec_transcripts').insert({ interview_id: interviewId, status: 'pending' }).catch((e: any) => { if (!/unique|duplicate/i.test(String(e?.message))) throw e; });
  if (row.status === 'processing') return;
  await db('rec_transcripts').where({ id: row.id }).update({ status: 'pending', attempts: 0, error: null, updated_at: new Date() });
}

export const removeTranscript = (db: Knex, interviewId: number) => db('rec_transcripts').where({ interview_id: interviewId }).del();

/** What reviewers see; null when there is none (callers have already checked who may see the recording). */
export async function transcriptFor(db: Knex, interviewId: number) {
  const t = await db('rec_transcripts').where({ interview_id: interviewId }).first('status', 'text', 'segments', 'error', 'model', 'updated_at');
  if (!t) return null;
  return { status: t.status, text: t.text ?? null, segments: JSON.parse(t.segments || '[]'), error: t.status === 'failed' ? t.error : null, model: t.model, updated_at: t.updated_at };
}

// One atomic UPDATE decides the owner: only the instance whose update changed the row runs it
const claimable = (q: Knex.QueryBuilder, now: Date) => q.where('attempts', '<', MAX_ATTEMPTS)
  .andWhere((w) => w.where('status', 'pending').orWhere((x) => x.where('status', 'processing').andWhere('lease_until', '<', now)));
export async function claim(db: Knex, now = new Date()) {
  const next = await claimable(db('rec_transcripts'), now).orderBy('id').first('id');
  if (!next) return null;
  const n = await claimable(db('rec_transcripts').where({ id: next.id }), now)
    .update({ status: 'processing', claimed_by: INSTANCE, lease_until: new Date(now.getTime() + LEASE_MS), attempts: db.raw('attempts + 1'), updated_at: now });
  return n === 1 ? db('rec_transcripts').where({ id: next.id }).first() : null;
}

// Jobs whose lease lapsed on their last allowed attempt are closed as failed rather than left in processing
async function closeExhausted(db: Knex, now = new Date()) {
  await db('rec_transcripts').where({ status: 'processing' }).andWhere('lease_until', '<', now).andWhere('attempts', '>=', MAX_ATTEMPTS)
    .update({ status: 'failed', error: 'stopped repeatedly before finishing', claimed_by: null, lease_until: null, updated_at: now });
}

const exec = (bin: string, args: string[], timeout: number) => new Promise<{ code: number; err: string }>((resolve) => {
  execFile(bin, args, { maxBuffer: 64 * 1024 * 1024, timeout }, (e, _o, err) => resolve({ code: e ? (typeof (e as any).code === 'number' ? (e as any).code : 1) : 0, err: String(err) }));
});

/** One media file to lines with times in seconds. base: a path prefix for the temporary files, which are removed. */
export async function transcribeFile(file: string, base: string, length: number, what = 'the recording') {
  const ff = ffmpegBin(); if (!ff) throw new Permanent('ffmpeg is not installed on the server');
  const wav = `${base}.wav`; const lines: { start: number; end: number; text: string }[] = [];
  try {
    const x = await exec(ff, ['-hide_banner', '-nostdin', '-y', '-i', file, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], 10 * 60_000);
    if (x.code !== 0 || !fs.existsSync(wav)) throw new Error(`sound could not be taken out of ${what}`);
    // Long recordings: allow three times the length (base.en runs several times faster than that on 2 threads)
    const w = await exec(whisperBin(), ['-m', whisperModel(), '-f', wav, '-l', 'en', '-t', threads(), '-oj', '-of', base, '-np'], Math.round(Math.max(10 * 60_000, length * 3000)));
    if (w.code !== 0 || !fs.existsSync(`${base}.json`)) throw new Error(`whisper.cpp failed on ${what}: ${w.err.trim().split('\n').pop() ?? ''}`.slice(0, 500));
    for (const s of JSON.parse(fs.readFileSync(`${base}.json`, 'utf8')).transcription ?? []) {
      const text = String(s.text ?? '').trim(); if (!text || /^\[(BLANK_AUDIO|MUSIC|SILENCE)\]$/i.test(text)) continue;
      lines.push({ start: (s.offsets?.from ?? 0) / 1000, end: (s.offsets?.to ?? 0) / 1000, text });
    }
  } finally { for (const f of [wav, `${base}.json`]) fs.rmSync(f, { force: true }); }
  return lines;
}

type Seg = { part: number; question: number | null; start: number; end: number; text: string };

/** Transcribes every built part in order; times are placed on the joined recording, and each line gets the question on screen. */
export async function transcribeInterview(db: Knex, interviewId: number, dir: string): Promise<{ text: string; segments: Seg[] }> {
  const ff = ffmpegBin(); if (!ff) throw new Permanent('ffmpeg is not installed on the server');
  if (!fs.existsSync(whisperBin())) throw new Permanent(`whisper.cpp is not installed (${whisperBin()})`);
  if (!fs.existsSync(whisperModel())) throw new Permanent(`Whisper model missing (${whisperModel()})`);
  const work = path.join(dir, 'processed');
  const parts = (fs.existsSync(work) ? fs.readdirSync(work) : []).map((f) => /^part-(\d+)\.(webm|mp4)$/.exec(f)).filter(Boolean)
    .map((m) => ({ n: Number(m![1]), file: path.join(work, m![0]) })).sort((a, b) => a.n - b.n);
  if (!parts.length) throw new Permanent('no built recording to transcribe');
  const qs = await db('rec_interview_questions').where({ interview_id: interviewId }).orderBy('position').select('position', 'shown_at');
  const t0 = qs[0]?.shown_at ? new Date(qs[0].shown_at).getTime() : null;
  const qAt = qs.filter((q: any) => t0 !== null && q.shown_at).map((q: any) => ({ position: q.position, at: (new Date(q.shown_at).getTime() - t0!) / 1000 }));
  const questionAt = (s: number) => [...qAt].reverse().find((q) => q.at <= s + 0.5)?.position ?? (qAt[0]?.position ?? null);

  const segments: Seg[] = []; let offset = 0; let heard = false;
  for (const p of parts) {
    const pr = await probe(p.file);
    const length = pr.video?.seconds || pr.audio?.seconds || 0;
    if (pr.audio && pr.audio.seconds > 0.3) {
      heard = true;
      for (const s of await transcribeFile(p.file, path.join(work, `transcribe-${p.n}`), length, `part ${p.n + 1}`)) {
        const start = offset + s.start;
        segments.push({ part: p.n, question: questionAt(start), start: Math.round(start * 100) / 100, end: Math.round((offset + s.end) * 100) / 100, text: s.text });
      }
    }
    offset += length;
  }
  if (!heard) throw new Permanent('the recording has no sound');
  return { text: segments.map((s) => s.text).join(' '), segments };
}

/** Runs at most one job on this instance. Returns the final status of the job it ran, or null when none was free. */
export async function runOnce(db: Knex, dirFor: (id: number) => string, transcribe = transcribeInterview) {
  await closeExhausted(db);
  const job = await claim(db); if (!job) return null;
  const mine = () => db('rec_transcripts').where({ id: job.id, claimed_by: INSTANCE });
  const renew = setInterval(() => { void mine().update({ lease_until: new Date(Date.now() + LEASE_MS) }).catch(() => undefined); }, 60_000);
  renew.unref?.();
  try {
    const iv = await db('rec_interviews').where({ id: job.interview_id }).first('recording_deleted_at');
    if (!iv || iv.recording_deleted_at) { await mine().del(); return 'deleted'; }
    const r = await transcribe(db, job.interview_id, dirFor(job.interview_id));
    // Deleted while transcribing: keep nothing
    const still = await db('rec_interviews').where({ id: job.interview_id }).first('recording_deleted_at');
    if (!still || still.recording_deleted_at) { await mine().del(); return 'deleted'; }
    await mine().update({ status: 'completed', text: r.text, segments: JSON.stringify(r.segments), error: null, model: path.basename(whisperModel()), claimed_by: null, lease_until: null, updated_at: new Date() });
    return 'completed';
  } catch (e: any) {
    const last = e instanceof Permanent || job.attempts >= MAX_ATTEMPTS;
    await mine().update({ status: last ? 'failed' : 'pending', error: String(e?.message ?? e).slice(0, 1000), claimed_by: null, lease_until: null, updated_at: new Date() });
    console.error(`[transcription] interview ${job.interview_id}: ${last ? 'failed' : 'will retry'}`);
    return last ? 'failed' : 'pending';
  } finally { clearInterval(renew); }
}

/** Polls for queued transcripts; one at a time per instance so the API keeps its CPU. TRANSCRIPTION=off disables it. */
export function startTranscriptionWorker(db: Knex, dirFor: (id: number) => string, everyMs = 30_000) {
  if (process.env.TRANSCRIPTION === 'off') return;
  let busy = false;
  const tick = async () => {
    if (busy) return; busy = true;
    try { let r; do r = await runOnce(db, dirFor); while (r === 'completed' || r === 'deleted'); } catch { console.error('[transcription] worker error'); } finally { busy = false; }
  };
  setInterval(tick, everyMs).unref();
  void tick();
}
