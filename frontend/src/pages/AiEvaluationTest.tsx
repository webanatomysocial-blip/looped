// Testing only: upload a recorded answer and see the AI evaluation, without a candidate or an interview.
// The server allows it only with AI_TEST_UPLOAD=on, saves nothing and sends no message.
import { useEffect, useRef, useState } from 'react';
import Layout from '../components/Layout/Layout';
import PageIcon from '../components/Layout/PageIcon';
import { EvaluationView } from '../components/Recruitment/AiEvaluation';
import { recruitmentApi as api } from '../services/api';
import '../css/pages/Recruitment.css';

export default function AiEvaluationTest() {
  const [file, setFile] = useState<File | null>(null); const [url, setUrl] = useState('');
  const [title, setTitle] = useState(''); const [description, setDescription] = useState(''); const [questions, setQuestions] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [out, setOut] = useState<any>(null);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (!file) return; const u = URL.createObjectURL(file); setUrl(u); return () => URL.revokeObjectURL(u); }, [file]);
  const seek = (s: number) => { if (video.current) { video.current.currentTime = s; void video.current.play(); video.current.scrollIntoView({ behavior: 'smooth', block: 'center' }); } };
  const run = async () => {
    if (!file) return;
    const form = new FormData(); form.append('title', title); form.append('description', description); form.append('questions', questions); form.append('video', file);
    setBusy(true); setError(''); setOut(null);
    try { setOut((await api.aiTest(form)).data); } catch (e: any) { setError(e?.response?.data?.error || (e?.response?.status === 404 ? 'Test uploads are switched off on this server (AI_TEST_UPLOAD is not "on").' : 'The evaluation failed.')); } finally { setBusy(false); }
  };
  return (
    <Layout>
      <div className="page-wrap rec-page">
        <div className="page-head"><PageIcon /><div><h1 className="page-title">AI evaluation test</h1><p className="page-subtitle">Upload a video to see the transcript and AI evaluation. For testing only: nothing is saved and nobody is notified.</p></div></div>
        <div className="rec-card rec-card--pad" style={{ display: 'grid', gap: 14, maxWidth: 860 }}>
          <div className="rec-field"><label htmlFor="t-video">Video or audio file</label><input id="t-video" type="file" accept="video/*,audio/*" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setOut(null); }} /></div>
          {url && <video ref={video} src={url} controls className="rec-video" style={{ maxHeight: 360, background: '#000' }} />}
          <div className="rec-field"><label htmlFor="t-title">Job title</label><input id="t-title" className="form-input" placeholder="e.g. Google Ads Specialist" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
          <div className="rec-field"><label htmlFor="t-desc">Job details (optional)</label><textarea id="t-desc" className="form-input" rows={3} placeholder="What the role needs, skills, experience level" value={description} onChange={(e) => setDescription(e.target.value)} /></div>
          <div className="rec-field"><label htmlFor="t-q">Questions, one per line</label>
            <textarea id="t-q" className="form-input" rows={5} placeholder={'0:00 Tell us about a campaign you improved.\n2:05 How do you choose keywords?'} value={questions} onChange={(e) => setQuestions(e.target.value)} />
            <span className="rec-muted">Start each line with the time the question begins in the video. With one question, the time can be left out.</span></div>
          <div className="rec-actions"><button className="btn-primary" disabled={busy || !file || !questions.trim()} onClick={run}>{busy ? 'Transcribing and evaluating… (a minute or two)' : 'Evaluate'}</button></div>
          {error && <p className="rec-error" role="alert">{error}</p>}
          {out && <p className="rec-muted">Tokens: {out.usage.inputTokens} in, {out.usage.outputTokens} out.</p>}
        </div>
        {out && <div style={{ maxWidth: 860 }}><EvaluationView data={{ enabled: true, status: 'completed', history: [], evaluation: out.evaluation }} admin={false} transcript={out.transcript} questions={out.questions} seek={seek} /></div>}
      </div>
    </Layout>
  );
}
