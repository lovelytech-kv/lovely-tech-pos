import { useEffect, useState } from 'react';
import { configureManualServer } from '../api/client';
import {
  DISCOVERY_CANDIDATES_EVENT,
  getLastDiscoveredCandidates,
  type DiscoveryCandidate,
} from '../services/discovery';
import { Icon } from './Icon';

export function AdminManualServerPanel({
  onConfigured,
  onBack,
  onRetry,
  initialError,
  candidates: candidatesProp,
}: {
  onConfigured: (identity?: Record<string, string> | null) => void;
  onBack: () => void;
  onRetry: () => Promise<void>;
  initialError?: string;
  candidates?: DiscoveryCandidate[];
}) {
  const [input, setInput] = useState('');
  const [error, setError] = useState(initialError ?? '');
  const [busy, setBusy] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [identity, setIdentity] = useState<Record<string, string> | null>(null);
  const [candidates, setCandidates] = useState<DiscoveryCandidate[]>(
    () => candidatesProp ?? getLastDiscoveredCandidates(),
  );

  useEffect(() => {
    if (candidatesProp) setCandidates(candidatesProp);
  }, [candidatesProp]);

  useEffect(() => {
    const updateCandidates = (event: Event) => {
      const detail = (event as CustomEvent<DiscoveryCandidate[]>).detail;
      if (Array.isArray(detail)) setCandidates(detail);
    };
    window.addEventListener(DISCOVERY_CANDIDATES_EVENT, updateCandidates);
    return () => window.removeEventListener(DISCOVERY_CANDIDATES_EVENT, updateCandidates);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setIdentity(null);
    if (!input.trim()) {
      setError('Enter a server URL or host:port.');
      return;
    }
    setBusy(true);
    setVerifying(true);
    try {
      const result = await configureManualServer(input);
      setIdentity(result.identity ?? null);
      setBusy(false);
      onConfigured(result.identity ?? null);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Manual configuration failed.';
      setError(message);
      setBusy(false);
    } finally {
      setVerifying(false);
    }
  }

  return (
    <div className="discovery-overlay">
      <div className="discovery-card glass-card admin-manual-panel">
        <div className="discovery-panel-head">
          <div>
            <span className="eyebrow">ADMIN · SERVER SETUP</span>
            <h2>Manual server configuration</h2>
            <p className="muted">
              Automatic discovery failed. Enter the POS server address. This control is Admin-only.
            </p>
          </div>
          <button className="ghost" onClick={onBack}><Icon name="arrow-left" size={15} /> Back</button>
        </div>

        <form className="manual-form" onSubmit={submit}>
          <label>
            Server address
            <input
              autoFocus
              placeholder="http://192.168.1.50:8000 or 192.168.1.50:8000"
              value={input}
              onChange={e => setInput(e.target.value)}
              spellCheck={false}
            />
          </label>
          <small className="muted">Enter a full URL or host:port. A reachable HTTP response alone is not enough.</small>
          {error && <div className="error manual-error" role="alert">{error}</div>}
          {identity && (
            <div className="manual-verified">
              <span className="status-good"><Icon name="dot" size={12} /> Verified Lovely Tech POS server</span>
              <div className="identity-grid">
                {(['product', 'instance_id', 'protocol_version', 'api_version', 'app_version', 'branch_code'] as const).map(field => (
                  <div key={field}>
                    <small className="muted">{field}</small>
                    <b>{identity[field] || '—'}</b>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="manual-actions">
            <button className="primary" type="submit" disabled={busy || verifying}>
              {verifying ? 'Verifying…' : busy ? 'Saving…' : 'Connect to server'}
            </button>
            <button className="ghost" type="button" disabled={busy} onClick={onBack}>
              Cancel
            </button>
          </div>
        </form>

        {candidates.length > 1 && (
          <div className="discovery-candidates">
            <p className="muted discovery-hint">Discovered servers — pick one to fill the address:</p>
            <ul>
              {candidates.map(candidate => (
                <li key={`${candidate.source}|${candidate.host}|${candidate.port}`} className="discovery-candidate-row">
                  <span>
                    {candidate.host}:{candidate.port}{' '}
                    <span className="discovery-source-badge">{candidate.source.toUpperCase()}</span>
                  </span>
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy || verifying}
                    onClick={() => setInput(candidate.baseUrl)}
                  >
                    Use
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="manual-footer">
          <button className="ghost" onClick={() => { onRetry().catch(() => {}); }}>
            Retry automatic discovery
          </button>
        </div>
      </div>
    </div>
  );
}