import { useEffect, useState } from 'react';
import {
  getServerStatus,
  probeServerHealth,
  subscribeServerStatus,
  type ServerStatus,
} from '../api/client';

/**
 * Global "server offline" banner. Reachability is tracked in src/api/client.ts
 * (network error / timeout => offline). This component only displays the state
 * and probes /health every 15s while offline. It never refetches business data
 * and never routes writes to a local fallback.
 */
export function ServerStatusBanner() {
  const [status, setStatus] = useState<ServerStatus>(getServerStatus);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => subscribeServerStatus(setStatus), []);

  useEffect(() => {
    if (status !== 'offline') return;
    const timer = window.setInterval(() => {
      void probeServerHealth();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [status]);

  if (status !== 'offline') return null;

  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await probeServerHealth();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="server-offline-banner" role="alert" aria-live="assertive">
      <span className="server-offline-dot" aria-hidden="true" />
      <span>Server offline — retrying…</span>
      <button
        type="button"
        className="server-offline-retry"
        onClick={retry}
        disabled={retrying}
      >
        {retrying ? 'Retrying…' : 'Retry'}
      </button>
    </div>
  );
}
