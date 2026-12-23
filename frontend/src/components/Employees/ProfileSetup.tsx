// Profile setup: the details and ID photos each person still has to give. Anything already on file is shown as done
// and is corrected in Employee details below. ID photos: camera or upload, made to fit 1 MB, stored encrypted.
import { useEffect, useRef, useState } from 'react';
import { RiCameraLine, RiUploadLine, RiCheckLine, RiTimeLine } from 'react-icons/ri';
import { employeesApi, hrSelfApi } from '../../services/api';
import Modal from '../UI/Modal';
import { notify } from '../UI/dialogs';

export const KYC_DOCS = ['PAN card (front)', 'PAN card (back)', 'Aadhaar card (front)', 'Aadhaar card (back)'];
const FIELDS: [string, string, string, RegExp, string][] = [
  ['pan', 'PAN number', 'ABCDE1234F', /^[A-Z]{5}[0-9]{4}[A-Z]$/, 'PAN must look like ABCDE1234F'],
  ['aadhaar', 'Aadhaar number', '1234 5678 9012', /^[2-9][0-9]{11}$/, 'Aadhaar must be 12 digits'],
  ['bank_name', 'Bank name', 'HDFC Bank', /.+/, ''],
  ['bank_holder_name', 'Account holder name', 'As on your bank account', /.+/, ''],
  ['bank_account_no', 'Bank account number', '9 to 18 digits', /^[0-9]{9,18}$/, 'Account number must be 9 to 18 digits'],
  ['bank_ifsc', 'IFSC', 'HDFC0001234', /^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC must look like HDFC0001234'],
  ['phone', 'Phone', '10-digit mobile', /^\+?[0-9]{10,13}$/, 'Enter a valid phone number'],
];
const MAX = 1024 * 1024;
const tidy = (k: string, v: string) => k === 'bank_name' || k === 'bank_holder_name' ? v.trim() : v.replace(/\s+/g, '').toUpperCase();

// Images are scaled and re-saved as JPEG until they fit in 1 MB; a PDF must already fit
async function fit(file: Blob): Promise<Blob> {
  if (file.type === 'application/pdf') { if (file.size > MAX) throw new Error('This PDF is over 1 MB. Please take a photo instead.'); return file; }
  const img = await createImageBitmap(file);
  for (const [side, q] of [[2000, 0.85], [1600, 0.8], [1280, 0.75], [1024, 0.7], [800, 0.65]] as const) {
    const k = Math.min(1, side / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    const out: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/jpeg', q));
    if (out.size <= MAX) return out;
  }
  throw new Error('This photo is too large even after compressing. Please try again closer to the card.');
}

function Camera({ title, onShot, onClose }: { title: string; onShot: (b: Blob) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let stream: MediaStream | null = null;
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 } } })
      .then((s) => { stream = s; if (video.current) video.current.srcObject = s; })
      .catch(() => setErr('The camera could not be opened. Allow camera access for loooped.in, or use Upload instead.'));
    return () => stream?.getTracks().forEach((t) => t.stop());
  }, []);
  const shoot = () => {
    const v = video.current!; const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d')!.drawImage(v, 0, 0);
    c.toBlob((b) => b && onShot(b), 'image/jpeg', 0.9);
  };
  return (
    <Modal title={`Take photo · ${title}`} onClose={onClose} size="lg">
      {err ? <p role="alert" style={{ color: 'var(--red)' }}>{err}</p> : <>
        <video ref={video} autoPlay playsInline muted style={{ width: '100%', borderRadius: 'var(--r-sm)', background: '#000', maxHeight: '60vh' }} />
        <p className="page-subtitle" style={{ margin: '8px 0' }}>Hold the card flat, fill the frame, and make sure all text is readable.</p>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={shoot}><RiCameraLine /> Capture</button></div>
      </>}
    </Modal>
  );
}

