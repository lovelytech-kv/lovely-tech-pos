import { useEffect, useState } from 'react';
import { configureManualServer, ensureApiBaseResolved, resetApiBaseResolution } from '../api/client';
import {
  DISCOVERY_CANDIDATES_EVENT,
  getInjectedMachineRole,
  getLastDiscoveredCandidates,
  MANUAL_VERIFY_ERROR,
  type DiscoveryCandidate,
  type MachineRole,
} from '../services/discovery';
import type { DiscoveryError } from '../services/discovery';

type Phase = 'discovering' | 'ready' | 'failed';

/** Chunk 41 — a CLIENT must never wait forever on identity verification. */
const CLIENT_VERIFY_TIMEOUT_MS = 5000;

function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      const error = new Error(
        `The server was found but its identity could not be verified within ${Math.round(timeoutMs / 1000)} seconds.`,
      ) as DiscoveryError;
      error.code = 'TIMEOUT';
      error.candidatesTried = 0;
      reject(error);
    }, timeoutMs);
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value); },
      (err) => { window.clearTimeout(timer); reject(err); },
    );
  });
}

export function DiscoveryStatus({
  onReady,
  onConfigureManual,
  candidates: candidatesProp,
}: {
  onReady: () => void;
  onConfigureManual: (message?: string) => void;
  candidates?: DiscoveryCandidate[];
}) {
  const [phase, setPhase] = useState<Phase>('discovering');
  const [error, setError] = useState<DiscoveryError | null>(null);
  const [busy, setBusy] = useState(false);
  const [role, setRole] = useState<MachineRole>(() => getInjectedMachineRole());
  const [candidates, setCandidates] = useState<DiscoveryCandidate[]>(
    () => candidatesProp ?? getLastDiscoveredCandidates(),
  );
  const serverStarting = role === 'SERVER';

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

  async function pickCandidate(candidate: DiscoveryCandidate) {
    setBusy(true);
    setError(null);
    try {
      await configureManualServer(candidate.baseUrl);
      setPhase('ready');
      onReady();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not connect to the selected server.';
      const discoveryError = new Error(message) as DiscoveryError;
      discoveryError.code = 'IDENTITY_MISMATCH';
      discoveryError.candidatesTried = 1;
      setError(discoveryError);
      setPhase('failed');
      onConfigureManual(message);
    } finally {
      setBusy(false);
    }
  }

  async function attempt() {
    setBusy(true);
    setError(null);
    try {
      const effectiveRole = getInjectedMachineRole();
      // SERVER startup may take up to 30s while migrations run. A CLIENT (or
      // a manual IP client whose role is not injected yet) is capped at 5s so
      // a stalled identity check cannot leave the boot screen hanging forever.
      await (effectiveRole === 'SERVER'
        ? ensureApiBaseResolved()
        : withDeadline(ensureApiBaseResolved(), CLIENT_VERIFY_TIMEOUT_MS));
      setPhase('ready');
      onReady();
    } catch (err) {
      const discoveryError = (err instanceof Error ? err : new Error(String(err))) as DiscoveryError;
      if (!discoveryError.code) (discoveryError as any).code = 'ALL_UNREACHABLE';
      (discoveryError as any).candidatesTried = (discoveryError as any).candidatesTried ?? 0;
      setError(discoveryError);
      setPhase('failed');
      // Verification failed (e.g. the Shop UUID changed). Do not strand the
      // user on a dead retry loop — offer the manual IP form immediately.
      // A SERVER startup timeout is different: the local backend must start.
      if (
        discoveryError.code === 'IDENTITY_MISMATCH' ||
        (discoveryError.code === 'TIMEOUT' && getInjectedMachineRole() !== 'SERVER')
      ) {
        // Chunk 44 — pass the actionable error through so the manual form
        // opens with the reason instead of a blank IP input.
        onConfigureManual(MANUAL_VERIFY_ERROR);
      }
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const updateRole = () => setRole(getInjectedMachineRole());
    window.addEventListener('ltpos-role-ready', updateRole);
    return () => window.removeEventListener('ltpos-role-ready', updateRole);
  }, []);

  useEffect(() => {
    let alive = true;
    attempt();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function retry() {
    try {
      await resetApiBaseResolution();
    } catch {
      // resetApiBaseResolution already re-resolves; attempt() below covers the retry outcome.
    }
    await attempt();
  }

  if (phase === 'ready') return null;

  const candidateList = candidates.length > 1 ? (
    <div className="discovery-candidates">
      <p className="muted discovery-hint">Multiple servers found — pick one:</p>
      <ul>
        {candidates.map(candidate => (
          <li key={`${candidate.source}|${candidate.host}|${candidate.port}`} className="discovery-candidate-row">
            <span>
              {candidate.host}:{candidate.port}{' '}
              <span className="discovery-source-badge">{candidate.source.toUpperCase()}</span>
            </span>
            {!serverStarting && (
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={() => pickCandidate(candidate)}
              >
                Connect
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  ) : null;

  return (
    <div className="discovery-overlay">
      <div className="discovery-card glass-card">
        {phase === 'discovering' ? (
          <>
            <div className="discovery-spinner" aria-hidden="true" />
            <h2>{serverStarting ? 'Starting Server...' : 'Discovering POS server'}</h2>
            <p className="muted">
              {serverStarting
                ? 'Waiting for the local Lovely Tech POS backend to finish starting (up to 30 seconds)…'
                : 'Looking for the Lovely Tech POS server on the LAN and verifying its identity…'}
            </p>
            {!serverStarting && (
              <>
                <p className="muted discovery-hint">
                  Verification stops automatically after 5 seconds. If the server IP changed, connect manually.
                </p>
                {candidateList}
                <div className="discovery-actions">
                  <button type="button" className="ghost" onClick={() => onConfigureManual()}>
                    Force Manual Connection
                  </button>
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <div className="discovery-error-icon" aria-hidden="true">!</div>
            <h2>{serverStarting ? 'Server did not start' : 'POS server not found'}</h2>
            <p className="muted">
              {serverStarting
                ? 'The local Lovely Tech POS server did not respond. Check the installation log and try again.'
                : 'Automatic LAN discovery could not verify a Lovely Tech POS server.'}
              {error?.code === 'NO_SERVERS'
                ? ' No advertised servers were found on the network.'
                : error?.code === 'IDENTITY_MISMATCH'
                  ? ' A reachable server did not identify itself as a Lovely Tech POS server.'
                  : error?.code === 'TIMEOUT'
                    ? ' Identity verification took too long. Enter the server IP manually to continue.'
                    : serverStarting
                      ? ''
                      : ' Check that the server laptop is on and on the same LAN.'}
            </p>
            {!serverStarting && candidateList}
            <div className="discovery-actions">
              <button className="primary" disabled={busy} onClick={retry}>
                {busy ? 'Retrying…' : serverStarting ? 'Retry Startup' : 'Retry Discovery'}
              </button>
              {!serverStarting && (
                <button className="ghost" disabled={busy} onClick={() => onConfigureManual()}>
                  Force Manual Connection
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}