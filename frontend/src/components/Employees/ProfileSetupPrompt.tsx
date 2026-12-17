// Asks each person once to complete their profile setup, and flags it on the dashboard until it is complete.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { RiShieldUserLine } from 'react-icons/ri';
import { employeesApi } from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import Modal from '../UI/Modal';

export function useProfileSetup() {
  const { user } = useAuth();
  const staff = !!user && user.role !== 'client';
  const [state, setState] = useState<{ complete: boolean; missing: { key: string; label: string }[]; total: number } | null>(null);
  useEffect(() => {
    if (!staff) return;
    const load = () => employeesApi.completion().then((r) => setState(r.data)).catch(() => undefined);
    load();
    window.addEventListener('profile-setup-changed', load);
    return () => window.removeEventListener('profile-setup-changed', load);
  }, [staff, user?.id]);
  return staff ? state : null;
}

export const SETUP_URL = '/settings?section=employee';

export default function ProfileSetupPrompt() {
  const { user } = useAuth();
  const state = useProfileSetup();
  const nav = useNavigate();
  const key = `profile-setup-prompted:${user?.id}`;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (state && !state.complete && !localStorage.getItem(key)) { setOpen(true); localStorage.setItem(key, String(Date.now())); }
  }, [state?.complete, key]);
  if (!open || !state) return null;
  return (
    <Modal title="Complete your profile setup" onClose={() => setOpen(false)}>
      <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
        <RiShieldUserLine size={34} style={{ color: 'var(--blue)', flex: 'none' }} aria-hidden />
        <div>
          <p style={{ margin: '0 0 8px' }}>Please add the details HR needs for payroll and records. It takes about 3 minutes.</p>
          <p className="page-subtitle" style={{ margin: '0 0 8px' }}>Still needed ({state.missing.length}): {state.missing.map((m) => m.label).join(', ')}.</p>
          <p className="page-subtitle" style={{ margin: 0 }}>Your ID and bank details are encrypted. Only you and HR can see them.</p>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
        <button className="btn-secondary" onClick={() => setOpen(false)}>Later</button>
        <button className="btn-primary" onClick={() => { setOpen(false); nav(SETUP_URL); }}>Complete now</button>
      </div>
    </Modal>
  );
}

export function ProfileSetupBanner() {
  const state = useProfileSetup();
  const nav = useNavigate();
  if (!state || state.complete) return null;
  const done = state.total - state.missing.length;
  return (
    <div className="card ps-banner" role="status">
      <RiShieldUserLine size={22} aria-hidden />
      <div><b>Your profile setup is incomplete</b><span>{done} of {state.total} done · still needed: {state.missing.slice(0, 4).map((m) => m.label).join(', ')}{state.missing.length > 4 ? ` and ${state.missing.length - 4} more` : ''}</span></div>
      <button className="btn-primary" onClick={() => nav(SETUP_URL)}>Complete now</button>
    </div>
  );
}
