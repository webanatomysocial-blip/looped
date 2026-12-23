import { ReactNode } from 'react';
import { RiCloseLine } from 'react-icons/ri';
import '../../css/UI/Modal.css';

interface ModalProps {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  /** false: a click outside does not close it (forms, so typed work is not lost) */
  dismissible?: boolean;
  /** Small line above the title */
  label?: ReactNode;
  /** Line under the title */
  note?: ReactNode;
  /** Buttons, always in reach at the bottom */
  footer?: ReactNode;
}

export default function Modal({ title, onClose, children, size = 'md', dismissible = true, label, note, footer }: ModalProps) {
  return (
    <div className="modal-overlay">
      <div className="modal-backdrop" onClick={dismissible ? onClose : undefined} />
      <div className={`modal-box modal-box--${size}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
        <div className="modal-header">
          <div style={{ minWidth: 0 }}>
            {label && <p className="modal-label">{label}</p>}
            <h2>{title}</h2>
            {note && <p className="modal-note">{note}</p>}
          </div>
          <button type="button" onClick={onClose} className="modal-close-btn" aria-label="Close">
            <RiCloseLine size={15} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-actions">{footer}</div>}
      </div>
    </div>
  );
}
