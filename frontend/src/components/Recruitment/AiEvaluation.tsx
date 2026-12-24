// The AI evaluation of a recorded interview, for admins and managers (the server enforces the same). It informs
// reviewers only: nothing here can approve or reject a candidate.
import { useEffect, useState } from 'react';
import { recruitmentApi as api } from '../../services/api';
import { fmtDateTime } from '../../utils/date';

export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const METRICS = [
  ['technical_accuracy', 'Technical Accuracy'], ['problem_solving', 'Problem Solving'], ['practical_application', 'Practical Application'],
  ['communication_clarity', 'Communication Clarity'], ['role_knowledge', 'Role Knowledge'],
] as const;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
type Seek = ((s: number) => void) | null;

/** Five axes, 0 at the centre and 10 at the edge. A score without enough evidence leaves a gap: it is never drawn as 0. */
export function RadarChart({ scores }: { scores: Record<string, { score: number | null }> }) {
  const cx = 190; const cy = 158; const R = 100;
  const at = (i: number, v: number): [number, number] => { const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5; return [cx + Math.cos(a) * R * (v / 10), cy + Math.sin(a) * R * (v / 10)]; };
  const ring = (v: number) => METRICS.map((_, i) => at(i, v).map((n) => n.toFixed(1)).join(',')).join(' ');
  const val = METRICS.map(([k]) => scores[k]?.score ?? null);
  const full = val.every((v) => v !== null);
  const label = METRICS.map(([, name], i) => `${name}: ${val[i] === null ? 'not enough evidence' : `${val[i]} out of 10`}`).join('. ');
  return (
    <svg className="ai-radar" viewBox="0 0 380 300" role="img" aria-label={`Scores. ${label}`}>
      {[2, 4, 6, 8, 10].map((v) => <polygon key={v} points={ring(v)} className="ai-radar-grid" />)}
      {METRICS.map((_, i) => { const [x, y] = at(i, 10); return <line key={i} x1={cx} y1={cy} x2={x} y2={y} className="ai-radar-grid" />; })}
      {full ? <polygon points={val.map((v, i) => at(i, v!).map((n) => n.toFixed(1)).join(',')).join(' ')} className="ai-radar-area" />
        : val.map((v, i) => { const w = val[(i + 1) % 5]; if (v === null || w === null) return null; const [x1, y1] = at(i, v); const [x2, y2] = at((i + 1) % 5, w); return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} className="ai-radar-line" />; })}
      {METRICS.map(([k, name], i) => {
        const [x, y] = at(i, 12); const anchor = i === 0 ? 'middle' : i < 3 ? 'start' : 'end'; const [a, b] = name.split(' ');
        const top = i === 0 ? y - 18 : i === 2 || i === 3 ? y + 6 : y - 10;
        return <text key={k} textAnchor={i === 2 ? 'middle' : i === 3 ? 'middle' : anchor} className="ai-radar-label">
          <tspan x={x} y={top}>{i === 0 ? name : a}</tspan>{i !== 0 && <tspan x={x} dy="14">{b}</tspan>}
          <tspan x={x} dy="15" className="ai-radar-value">{val[i] === null ? 'n/a' : `${val[i]}/10`}</tspan>
        </text>;
      })}
      {val.map((v, i) => { if (v === null) return null; const [x, y] = at(i, v); return <g key={i}><circle cx={x} cy={y} r="4.5" className="ai-radar-dot" /><circle cx={x} cy={y} r="14" fill="transparent"><title>{`${METRICS[i][1]}: ${v} out of 10`}</title></circle></g>; })}
    </svg>
  );
}

const Time = ({ s, seek }: { s: number; seek: Seek }) => seek
  ? <button type="button" className="rec-qjump" aria-label={`Play the video at ${mmss(s)}`} onClick={() => seek(s)}>▶ {mmss(s)}</button>
  : <span className="rec-muted">{mmss(s)}</span>;
const Quotes = ({ list, seek }: { list: any[]; seek: Seek }) => <>{(list ?? []).map((e, i) => <div key={i} className="ai-quote"><Time s={e.start} seek={seek} /> <span>“{e.text}”</span></div>)}</>;

function Points({ title, list, seek, empty }: { title: string; list: any[]; seek: Seek; empty: string }) {
  return <div className="ai-box"><h4>{title}</h4>{list.length ? <ul>{list.map((p, i) => <li key={i}>{p.point}<Quotes list={p.evidence} seek={seek} /></li>)}</ul> : <p className="rec-muted">{empty}</p>}</div>;
}
function Concepts({ mark, title, list, seek }: { mark: string; title: string; list: any[]; seek: Seek }) {
  return <div className="ai-box"><h4><span aria-hidden="true">{mark}</span> {title}</h4>
    {list.length ? <ul>{list.map((c, i) => <li key={i}><b>{c.concept}</b>: {c.explanation}{c.correction && <div>Correct answer: {c.correction}</div>}<Quotes list={c.evidence} seek={seek} /></li>)}</ul> : <p className="rec-muted">None noted.</p>}</div>;
}

