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

const BANDS: [number, string][] = [[9, 'Excellent'], [7, 'Good'], [5, 'Adequate'], [3, 'Weak'], [0, 'Poor']];
const band = (n: number) => BANDS.find(([min]) => n >= min)![1];

const Time = ({ e, seek }: { e: any; seek: Seek }) => seek
  ? <button type="button" className="ai-time" title={e.text} aria-label={`Play the video at ${mmss(e.start)}`} onClick={() => seek(e.start)}>▶ {mmss(e.start)}</button>
  : <span className="ai-time" title={e.text}>{mmss(e.start)}</span>;
const Times = ({ list, seek }: { list?: any[]; seek: Seek }) => <>{(list ?? []).slice(0, 4).map((e, i) => <span key={i}> <Time e={e} seek={seek} /></span>)}</>;
const Quote = ({ e, seek }: { e: any; seek: Seek }) => <div className="ai-quote"><Time e={e} seek={seek} /><span>“{e.text}”</span></div>;
/** The first two lines; the rest one click away. */
function Quotes({ list = [], seek }: { list?: any[]; seek: Seek }) {
  return <>{list.slice(0, 2).map((e, i) => <Quote key={i} e={e} seek={seek} />)}
    {list.length > 2 && <details className="ai-more"><summary>{list.length - 2} more line{list.length > 3 ? 's' : ''}</summary>{list.slice(2).map((e, i) => <Quote key={i} e={e} seek={seek} />)}</details>}</>;
}

function Metric({ name, s, about, seek }: { name: string; s: any; about?: string; seek: Seek }) {
  return (
    <details className="ai-metric">
      <summary>
        <span>{name}</span>
        {s.score === null ? <em>Not enough evidence</em> : <><i className="ai-bar" aria-hidden="true"><i style={{ width: `${s.score * 10}%` }} /></i><b>{s.score}/10</b><em>{band(s.score)}</em></>}
      </summary>
      <div className="ai-metric-body"><p>{s.explanation}</p><Quotes list={s.evidence} seek={seek} />{about && <p className="rec-muted">What it looks at: {about}</p>}</div>
    </details>
  );
}

function Points({ title, list, seek }: { title: string; list: any[]; seek: Seek }) {
  return <div><h4>{title}</h4>{list.length ? <ul>{list.map((p, i) => <li key={i}>{p.point}<Times list={p.evidence} seek={seek} /></li>)}</ul> : <p className="rec-muted">None noted.</p>}</div>;
}
function Concepts({ kind, mark, title, list, seek }: { kind: string; mark: string; title: string; list?: any[]; seek: Seek }) {
  if (!list?.length) return null;
  return <div className={`ai-con ai-con--${kind}`}><h4><i aria-hidden="true">{mark}</i>{title}</h4>
    <ul>{list.map((c, i) => <li key={i}><b>{c.concept}</b>: {c.explanation}<Times list={c.evidence} seek={seek} />{c.correction && <div className="ai-fix">Correct answer: {c.correction}</div>}</li>)}</ul></div>;
}
const FollowUps = ({ title, list }: { title: string; list: any[] }) => list.length ? <div><h4>{title}</h4><ul>{list.map((f, i) => <li key={i}>{f.question}<div className="rec-muted">{f.reason}</div></li>)}</ul></div> : null;

const EVIDENCE: Record<string, string> = { partial: 'Partly answered', insufficient: 'Not enough evidence' };
function Question({ q, answer, startsAt, seek }: { q: any; answer: any[] | null; startsAt: number | null; seek: Seek }) {
  const n = q.technical_accuracy ?? null;
  return (
    <details className="ai-q">
      <summary><span className="ai-q-n">Q{q.position + 1}</span><span className="ai-q-text">{q.text}</span>
        <span className={`ai-chip ${n === null ? '' : n >= 7 ? 'ai-chip--good' : n < 5 ? 'ai-chip--bad' : 'ai-chip--mid'}`}>{n === null ? (q.evidence === 'insufficient' ? EVIDENCE.insufficient : 'Accuracy not scored') : `Accuracy ${n}/10`}</span></summary>
      <div className="ai-q-body">
        <div>{EVIDENCE[q.evidence] && n !== null && <span className="ai-chip">{EVIDENCE[q.evidence]}</span>}<p>{q.summary}</p>{q.quality_explanation && <p>{q.quality_explanation}<Times list={q.supporting_evidence} seek={seek} /></p>}</div>
        <Concepts kind="good" mark="✓" title="Got right" list={q.correct_concepts} seek={seek} />
        <Concepts kind="miss" mark="–" title="Left out" list={q.missing_concepts} seek={seek} />
        <Concepts kind="bad" mark="✕" title="Got wrong" list={q.incorrect_concepts} seek={seek} />
        <FollowUps title="Ask next" list={q.follow_up_questions ?? []} />
        <details className="ai-more"><summary>Candidate's full answer</summary>
          <p>{startsAt !== null && <><Time e={{ start: startsAt }} seek={seek} /> </>}{answer === null ? 'The transcript is not available here.' : answer.length ? answer.map((l) => l.text).join(' ') : 'No speech was heard for this question.'}</p></details>
      </div>
    </details>
  );
}

