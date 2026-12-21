// Why work is sent back: a rework counts against the person who did the stage; new changes do not
export type BackChoice = { back_kind: 'rework' | 'new_changes'; back_reason?: string; requested_by?: 'client' | 'internal' };
export type BackKind = BackChoice;
export const NEW_BACK: BackChoice = { back_kind: 'rework', back_reason: 'other' };
const REASONS: [string, string][] = [['missed_requirement', 'Missed a requirement'], ['quality', 'Quality not good enough'], ['wrong_file', 'Wrong file or version'], ['other', 'Other']];
export default function BackKindChoice({ value, onChange }: { value: BackChoice; onChange: (v: BackChoice) => void }) {
  const opt = (v: BackChoice['back_kind'], title: string, hint: string) => (
    <label key={v} style={{ flex: 1, display: 'flex', gap: 8, alignItems: 'flex-start', padding: '8px 10px', borderRadius: 10, cursor: 'pointer',
      border: `1.5px solid ${value.back_kind === v ? 'var(--ink)' : 'var(--sand-border, #e5e7eb)'}`, background: value.back_kind === v ? 'var(--bg-sand-lt, #faf8f4)' : 'transparent' }}>
      <input type="radio" name="back-kind" checked={value.back_kind === v} onChange={() => onChange(v === 'rework' ? NEW_BACK : { back_kind: v, requested_by: 'internal' })} style={{ marginTop: 3 }} />
      <span><b style={{ display: 'block', fontSize: 13 }}>{title}</b><span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{hint}</span></span>
    </label>
  );
  return (
    <div role="radiogroup" aria-label="Why is it going back?" style={{ marginBottom: 8 }}>
      <div className="form-label" style={{ marginBottom: 6 }}>Why is it going back?</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {opt('rework', 'Rework', 'Something was wrong or missed. Counts as a rework for that person.')}
        {opt('new_changes', 'New changes', 'New or changed requirements. Not counted against them.')}
      </div>
      {value.back_kind === 'rework'
        ? <select className="form-input" aria-label="What went wrong" style={{ marginTop: 8 }} value={value.back_reason ?? 'other'} onChange={(e) => onChange({ ...value, back_reason: e.target.value })}>
            {REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        : <select className="form-input" aria-label="Who asked for the changes" style={{ marginTop: 8 }} value={value.requested_by ?? 'internal'} onChange={(e) => onChange({ ...value, requested_by: e.target.value as any })}>
            <option value="internal">Asked for by our team</option><option value="client">Asked for by the client</option></select>}
    </div>
  );
}