const EVIDENCE: Record<string, string> = { sufficient: 'Enough evidence', partial: 'Partial evidence', insufficient: 'Not enough evidence' };
function Question({ q, answer, startsAt, seek }: { q: any; answer: any[] | null; startsAt: number | null; seek: Seek }) {
  return (
    <details className="ai-q">
      <summary><span className="ai-q-n">Q{q.position + 1}</span><span className="ai-q-text">{q.text}</span>
        <span className="rec-pill">{q.technical_accuracy === null || q.technical_accuracy === undefined ? (q.evidence === 'insufficient' ? 'Not enough evidence' : 'Accuracy n/a') : `Accuracy ${q.technical_accuracy}/10`}</span></summary>
      <div className="ai-q-body">
        <div className="ai-box"><h4>Candidate's answer {startsAt !== null && <Time s={startsAt} seek={seek} />}</h4>
          <p>{answer === null ? <span className="rec-muted">The transcript is not available here.</span> : answer.length ? answer.map((l) => l.text).join(' ') : <span className="rec-muted">No speech was heard for this question.</span>}</p></div>
        <div className="ai-box"><h4>Explanation <span className="rec-muted">({EVIDENCE[q.evidence] ?? q.evidence})</span></h4><p>{q.summary}</p>{q.quality_explanation && <p>{q.quality_explanation}</p>}</div>
        <Concepts mark="✓" title="Correct concepts" list={q.correct_concepts ?? []} seek={seek} />
        <Concepts mark="○" title="Missing concepts" list={q.missing_concepts ?? []} seek={seek} />
        <Concepts mark="✕" title="Incorrect concepts" list={q.incorrect_concepts ?? []} seek={seek} />
        {q.supporting_evidence?.length > 0 && <div className="ai-box"><h4>Evidence from the transcript</h4><Quotes list={q.supporting_evidence} seek={seek} /></div>}
        {q.follow_up_questions?.length > 0 && <div className="ai-box"><h4>Suggested follow-up questions</h4><ul>{q.follow_up_questions.map((f: any, i: number) => <li key={i}>{f.question}<div className="rec-muted">{f.reason}</div></li>)}</ul></div>}
      </div>
    </details>
  );
}

function Results({ ev, history, transcript, questions, seek }: { ev: any; history: any[]; transcript: any; questions: any[]; seek: Seek }) {
  const r = ev.result; const lines: any[] | null = transcript?.status === 'completed' ? transcript.segments : null;
  const general = (r.follow_up_questions ?? []).filter((f: any) => f.position === null);
  return (<>
    {ev.transcript_changed && <p className="rec-resched">The transcript changed after this evaluation, so it may be out of date.</p>}
    <div className="ai-top">
      <RadarChart scores={r.scores} />
      <div className="ai-scores">{METRICS.map(([k, name]) => { const s = r.scores[k]; return (
        <details key={k}><summary><span>{name}</span><b>{s.score === null ? 'Not enough evidence' : `${s.score}/10`}</b></summary><p>{s.explanation}</p><Quotes list={s.evidence} seek={seek} /></details>); })}</div>
    </div>
    <div className="ai-grid">
      {r.evidence_quality && <div className="ai-box"><h4>Evidence quality: {cap(r.evidence_quality.level)}</h4><p>{r.evidence_quality.explanation}</p></div>}
      {r.assessment_confidence && <div className="ai-box"><h4>Assessment confidence: {cap(r.assessment_confidence.level)}</h4><p>{r.assessment_confidence.explanation}</p><p className="rec-muted">How far these scores can be relied on. It says nothing about how confident the candidate was.</p></div>}
      <Points title="Strengths" list={r.strengths ?? []} seek={seek} empty="None noted." />
      <Points title="Knowledge gaps" list={r.knowledge_gaps ?? []} seek={seek} empty="None noted." />
      <Points title="Areas for improvement" list={r.improvement_areas ?? []} seek={seek} empty="None noted." />
      {general.length > 0 && <div className="ai-box"><h4>General follow-up questions</h4><ul>{general.map((f: any, i: number) => <li key={i}>{f.question}<div className="rec-muted">{f.reason}</div></li>)}</ul></div>}
    </div>
    <h4 className="ai-h">Question by question</h4>
    {r.questions.map((q: any) => <Question key={q.position} q={q} seek={seek} startsAt={questions.find((x) => x.position === q.position)?.video_at ?? null} answer={lines && lines.filter((l) => l.question === q.position)} />)}
    <p className="rec-muted">Model {ev.model_used || ev.model} ({ev.provider}) · prompt {ev.prompt_version} · rubric {ev.rubric_version} · evaluated {fmtDateTime(ev.completed_at)}{history.length > 0 && ` · ${history.length} earlier version${history.length > 1 ? 's' : ''}`}</p>
  </>);
}