/** How the numbers come about. The guide is the one this evaluation was made with, so it stays true when a rubric changes. */
function HowScored({ guide }: { guide?: { dimensions: Record<string, string>; expected_concepts: string[]; levels?: Record<string, Record<string, string>> | null } }) {
  return (<>
    <p>The AI reads the written transcript and gives each of the five metrics a whole number from 0 to 10. It is the AI's judgement against the guide below, not a formula. It compares the answers with the job post and the experience level it asks for.</p>
    {guide && <div><h4>What each metric looks at</h4><dl>{METRICS.map(([k, name]) => <div key={k}><dt>{name}</dt><dd>{guide.dimensions[k]}
      {/* The levels the AI was given for this metric (evaluations from before they existed have none) */}
      {guide.levels?.[k] && <ul className="rec-muted" style={{ margin: '4px 0 0', paddingLeft: 18 }}>{Object.entries(guide.levels[k]).map(([b, t]) => <li key={b}><b>{b}:</b> {t}</li>)}</ul>}</dd></div>)}
      {guide.expected_concepts?.length > 0 && <div><dt>Expected for this role</dt><dd>{guide.expected_concepts.join(', ')}</dd></div>}</dl></div>}
    <div><h4>What the numbers mean</h4><dl>
      <div><dt>9–10 Excellent</dt><dd>Excellent and complete</dd></div><div><dt>7–8 Good</dt><dd>Good answers</dd></div><div><dt>5–6 Adequate</dt><dd>Adequate, with clear gaps</dd></div>
      <div><dt>3–4 Weak</dt><dd>Weak answers</dd></div><div><dt>0–2 Poor</dt><dd>Wrong, or nothing relevant said</dd></div><div><dt>Not enough evidence</dt><dd>The answers did not show enough to judge. It is not a low score</dd></div></dl></div>
    <div><h4>Good to know</h4><ul>
      <li>Each metric is scored on its own. Overall is only the plain average of the metrics that have a score, worked out on this page.</li>
      <li>The accuracy of a question covers that answer only. Technical Accuracy looks at all the answers together and is not the average of them.</li>
      <li>Every score must point to at least one line of the transcript. Open a metric to see the reason and those lines.</li>
      <li>The AI is told to ignore accent, grammar slips, filler words, speaking speed and answer length. It does not see the video, hear the voice or read the resume.</li>
      <li>Evaluating the same interview again can give slightly different numbers.</li></ul></div>
  </>);
}

/** The whole result in one look: the average of the scored metrics, how far to trust it, the top points either way. */
function Glance({ r }: { r: any }) {
  const scored = METRICS.map(([k]) => r.scores[k]?.score).filter((n: any) => typeof n === 'number') as number[];
  const avg = scored.length ? Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 10) / 10 : null;
  const conf = r.assessment_confidence?.level;
  const top = (list: any[] = []) => list.slice(0, 3).map((p) => p.point);
  return (
    <div className="ai-glance">
      <div className="ai-glance-score">
        <span className="rec-muted">Overall</span>
        {avg === null ? <b>Not enough evidence</b> : <><b>{avg}<small>/10</small></b><span className={`ai-chip ${avg >= 7 ? 'ai-chip--good' : avg < 5 ? 'ai-chip--bad' : 'ai-chip--mid'}`}>{band(avg)}</span></>}
        <span className="rec-muted">Average of {scored.length} of 5 metrics</span>
        {conf && <span className={`ai-chip ${conf === 'high' ? 'ai-chip--good' : conf === 'low' ? 'ai-chip--bad' : ''}`}>{cap(conf)} confidence</span>}
      </div>
      <div><h4><i className="ai-dot ai-dot--good" aria-hidden="true" />Strong points</h4>{top(r.strengths).length ? <ul>{top(r.strengths).map((t, i) => <li key={i}>{t}</li>)}</ul> : <p className="rec-muted">None noted.</p>}</div>
      <div><h4><i className="ai-dot ai-dot--bad" aria-hidden="true" />Concerns</h4>{top(r.knowledge_gaps).length ? <ul>{top(r.knowledge_gaps).map((t, i) => <li key={i}>{t}</li>)}</ul> : <p className="rec-muted">None noted.</p>}</div>
    </div>
  );
}

