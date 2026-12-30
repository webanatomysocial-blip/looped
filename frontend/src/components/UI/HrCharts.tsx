// Small SVG/CSS charts for the HR pages (no chart library): KPI tiles, stacked columns, a donut and ranked bars.
import { useState, ReactNode } from 'react';
import '../../css/pages/Hr.css';
import '../../css/pages/HrCharts.css';

export type Series = { key: string; label: string; color: string };

// Same stat cards as the other HR pages: tinted icon tile, big number, label, hint
const tint = (c: string) => `color-mix(in srgb, ${c} 14%, transparent)`;
export function Kpis({ items, active, onPick }: { items: { label: string; value: string; hint?: string; color: string; icon: ReactNode }[]; active?: string | null; onPick?: (label: string) => void }) {
  return (
    <div className="hr-stats">
      {items.map((k) => {
        const body = <>
          <div className="hr-stat__icon" style={{ background: tint(k.color), color: k.color }}>{k.icon}</div>
          <div className="hr-stat__value">{k.value}</div>
          <div className="hr-stat__label">{k.label}</div>
          {k.hint && <div className="hr-stat__hint">{k.hint}</div>}
        </>;
        return onPick
          ? <button key={k.label} type="button" className={`card hr-stat hr-stat--btn${active === k.label ? ' is-on' : ''}`} style={active === k.label ? { borderColor: k.color, boxShadow: `0 0 0 2px ${tint(k.color)}` } : undefined} aria-pressed={active === k.label} onClick={() => onPick(k.label)}>{body}</button>
          : <div key={k.label} className="card hr-stat">{body}</div>;
      })}
    </div>
  );
}

// One column per item, its parts stacked; hover shows the numbers
export function StackedColumns({ data, series, height = 160, format = String }: {
  data: { label: string; values: Record<string, number> }[]; series: Series[]; height?: number; format?: (n: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => series.reduce((n, s) => n + (d.values[s.key] || 0), 0)));
  const h = hover != null ? data[hover] : null;
  return (
    <div>
      <div className="hrc-cols" style={{ height }}>
        {data.map((d, i) => (
          <div key={d.label + i} className="hrc-col" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
            title={`${d.label}: ${series.map((s) => `${s.label} ${format(d.values[s.key] || 0)}`).join(', ')}`}>
            <div className="hrc-col__stack" style={{ opacity: hover == null || hover === i ? 1 : 0.45 }}>
              {series.map((s) => (d.values[s.key] ? <div key={s.key} style={{ height: `${(d.values[s.key] / max) * 100}%`, background: s.color }} /> : null))}
            </div>
            <div className="hrc-col__label">{d.label}</div>
          </div>
        ))}
      </div>
      <div className="hrc-legend">
        {h ? <b>{h.label}:</b> : null}
        {series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}{h ? ` ${format(h.values[s.key] || 0)}` : ''}</span>)}
      </div>
    </div>
  );
}

export function Donut({ parts, center, sub }: { parts: { label: string; value: number; color: string }[]; center: string; sub?: string }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  const r = 52, c = 2 * Math.PI * r;
  let off = 0;
  return (
    <div className="hrc-donut">
      <svg viewBox="0 0 140 140" width="140" height="140" role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join(', ')}>
        <circle cx="70" cy="70" r={r} fill="none" stroke="var(--border, #eee)" strokeWidth="16" />
        {total > 0 && parts.filter((p) => p.value > 0).map((p) => {
          const len = (p.value / total) * c;
          const el = <circle key={p.label} cx="70" cy="70" r={r} fill="none" stroke={p.color} strokeWidth="16" strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-off} transform="rotate(-90 70 70)"><title>{`${p.label}: ${p.value}`}</title></circle>;
          off += len; return el;
        })}
        <text x="70" y="68" textAnchor="middle" fontSize="22" fontWeight="800" fill="var(--ink)">{center}</text>
        {sub && <text x="70" y="88" textAnchor="middle" fontSize="11" fill="var(--ink-muted)">{sub}</text>}
      </svg>
      <div className="hrc-donut__list">
        {parts.map((p) => (
          <div key={p.label}><i style={{ background: p.color }} />{p.label}<b>{p.value}</b><small>{total ? Math.round((p.value / total) * 100) : 0}%</small></div>
        ))}
      </div>
    </div>
  );
}

export function RankBars({ rows, color, format = String, empty = 'Nothing to show', onPick }: { rows: { label: string; value: number }[]; color: string; format?: (n: number) => string; empty?: string; onPick?: (i: number) => void }) {
  if (!rows.length) return <p className="hrc-empty">{empty}</p>;
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className="hrc-rank">
      {rows.map((r, i) => (
        <div key={`${r.label}${i}`} className={`hrc-rank__row${onPick ? ' hrc-rank__row--btn' : ''}`} {...(onPick ? { role: 'button', tabIndex: 0, title: `Open ${r.label}`, onClick: () => onPick(i), onKeyDown: (e: any) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(i); } } } : {})}>
          <span className="hrc-rank__name" title={r.label}>{r.label}</span>
          <span className="hrc-rank__track"><span style={{ width: `${(r.value / max) * 100}%`, background: color }} /></span>
          <b>{format(r.value)}</b>
        </div>
      ))}
    </div>
  );
}
