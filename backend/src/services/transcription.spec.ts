/// <reference types="node" />
// Interview transcripts with real media: real FFmpeg takes the sound out, a stand-in whisper.cpp (a small script that
// reports how much 16 kHz sound it was given) checks what reached it. The worker's claiming, retries, deletes and
// reviewer access are tested against the database.
import os from 'os';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
process.env.SQLITE_FILE = ':memory:';
process.env.RECRUITMENT_STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-transcribe-'));
process.env.RECRUITMENT_EMAILS = 'off';
process.env.JWT_SECRET ||= 'test-secret';
const BIN = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-whisper-'));
process.env.WHISPER_BIN = path.join(BIN, 'whisper-cli');
process.env.WHISPER_MODEL = path.join(BIN, 'ggml-base.en.bin');
const FAIL = path.join(BIN, 'fail');
// Writes <-of>.json in whisper.cpp's format: two lines, the second ending where the sound ends
fs.writeFileSync(process.env.WHISPER_BIN, `#!/usr/bin/env node
const fs = require('fs'); const a = process.argv; const v = (k) => a[a.indexOf(k) + 1];
if (fs.existsSync(${JSON.stringify(FAIL)})) { console.error('fake failure'); process.exit(3); }
const ms = Math.round((fs.statSync(v('-f')).size - 44) / 32);
fs.writeFileSync(v('-of') + '.json', JSON.stringify({ transcription: [
  { offsets: { from: 0, to: 1000 }, text: ' Hello, I am the candidate.' },
  { offsets: { from: 1000, to: ms }, text: ' Heard ' + (ms / 1000).toFixed(1) + ' seconds.' } ] }));
`, { mode: 0o755 });
fs.writeFileSync(process.env.WHISPER_MODEL, 'model');
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initDB, getDB } from '../db';
import * as R from './recruitment';
import * as T from './transcription';
import * as V from './videoEvaluators';

