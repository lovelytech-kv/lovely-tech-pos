import { useEffect, useState } from 'react';
import { CLOCK_DRIFT_WARN_MS, getTimeStatus, subscribeTimeStatus, type TimeStatus } from '../lib/time';

/**
 * Small, non-blocking warning when this machine's clock differs from the POS
 * server by more than the configured threshold. It is a fixed overlay so it
 * never shifts the existing layout, and it uses theme CSS variables so it is
 * readable in both light and dark themes.
 */
export function ClockDriftBanner() {
  const [status, setStatus] = useState<TimeStatus>(getTimeStatus);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => subscribeTimeStatus(setStatus), []);

  if (dismissed || !status.synced) return null;
  const drift = status.offsetMs;
  if (Math.abs(drift) <= CLOCK_DRIFT_WARN_MS) return null;

  const minutes = Math.max(1, Math.round(Math.abs(drift) / 60000));
  const direction = drift > 0 ? 'behind' : 'ahead of';

  return (
    <div className="clock-drift-banner" role="status" aria-live="polite">
      <span className="clock-drift-icon" aria-hidden="true">!</span>
      <span>
        This computer is about <b>{minutes} minute{minutes === 1 ? '' : 's'}</b> {direction} the server clock.
        Business dates use server time.
      </span>
      <button
        type="button"
        className="clock-drift-dismiss"
        onClick={() => setDismissed(true)}
        aria-label="Dismiss clock warning"
      >
        Dismiss
      </button>
    </div>
  );
}