export default function ProfileSetup({ userId, onAddPhoto }: { userId: number; onAddPhoto: () => void }) {
  const [state, setState] = useState<any>(null);
  const [docs, setDocs] = useState<any[]>([]);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [cam, setCam] = useState<string | null>(null);
  const pick = useRef<HTMLInputElement>(null);
  const pickFor = useRef<string>('');
  const load = () => Promise.all([employeesApi.completion(), hrSelfApi.documents()]).then(([c, d]) => { setState(c.data); setDocs((d.data as any[]).filter((x) => x.user_id === userId)); window.dispatchEvent(new Event('profile-setup-changed')); }).catch(() => setState({ error: true }));
  useEffect(() => { load(); }, []);

  if (!state) return <p className="page-subtitle">Loading…</p>;
  if (state.error) return <p className="page-subtitle">Your profile setup could not be loaded.</p>;
  const missing = new Set(state.missing.map((m: any) => m.key));
  const done = state.total - state.missing.length;
  const todo = FIELDS.filter(([k]) => missing.has(k));
  const errs = Object.fromEntries(todo.map(([k, , , re, msg]) => [k, form[k] && !re.test(tidy(k, form[k])) ? msg : '']));
  const canSave = todo.some(([k]) => form[k]?.trim()) && !Object.values(errs).some(Boolean);

  const save = async () => {
    setBusy('fields');
    try {
      const body = Object.fromEntries(todo.filter(([k]) => form[k]?.trim()).map(([k]) => [k, tidy(k, form[k])]));
      await employeesApi.saveMine(body); setForm({}); notify('Details saved', 'good'); await load();
    } catch (e: any) { notify(e?.response?.data?.error || 'Could not save', 'bad'); }
    finally { setBusy(null); }
  };
  const upload = async (type: string, file: Blob, name: string) => {
    setBusy(type); setCam(null);
    try {
      const b = await fit(file);
      const fd = new FormData(); fd.append('document_type', type); fd.append('category', 'personal');
      fd.append('file', b, b.type === 'application/pdf' ? name.replace(/\.[^.]+$/, '') + '.pdf' : `${type.replace(/[^a-z]+/gi, '-').toLowerCase()}.jpg`);
      await hrSelfApi.uploadDocument(fd); notify(`${type} uploaded`, 'good'); await load();
    } catch (e: any) { notify(e?.response?.data?.error || e?.message || 'Upload failed', 'bad'); }
    finally { setBusy(null); }
  };

  return (
    <div className="ps-setup">
      <div className="ps-setup__head">
        <div><b>Profile setup</b><span>{state.complete ? 'Complete. Thank you.' : `${done} of ${state.total} done`}</span></div>
        <div className="ps-setup__bar"><span style={{ width: `${(done / state.total) * 100}%` }} /></div>
      </div>
      <p className="page-subtitle" style={{ margin: '0 0 14px' }}>Your ID and bank details are encrypted and only you and HR (admins) can see them in full. To correct something already on file, use Edit further down.</p>

      <div className="ps-row">
        <span className="ps-row__l">Profile photo</span>
        {missing.has('avatar') ? <button className="btn-secondary" onClick={onAddPhoto}>Add a profile photo</button> : <span className="ps-ok"><RiCheckLine /> Added</span>}
      </div>

      {todo.length > 0 && <div className="ps-fields">
        {todo.map(([k, label, ph]) => (
          <label key={k} className="ps-field"><span>{label} <i>required</i></span>
            <input className="form-input" value={form[k] ?? ''} placeholder={ph} autoComplete="off" inputMode={['aadhaar', 'bank_account_no', 'phone'].includes(k) ? 'numeric' : undefined}
              onChange={(e) => setForm({ ...form, [k]: e.target.value })} aria-invalid={!!errs[k]} />
            {errs[k] && <small role="alert">{errs[k]}</small>}
          </label>
        ))}
        <div><button className="btn-primary" disabled={!canSave || busy === 'fields'} onClick={save}>{busy === 'fields' ? 'Saving…' : 'Save details'}</button></div>
      </div>}
      {FIELDS.filter(([k]) => !missing.has(k)).length > 0 && <p className="ps-done">On file: {FIELDS.filter(([k]) => !missing.has(k)).map(([, l]) => l).join(', ')}</p>}

      <h4 className="ps-sub">ID card photos <small>front and back, up to 1 MB each</small></h4>
      <div className="ps-docs">
        {KYC_DOCS.map((t) => {
          const d = docs.find((x) => x.document_type === t);
          return (
            <div key={t} className={`ps-doc${d ? ' has' : ''}`}>
              <div className="ps-doc__t">{t}</div>
              <div className="ps-doc__s">{!d ? 'Not added' : d.status === 'verified' ? <span className="ps-ok"><RiCheckLine /> Verified by HR</span> : <span className="ps-wait"><RiTimeLine /> Added · waiting for HR</span>}</div>
              {d?.status !== 'verified' && <div className="ps-doc__a">
                <button className="btn-secondary" disabled={!!busy} onClick={() => setCam(t)}><RiCameraLine /> {d ? 'Retake' : 'Take photo'}</button>
                <button className="btn-secondary" disabled={!!busy} onClick={() => { pickFor.current = t; pick.current?.click(); }}><RiUploadLine /> Upload</button>
              </div>}
              {busy === t && <div className="ps-doc__s">Uploading…</div>}
            </div>
          );
        })}
      </div>
      <input ref={pick} type="file" accept="image/jpeg,image/png,application/pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(pickFor.current, f, f.name); }} />
      {cam && <Camera title={cam} onClose={() => setCam(null)} onShot={(b) => upload(cam, b, 'photo.jpg')} />}
    </div>
  );
}