function Results({ ev, history, transcript, questions, seek }: { ev: any; history: any[]; transcript: any; questions: any[]; seek: Seek }) {
  const [tab, setTab] = useState('summary');
  const r = ev.result; const lines: any[] | null = transcript?.status === 'completed' ? transcript.segments : null;
  const tabs = [['summary', 'Summary'], ['questions', `Questions (${r.questions.length})`], ['how', 'How scoring works']];
  // Every panel stays in the page and is only hidden, so an opened answer is still open when coming back
  const panel = (k: string) => ({ role: 'tabpanel', 'aria-label': tabs.find(([x]) => x === k)![1], hidden: tab !== k, className: 'ai-panel' });
  return (<>
    {ev.transcript_changed && <p className="rec-resched">The transcript changed after this evaluation, so it may be out of date.</p>}
    <div className="ai-tabs" role="tablist" aria-label="AI evaluation">{tabs.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{label}</button>)}</div>
    <div {...panel('summary')}>
      <Glance r={r} />
      <div className="ai-top">
        <RadarChart scores={r.scores} />
        <div>{METRICS.map(([k, name]) => <Metric key={k} name={name} s={r.scores[k]} about={ev.guide?.dimensions[k]} seek={seek} />)}<p className="rec-muted ai-tip">Open a metric to see why.</p></div>
      </div>
      <details className="ai-q ai-detail">
        <summary><span className="ai-q-text">All strengths, gaps, areas to improve and follow-up questions</span></summary>
        <div className="ai-q-body">
          <div className="ai-cols">
            <Points title="Strengths" list={r.strengths ?? []} seek={seek} />
            <Points title="Knowledge gaps" list={r.knowledge_gaps ?? []} seek={seek} />
            <Points title="Areas for improvement" list={r.improvement_areas ?? []} seek={seek} />
          </div>
          <FollowUps title="General follow-up questions" list={(r.follow_up_questions ?? []).filter((f: any) => f.position === null)} />
          <div className="ai-cols ai-trust">
            {r.evidence_quality && <div><h4>Evidence quality: {cap(r.evidence_quality.level)}</h4><p>{r.evidence_quality.explanation}</p></div>}
            {r.assessment_confidence && <div><h4>Assessment confidence: {cap(r.assessment_confidence.level)}</h4><p>{r.assessment_confidence.explanation}</p></div>}
          </div>
        </div>
      </details>
    </div>
    <div {...panel('questions')}>
      {r.questions.map((q: any) => <Question key={q.position} q={q} seek={seek} startsAt={questions.find((x) => x.position === q.position)?.video_at ?? null} answer={lines && lines.filter((l) => l.question === q.position)} />)}
    </div>
    <div {...panel('how')}>
      <HowScored guide={ev.guide} />
      <p className="rec-muted">Model {ev.model_used || ev.model} ({ev.provider}) · prompt {ev.prompt_version} · rubric {ev.rubric_version} · evaluated {fmtDateTime(ev.completed_at)}{history.length > 0 && ` · ${history.length} earlier version${history.length > 1 ? 's' : ''}`}</p>
    </div>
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
  if (data?.last_completed?.result && !error && data.status !== 'completed') body = <>{body}<p className="rec-muted">Showing the last completed evaluation meanwhile:</p><Results ev={data.last_completed} history={[]} transcript={transcript} questions={questions} seek={seek} /></>;
  return (
    <section className="ai-eval" aria-label="AI evaluation">
      <div className="ai-head"><h3>AI evaluation</h3>{!error && label && <span className={`rec-pill rec-pill--${tone}`}>{label}</span>}</div>
      <p className="rec-muted" style={{ margin: 0 }}>Made by AI from the transcript and can be wrong. Use it as an aid; people decide.</p>
      {body}
    </section>
  );
}

export default function AiEvaluation({ interviewId, admin, load, ...rest }: { interviewId: number; admin: boolean; load?: () => Promise<any>; transcript?: any; questions?: any[]; seek?: Seek }) {
  const [data, setData] = useState<any>(null); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [tick, setTick] = useState(0);
  const reload = () => setTick((n) => n + 1);
  const message = (e: any, fallback: string) => e?.response?.data?.error || fallback;
  useEffect(() => { setData(null); setError(''); }, [interviewId]);
  useEffect(() => {
    let gone = false; let timer: ReturnType<typeof setTimeout>;
    (load ? load() : api.aiEvaluation(interviewId)).then(({ data: d }) => {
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