const FF = require('ffmpeg-static') as string;
const SAMPLES = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-tsamples-'));
const make = (name: string, args: string[]) => { const out = path.join(SAMPLES, name); execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', ...args, out]); return fs.readFileSync(out); };
const PIC = (s: number) => ['-f', 'lavfi', '-i', `testsrc=duration=${s}:size=160x120:rate=10`];
const TONE = (s: number) => ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${s}`];
const SECS = 6;
let webm: Buffer, webmSilent: Buffer, mp4Video: Buffer, m4a: Buffer, longWebm: Buffer;
let job = 0; let n = 0;
const dirFor = R.recordingDir;

before(async () => {
  await initDB();
  webm = make('both.webm', [...PIC(SECS), ...TONE(SECS), '-c:v', 'libvpx', '-c:a', 'libopus', '-f', 'webm']);
  webmSilent = make('video.webm', [...PIC(SECS), '-c:v', 'libvpx', '-f', 'webm']);
  mp4Video = make('video.mp4', [...PIC(SECS), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4']);
  m4a = make('sound.m4a', [...TONE(SECS), '-c:a', 'aac', '-f', 'mp4']);
  longWebm = make('long.webm', [...PIC(600), ...TONE(600), '-c:v', 'libvpx', '-b:v', '20k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-f', 'webm']);
  [job] = await getDB()('rec_jobs').insert({ public_id: 'job-transcribe', title: 'Transcribe', status: 'published' });
});
after(() => { getDB().destroy(); for (const d of [SAMPLES, BIN]) fs.rmSync(d, { recursive: true, force: true }); });

async function candidate() {
  const db = getDB(); n++;
  const [id] = await db('rec_applications').insert({ ref: `LP-X${n}`, access_hash: `x${n}`.padStart(64, '0'), job_id: job, name: 'T', email: `x${n}@x.t`, phone: '+919000000000', resume_file: 'r.pdf', resume_name: 'r.pdf', status: 'prelim_pending', interview_expires_at: new Date(Date.now() + 86_400_000) });
  let a = await db('rec_applications').where({ id }).first();
  const iv = await R.startInterview(db, a, { accepted: true, version: 'v1' });
  const total = (await R.interviewState(db, a)).question_count;
  for (let p = 0; p < total; p++) await R.nextQuestion(db, a, p);
  a = await db('rec_applications').where({ id }).first();
  return { a, iv };
}
const END = Buffer.from([0]);
async function recorded(parts: { video: Buffer; mime: string; audio?: Buffer; ms?: number }[]) {
  const { a, iv } = await candidate(); const db = getDB();
  for (const [seg, p] of parts.entries()) {
    await R.saveChunk(db, a, seg, 0, false, p.video, p.mime, p.ms ?? SECS * 1000);
    if (p.audio) await R.saveAudio(db, a, seg, p.audio, 0);
    await R.saveChunk(db, a, seg, 1, true, END, p.mime);
  }
  await R.submitInterview(db, a);
  const status = await R.processRecording(db, iv.id);
  return { a, iv, status };
}
const row = (ivId: number) => getDB()('rec_transcripts').where({ interview_id: ivId }).first();
const recStatus = async (ivId: number) => (await getDB()('rec_interviews').where({ id: ivId }).first()).processing_status;
const heard = (t: any) => Number(/Heard ([\d.]+)/.exec(t.text)![1]);
const leftovers = (ivId: number) => fs.readdirSync(path.join(dirFor(ivId), 'processed')).filter((f) => f.startsWith('transcribe-'));

test('WebM: a verified recording is queued, transcribed with timestamps, tied to its interview and questions; temp audio removed', async () => {
  const { iv, status } = await recorded([{ video: webm, mime: 'video/webm' }]);
  assert.equal(status, 'verified');
  assert.equal((await row(iv.id)).status, 'pending', 'queued by the recording build');
  assert.equal(await T.runOnce(getDB(), dirFor), 'completed');
  const t = await T.transcriptFor(getDB(), iv.id);
  assert.equal(t!.status, 'completed'); assert.equal(t!.model, 'ggml-base.en.bin');
  assert.match(t!.text!, /^Hello, I am the candidate\. Heard/);
  assert.ok(Math.abs(heard(t) - SECS) < 0.5, `all ${SECS} s of sound reached whisper (${heard(t)})`);
  assert.deepEqual(t!.segments.map((s: any) => [s.part, s.start]), [[0, 0], [0, 1]]);
  assert.ok(t!.segments.every((s: any) => s.question !== null), 'every line knows its question');
  assert.deepEqual(leftovers(iv.id), [], 'temporary wav and json deleted');
  assert.equal(await recStatus(iv.id), 'verified', 'recording status untouched');
  assert.equal(await T.runOnce(getDB(), dirFor), null, 'nothing left to do');
});

test('Apple: the separately recorded sound (video file has none) is what gets transcribed', async () => {
  const { iv, status } = await recorded([{ video: mp4Video, mime: '', audio: m4a }]);
  assert.equal(status, 'verified');
  assert.equal(await T.runOnce(getDB(), dirFor), 'completed');
  assert.ok(Math.abs(heard(await T.transcriptFor(getDB(), iv.id)) - SECS) < 0.5);
});

test('several parts: each part transcribed in order, times placed on the joined recording', async () => {
  const { iv } = await recorded([{ video: mp4Video, mime: 'video/mp4', audio: m4a }, { video: mp4Video, mime: 'video/mp4', audio: m4a }]);
  assert.equal(await T.runOnce(getDB(), dirFor), 'completed');
  const segs = (await T.transcriptFor(getDB(), iv.id))!.segments;
  assert.deepEqual(segs.map((s: any) => s.part), [0, 0, 1, 1]);
  assert.ok(Math.abs(segs[2].start - SECS) < 0.5, `part 2 starts after part 1 (${segs[2].start})`);
});

test('long recording (10 minutes): transcribed in one go', async () => {
  const { iv } = await recorded([{ video: longWebm, mime: 'video/webm', ms: 600_000 }]);
  assert.equal(await T.runOnce(getDB(), dirFor), 'completed');
  assert.ok(Math.abs(heard(await T.transcriptFor(getDB(), iv.id)) - 600) < 3);
});

test('a recording with no sound is never queued; a corrupt one fails at once without retries', async () => {
  const { iv } = await recorded([{ video: webmSilent, mime: 'video/webm' }]);
  assert.equal(await row(iv.id), undefined);
  // Corrupt: the built part replaced with garbage
  const { iv: iv2 } = await recorded([{ video: webm, mime: 'video/webm' }]);
  fs.writeFileSync(path.join(dirFor(iv2.id), 'processed', 'part-0.webm'), Buffer.from('not a video at all'));
  assert.equal(await T.runOnce(getDB(), dirFor), 'failed');
  const r = await row(iv2.id);
  assert.equal(r.attempts, 1); assert.match(r.error, /no sound/);
  assert.equal(await recStatus(iv2.id), 'verified');
});

test('missing Whisper model: fails at once with a clear message; the verified recording stays verified', async () => {
  const { iv } = await recorded([{ video: webm, mime: 'video/webm' }]);
  const model = process.env.WHISPER_MODEL!; process.env.WHISPER_MODEL = path.join(BIN, 'missing.bin');
  try { assert.equal(await T.runOnce(getDB(), dirFor), 'failed'); } finally { process.env.WHISPER_MODEL = model; }
  const t = await T.transcriptFor(getDB(), iv.id);
  assert.match(t!.error!, /Whisper model missing/);
  assert.equal(await recStatus(iv.id), 'verified');
  // Fixed setup, admin retries: completes
  await T.enqueue(getDB(), iv.id);
  assert.equal(await T.runOnce(getDB(), dirFor), 'completed');
});

test('a failing whisper run is retried up to 3 times, then failed; a retry afterwards starts again', async () => {
  const { iv } = await recorded([{ video: webm, mime: 'video/webm' }]);
  fs.writeFileSync(FAIL, '');
  try {
    assert.equal(await T.runOnce(getDB(), dirFor), 'pending');
    assert.equal(await T.runOnce(getDB(), dirFor), 'pending');
    assert.equal(await T.runOnce(getDB(), dirFor), 'failed');
    assert.equal(await T.runOnce(getDB(), dirFor), null, 'no fourth attempt');
  } finally { fs.rmSync(FAIL); }
  assert.match((await row(iv.id)).error, /whisper\.cpp failed on part 1/);
  assert.deepEqual(leftovers(iv.id), []);
  await T.enqueue(getDB(), iv.id);
  assert.equal(await T.runOnce(getDB(), dirFor), 'completed');
});

test('claiming: one owner per job across instances; a lapsed lease is picked up; exhausted ones are closed', async () => {
  const db = getDB();
  const { iv } = await recorded([{ video: webm, mime: 'video/webm' }]);
  const [x, y] = await Promise.all([T.claim(db), T.claim(db)]);
  assert.equal([x, y].filter(Boolean).length, 1, 'only one claim wins');
  assert.equal(await T.claim(db), null, 'a live lease is respected');
  const later = new Date(Date.now() + 16 * 60_000);
  assert.ok(await T.claim(db, later), 'a dead instance\'s job is taken over once its lease lapses');
  await db('rec_transcripts').where({ interview_id: iv.id }).update({ attempts: T.MAX_ATTEMPTS, lease_until: new Date(Date.now() - 1000) });
  assert.equal(await T.runOnce(db, dirFor), null);
  assert.equal((await row(iv.id)).status, 'failed');
});

test('deleting a recording (admin, retention, candidate delete) removes its transcript; one deleted mid-run keeps nothing', async () => {
  const db = getDB(); const admin = { id: 1, role: 'admin', name: 'A' } as R.Actor;
  const { iv } = await recorded([{ video: webm, mime: 'video/webm' }]);
  await T.runOnce(db, dirFor);
  await R.deleteRecording(db, admin, iv.id);
  assert.equal(await row(iv.id), undefined);
  assert.equal(fs.existsSync(path.join(process.env.RECRUITMENT_STORAGE_DIR!, 'recordings', String(iv.id))), false, 'files (and any temp audio) gone');
  const { a: a2, iv: iv2 } = await recorded([{ video: webm, mime: 'video/webm' }]);
  await R.deleteCandidate(db, a2.id, admin);
  assert.equal(await row(iv2.id), undefined);
  const { iv: iv3 } = await recorded([{ video: webm, mime: 'video/webm' }]);
  const r = await T.runOnce(db, dirFor, async (d, id) => { await d('rec_interviews').where({ id }).update({ recording_deleted_at: new Date() }); return { text: 'x', segments: [] }; });
  assert.equal(r, 'deleted'); assert.equal(await row(iv3.id), undefined);
});

test('reviewer access: assigned evaluators get the transcript with the recording; others are refused', async () => {
  const db = getDB();
  const { a, iv } = await recorded([{ video: webm, mime: 'video/webm' }]);
  await T.runOnce(db, dirFor);
  const [ev] = await db('users').insert({ name: 'Eva', email: 'eva-t@x.test', password_hash: 'x', role: 'employee' });
  const [other] = await db('users').insert({ name: 'O', email: 'o-t@x.test', password_hash: 'x', role: 'employee' });
  await V.setEvaluators(db, { id: 1, role: 'admin', name: 'A' } as R.Actor, a.id, [ev]);
  const m = await V.evaluatorMedia(db, { id: Number(ev), role: 'employee', name: 'Eva' } as R.Actor, a.id);
  assert.equal((m as any).transcript.status, 'completed');
  await assert.rejects(V.evaluatorMedia(db, { id: Number(other), role: 'employee', name: 'O' } as R.Actor, a.id), /not found/);
  assert.ok(iv.id);
});
