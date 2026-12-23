// Admins: everyone's profile setup at a glance. ID photos can be opened and verified right here.
import { useEffect, useMemo, useState } from 'react';
import { RiCheckLine, RiTimeLine, RiCloseLine, RiSearchLine, RiContactsBook2Line } from 'react-icons/ri';
import { employeesApi, hrSelfApi } from '../../services/api';
import Avatar from '../UI/Avatar';
import Modal from '../UI/Modal';
import { notify } from '../UI/dialogs';
import { KYC_DOCS } from './ProfileSetup';

type Row = { id: number; name: string; email: string; role: string; pod: string | null; avatar_color: string; avatar_url: string | null;
  complete: boolean; total: number; missing: { key: string; label: string }[]; docs: { id: number; document_type: string; status: string; filename: string }[] };
type Filter = 'all' | 'incomplete' | 'verify' | 'complete';
const SHORT: Record<string, string> = { 'PAN card (front)': 'PAN F', 'PAN card (back)': 'PAN B', 'Aadhaar card (front)': 'Aadh F', 'Aadhaar card (back)': 'Aadh B' };

export default function SetupOverview({ onOpenHr }: { onOpenHr: (u: Row) => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState('');
  const [filter, setFilter] = useState<Filter>('incomplete');
  const [q, setQ] = useState('');
  const [view, setView] = useState<{ row: Row; doc: Row['docs'][number]; url: string; pdf: boolean } | null>(null);
  const load = () => employeesApi.setupOverview().then((r) => setRows(r.data)).catch((e) => setErr(e?.response?.data?.error || 'Could not load'));
  useEffect(() => { load(); }, []);
  useEffect(() => () => { if (view) URL.revokeObjectURL(view.url); }, [view]);

  const waiting = (r: Row) => r.docs.filter((d) => d.status === 'pending').length;
  const shown = useMemo(() => (rows ?? []).filter((r) =>
    (filter === 'all' || (filter === 'incomplete' && !r.complete) || (filter === 'complete' && r.complete) || (filter === 'verify' && waiting(r) > 0))
    && (!q || `${r.name} ${r.email}`.toLowerCase().includes(q.toLowerCase()))), [rows, filter, q]);

  const open = async (row: Row, doc: Row['docs'][number]) => {
    try {
      const r = await hrSelfApi.fileBlob(`documents/${doc.id}/file`);
      const pdf = /\.pdf$/i.test(doc.filename);
      setView({ row, doc, pdf, url: URL.createObjectURL(new Blob([r.data], { type: pdf ? 'application/pdf' : 'image/jpeg' })) });
    } catch { notify('Could not open this photo', 'bad'); }
  };
  const verify = async () => {
    if (!view) return;
    try { await hrSelfApi.updateDocument(view.doc.id, { status: 'verified' }); notify(`${view.doc.document_type} verified`, 'good'); setView(null); load(); }
    catch (e: any) { notify(e?.response?.data?.error || 'Could not verify', 'bad'); }
  };

  if (err) return <p className="hr-empty is-loading" style={{ color: 'var(--red)' }}>{err}</p>;
  if (!rows) return <p className="hr-empty is-loading">Loading…</p>;
  const counts = { all: rows.length, complete: rows.filter((r) => r.complete).length, incomplete: rows.filter((r) => !r.complete).length, verify: rows.filter((r) => waiting(r) > 0).length };

  return (
    <div className="so">
      <div className="so-kpis">
        <div><b>{counts.complete}</b><span>Complete</span></div>
        <div><b className="red">{counts.incomplete}</b><span>Incomplete</span></div>
        <div><b className="amber">{rows.reduce((s, r) => s + waiting(r), 0)}</b><span>ID photos to verify</span></div>
        <div><b>{rows.length ? Math.round((counts.complete / rows.length) * 100) : 0}%</b><span>Of staff done</span></div>
      </div>
      <div className="so-bar">
        <div className="filter-bar" role="tablist" aria-label="Show">
          {([['incomplete', 'Incomplete'], ['verify', 'To verify'], ['complete', 'Complete'], ['all', 'Everyone']] as [Filter, string][]).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={filter === k} className={`filter-tab${filter === k ? ' active' : ''}`} onClick={() => setFilter(k)}>{l} <span className="so-n">{counts[k]}</span></button>
          ))}
        </div>
        <label className="so-search"><RiSearchLine aria-hidden /><input placeholder="Search people" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people" /></label>
      </div>

      {!shown.length ? <p className="hr-empty">{filter === 'incomplete' ? 'Everyone has completed their profile setup.' : filter === 'verify' ? 'No ID photos waiting.' : 'No one here.'}</p> : (
        <div className="so-table" role="table">
          <div className="so-tr so-th" role="row"><span>Person</span><span>Progress</span><span>Still needed</span><span>ID photos</span><span /></div>
          {shown.map((r) => {
            const done = r.total - r.missing.length;
            const fields = r.missing.filter((m) => !m.key.startsWith('doc:'));
            return (
              <div key={r.id} className="so-tr" role="row">
                <span className="so-who"><Avatar name={r.name} color={r.avatar_color} avatarUrl={r.avatar_url} size="md" /><span><b>{r.name}</b><small>{r.role}{r.pod ? ` · ${r.pod === 'pod1' ? 'Pod 1' : 'Pod 2'}` : ''}</small></span></span>
                <span className="so-prog"><span className="so-prog__bar"><span style={{ width: `${(done / r.total) * 100}%`, background: r.complete ? 'var(--green)' : done / r.total >= 0.5 ? 'var(--blue)' : 'var(--orange)' }} /></span><small>{r.complete ? 'Complete' : `${done} of ${r.total}`}</small></span>
                <span className="so-miss">{fields.length ? <>{fields.slice(0, 3).map((m) => <i key={m.key}>{m.label}</i>)}{fields.length > 3 && <i className="more">+{fields.length - 3}</i>}</> : <em>Details done</em>}</span>
                <span className="so-docs">{KYC_DOCS.map((t) => {
                  const d = r.docs.find((x) => x.document_type === t);
                  const cls = !d ? 'none' : d.status === 'verified' ? 'ok' : 'wait';
                  const label = `${t}: ${!d ? 'not added' : d.status === 'verified' ? 'verified' : 'waiting for you to verify'}`;
                  return <button key={t} type="button" className={`so-doc ${cls}`} title={label} aria-label={label} disabled={!d} onClick={() => d && open(r, d)}>
                    {cls === 'ok' ? <RiCheckLine aria-hidden /> : cls === 'wait' ? <RiTimeLine aria-hidden /> : <RiCloseLine aria-hidden />}{SHORT[t]}
                  </button>;
                })}</span>
                <span><button type="button" className="btn-secondary so-hr" onClick={() => onOpenHr(r)}><RiContactsBook2Line aria-hidden /> HR details</button></span>
              </div>
            );
          })}
        </div>
      )}

      {view && (
        <Modal title={`${view.doc.document_type} · ${view.row.name}`} onClose={() => setView(null)} size="lg">
          <div className="so-view">{view.pdf ? <iframe title={view.doc.document_type} src={view.url} /> : <img src={view.url} alt={`${view.doc.document_type} of ${view.row.name}`} />}</div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
            <button className="btn-secondary" onClick={() => setView(null)}>Close</button>
            {view.doc.status !== 'verified' ? <button className="btn-primary" onClick={verify}><RiCheckLine /> Verify</button> : <span className="ps-ok"><RiCheckLine /> Verified</span>}
          </div>
        </Modal>
      )}
    </div>
  );
}
