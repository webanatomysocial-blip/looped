import { Dispatch, SetStateAction } from 'react';
import { Check } from 'lucide-react';
import { tasksApi } from '../../services/api';
import AttachField from './AttachField';
import Modal from './Modal';

type Deliverable = { id: number; type: string; name: string; url: string };
interface Props {
  task: { id: number; title: string };
  checklist?: { id: number; text: string; completed: boolean }[];
  onToggle?: (idx: number) => void;
  files: Deliverable[];
  setFiles: Dispatch<SetStateAction<Deliverable[]>>;
  /** Kept by the page: a link typed but not added is still saved on confirm */
  link: string;
  setLink: (v: string) => void;
  note?: string;
  setNote?: (v: string) => void;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** "Mark as done", the same on the dashboard, Tickets and XLR8 */
export default function DoneDialog({ task, checklist = [], onToggle, files, setFiles, link, setLink, note, setNote, busy, onConfirm, onClose }: Props) {
  const left = checklist.filter((i) => !i.completed).length;
  const addLink = async () => {
    if (!link.trim()) return;
    const res = await tasksApi.addDeliverableLink(task.id, link.trim());
    setFiles((prev) => [...prev, res.data]);
    setLink('');
  };
  return (
    <Modal label="Mark as done" title={task.title} onClose={onClose}
      note={checklist.length ? `${checklist.length - left} of ${checklist.length} checklist items done` : 'Have you completed everything for this ticket?'}
      footer={<>
        <button type="button" className="btn-secondary" onClick={onClose}>Go back</button>
        <button type="button" className="btn-primary" onClick={onConfirm} disabled={busy || left > 0}><Check size={16} /> {busy ? 'Saving…' : 'Mark as done'}</button>
      </>}>
      {checklist.length > 0 && (
        <div className="modal-form-row">
          <span className="form-label">Checklist</span>
          <div className="pick-list">
            {checklist.map((item, idx) => (
              <label key={item.id} className={`pick${item.completed ? ' pick--done' : ''}`}>
                <input type="checkbox" checked={item.completed} onChange={() => onToggle?.(idx)} /> <span>{item.text}</span>
              </label>
            ))}
          </div>
          {left > 0 && <p className="modal-hint" role="status">Tick the remaining {left === 1 ? 'item' : `${left} items`} to mark this as done.</p>}
        </div>
      )}
      <div className="modal-form-row">
        <span className="form-label">Deliverables <small>(optional)</small></span>
        <AttachField files={files} link={link} setLink={setLink} onAddLink={addLink}
          onFile={async (f) => { const res = await tasksApi.addDeliverableFile(task.id, f); setFiles((prev) => [...prev, res.data]); }}
          onRemove={async (id) => { await tasksApi.deleteDeliverable(task.id, id); setFiles((prev) => prev.filter((x) => x.id !== id)); }} />
      </div>
      {setNote && (
        <div>
          <label className="form-label" htmlFor="done-note">Note for the reviewer <small>(optional)</small></label>
          <textarea id="done-note" className="form-input" rows={3} maxLength={2000} placeholder="Anything they should know" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      )}
    </Modal>
  );
}
