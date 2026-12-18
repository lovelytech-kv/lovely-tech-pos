import { useEffect } from 'react';
import { Icon } from '../../components/Icon';
import { Modal } from '../../ui/Modal';
import { BrandManager, PhoneModelManager } from './BrandModelManager';

export function BrandModelManagerModal({
  onClose,
  onChanged,
}: {
  onClose: () => void;
  onChanged?: () => Promise<void> | void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <Modal ariaLabel="Manage Brands and Phone Models" onBackdropClick={onClose}>
      <div className="modal-card modal-card-wide" role="document">
        <div className="modal-header">
          <div>
            <h3>Brands &amp; Phone Models</h3>
            <p className="muted" style={{ margin: '0.2rem 0 0', fontSize: 'var(--text-xs)' }}>
              Dynamic brands and phone models used by the item master.
            </p>
          </div>
          <button type="button" className="modal-close" aria-label="Close" onClick={onClose}>
            <Icon name="close-x" size={18} />
          </button>
        </div>
        <div className="modal-body">
          <div className="category-manager-grid">
            <BrandManager onChanged={onChanged} />
            <PhoneModelManager onChanged={onChanged} />
          </div>
        </div>
      </div>
    </Modal>
  );
}
