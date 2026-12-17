import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { EMPTY_UPDATE_STATUS, type UpdateStatus } from '../../services/systemStatus';

export function UpdateAvailableWidget({
  isAdmin,
  onClose,
}: {
  isAdmin: boolean;
  onClose?: () => void;
}) {
  const [status, setStatus] = useState<UpdateStatus>(EMPTY_UPDATE_STATUS);

  useEffect(() => {
    if (!isAdmin) return;
    let alive = true;
    (async () => {
      try {
        const result = await api<UpdateStatus>('/system/update-status');
        if (alive) setStatus({ ...EMPTY_UPDATE_STATUS, ...result });
      } catch {
        // Advisory only: the dashboard must never fail because GitHub is unreachable.
      }
    })();
    return () => { alive = false; };
  }, [isAdmin]);

  if (!isAdmin || !status.update_available || !status.latest_version) return null;

  return (
    <div className="surface-card update-available-widget" role="status">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
          <span className="update-available-icon"><Icon name="download" size={18} /></span>
          <h3 style={{ margin: 0, fontSize: 'var(--text-sm)', fontWeight: 700, letterSpacing: '-0.02em' }}>Update Available</h3>
        </div>
        {onClose && (
          <button
            type="button"
            className="icon-button"
            aria-label="Hide Update Available"
            onClick={onClose}
            style={{ width: '26px', height: '26px' }}
          >
            <Icon name="close-x" size={15} />
          </button>
        )}
      </div>
      <p style={{ margin: '0.65rem 0 0', fontSize: 'var(--text-sm)', color: 'var(--text)' }}>
        Lovely Tech POS <b>{status.latest_version}</b> is available. You are on <b>v{status.current_version}</b>.
      </p>
      {status.release_notes_excerpt && (
        <p className="muted" style={{ margin: '0.35rem 0 0', fontSize: 'var(--text-xs)' }}>
          {status.release_notes_excerpt}
        </p>
      )}
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.7rem' }}>
        {status.release_url && (
          <a href={status.release_url} target="_blank" rel="noreferrer" className="btn-secondary">
            View Release Notes
          </a>
        )}
      </div>
    </div>
  );
}

export default UpdateAvailableWidget;