const STATUS: Record<string, [string, string]> = { completed: ['Completed', 'good'], pending: ['Waiting', 'info'], processing: ['In progress', 'info'], failed: ['Failed', 'bad'], not_started: ['Not evaluated', 'info'] };
type ViewProps = { data: any; error?: string; admin: boolean; busy?: boolean; start?: () => void; reload?: () => void; transcript?: any; questions?: any[]; seek?: Seek };
/** Every state, from data alone. */
export function EvaluationView({ data, error, admin, busy, start, reload, transcript, questions = [], seek = null }: ViewProps) {
  const [label, tone] = (data && STATUS[data.status]) || ['', ''];
  const button = (text: string) => admin && data.enabled && start && <button type="button" className="btn-secondary" disabled={busy} onClick={start}>{busy ? 'Starting…' : text}</button>;
  let body;
  if (error) body = <><p className="rec-error" role="alert">{error}</p>{reload && <div><button type="button" className="btn-secondary" onClick={reload}>Try again</button></div>}</>;
  else if (!data) body = <p className="rec-muted" role="status">Loading the AI evaluation…</p>;
  else if (data.status === 'completed' && data.evaluation?.result) body = <Results ev={data.evaluation} history={data.history ?? []} transcript={transcript} questions={questions} seek={seek} />;
  else if (data.status === 'pending' || data.status === 'processing') body = <p className="rec-muted" role="status">{!data.enabled ? 'This evaluation is waiting, but AI evaluation is switched off.' : data.status === 'pending' && data.evaluation?.attempts > 0 ? 'The last try did not work. It will be tried again by itself.' : 'The answers are being evaluated. This page updates by itself.'}</p>;
  else if (data.status === 'failed') body = <><p className="rec-error">The evaluation could not be completed.{admin && data.evaluation?.error ? ` Reason: ${data.evaluation.error}` : ''}</p><div>{button('Evaluate again')}</div></>;
  else if (!data.enabled) body = <p className="rec-muted">AI evaluation is unavailable.{admin && data.disabled_reason ? ` ${data.disabled_reason}.` : ''}</p>;
  else if (data.transcript_status !== 'completed') body = <p className="rec-muted">{data.transcript_status === 'failed' ? 'The transcript failed, so there is nothing to evaluate yet.' : 'Not evaluated yet: the transcript is not ready.'}</p>;
  else body = <><p className="rec-muted">This interview has not been evaluated yet.</p><div>{button('Evaluate with AI')}</div></>;
  return (
    <section className="ai-eval" aria-label="AI evaluation">
      <div className="ai-head"><h3>AI evaluation</h3>{!error && label && <span className={`rec-pill rec-pill--${tone}`}>{label}</span>}</div>
      <p className="rec-muted" style={{ margin: 0 }}>Made by AI from the transcript and can be wrong. Use it as an aid; people decide.</p>
      {body}
    </section>
  );
}

export default function AiEvaluation({ interviewId, admin, ...rest }: { interviewId: number; admin: boolean; transcript?: any; questions?: any[]; seek?: Seek }) {
  const [data, setData] = useState<any>(null); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [tick, setTick] = useState(0);
  const reload = () => setTick((n) => n + 1);
  const message = (e: any, fallback: string) => e?.response?.data?.error || fallback;
  useEffect(() => { setData(null); setError(''); }, [interviewId]);
  useEffect(() => {
    let gone = false; let timer: ReturnType<typeof setTimeout>;
    api.aiEvaluation(interviewId).then(({ data: d }) => {
      if (gone) return; setData(d); setError('');
      if (d.enabled && ['pending', 'processing'].includes(d.status)) timer = setTimeout(reload, 10_000);
    }).catch((e) => { if (!gone) setError(message(e, 'Could not load the AI evaluation.')); });
    return () => { gone = true; clearTimeout(timer); };
  }, [interviewId, tick]);
  const start = async () => {
    setBusy(true);
    try { await api.startAiEvaluation(interviewId); reload(); } catch (e) { setError(message(e, 'Could not start the evaluation.')); } finally { setBusy(false); }
  };
  return <EvaluationView data={data} error={error} admin={admin} busy={busy} start={start} reload={reload} {...rest} />;
}
