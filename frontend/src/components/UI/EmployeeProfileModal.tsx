import { useEffect, useState } from 'react';
import { usersApi } from '../../services/api';
import { tone } from './Avatar';
import Modal from './Modal';

interface Props {
  userId: number;
  onClose: () => void;
}

interface Profile {
  id: number;
  name: string;
  role: string;
  categories: string | null;
  avatar_color: string;
  avatar_url: string | null;
  pod: string | null;
  pod_manager: string | null;
  overdue_tasks: number;
  achievements: number;
  escalations?: { confirmed: number; pending: number } | null;
  certificates: string[];
  awards: string[];
}

export default function EmployeeProfileModal({ userId, onClose }: Props) {
  const [profile, setProfile] = useState<Profile | null>(null);

  useEffect(() => {
    usersApi.getProfile(userId).then(r => setProfile(r.data)).catch(() => {});
  }, [userId]);

  const nameParts = (profile?.name ?? '').split(' ');
  const initials = nameParts.filter(Boolean).map(p => p[0]).join('').toUpperCase().slice(0, 2);

  const role = profile?.categories ?? (profile?.role ? profile.role.charAt(0).toUpperCase() + profile.role.slice(1) : '—');
  return (
    <Modal title={profile?.name ?? 'Loading…'} note={profile ? role : undefined} onClose={onClose} footer={<button className="btn-secondary" onClick={onClose}>Close</button>}>
      {profile && <>
        <div className="person">
          <span className="person__pic" style={profile.avatar_url ? undefined : tone(profile.name)}>{profile.avatar_url ? <img src={profile.avatar_url} alt="" /> : initials}</span>
          <dl>
            <div><dt>Pod manager</dt><dd>{profile.pod_manager ?? '—'}</dd></div>
            <div><dt>Role</dt><dd>{role}</dd></div>
            {profile.pod && <div><dt>Pod</dt><dd>{profile.pod.toUpperCase()}</dd></div>}
          </dl>
        </div>
        <div className="fact-row">
          <div><small>Overdue tickets</small><b style={{ color: 'var(--red)' }}>{profile.overdue_tasks ?? '—'}</b></div>
          {profile.escalations && <div><small>{profile.escalations.pending ? `Escalations (+${profile.escalations.pending} to review)` : 'Escalations'}</small><b>{profile.escalations.confirmed}</b></div>}
          <div><small>Achievements</small><b style={{ color: 'var(--green)' }}>{profile.achievements ?? '—'}</b></div>
        </div>
        <p className="modal-hint">Certificates and awards are coming soon.</p>
      </>}
    </Modal>
  );
}
