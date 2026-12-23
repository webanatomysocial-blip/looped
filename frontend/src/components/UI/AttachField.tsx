import { useState } from 'react';
import { Link2, Paperclip, X } from 'lucide-react';
import AttachmentMeta from './AttachmentMeta';
import '../../css/UI/Modal.css';

type File_ = { id: number; type: string; name: string; url: string; [k: string]: any };
interface Props {
  files: File_[];
  link: string;
  setLink: (v: string) => void;
  onAddLink: () => void;
  onFile: (f: File) => Promise<unknown>;
  onRemove: (id: number) => void;
}

/** Links and files on a ticket: what is attached, then a link box and an upload box */
export default function AttachField({ files, link, setLink, onAddLink, onFile, onRemove }: Props) {
  const [uploading, setUploading] = useState(false);
  const upload = async (f?: File) => {
    if (!f) return;
    setUploading(true);
    try { await onFile(f); } finally { setUploading(false); }
  };
  return (
    <div>
      {files.length > 0 && (
        <div className="pick-list" style={{ marginBottom: 8 }}>
          {files.map((d) => (
            <div key={d.id} className="pick">
              {d.type === 'file' ? <Paperclip size={15} /> : <Link2 size={15} />}
              <span><a href={d.url} target="_blank" rel="noopener noreferrer">{d.name || d.url}</a><AttachmentMeta d={d} /></span>
              <button type="button" className="icon-action" aria-label={`Remove ${d.name || d.url}`} onClick={() => onRemove(d.id)}><X size={14} /></button>
            </div>
          ))}
        </div>
      )}
      <div className="field-join">
        <input className="form-input" aria-label="Link to the work" placeholder="Paste a Drive, Figma or web link" value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') onAddLink(); }} />
        <button type="button" className="btn-secondary" onClick={onAddLink} disabled={!link.trim()}><Link2 size={15} /> Add link</button>
      </div>
      <label className="drop-field">
        <Paperclip size={16} /> {uploading ? 'Uploading…' : 'Upload a file'}
        <input type="file" disabled={uploading} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
      </label>
    </div>
  );
}
