import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { api, checkServerHealth, currentUser } from '../../api/client';
import {
  getLocalServerApiBaseUrl,
  getMachineRole,
  isTauriEnvironment,
} from '../../services/discovery';
import { Icon } from '../../components/Icon';
import { Modal } from '../../ui/Modal';
import { toast } from '../../ui/toast';

type BackendStatus = 'checking' | 'running' | 'stopped' | 'error';
type PendingAction = 'shutdown' | 'restart' | null;

const STATUS_POLL_MS = 5000;

function normalizeStatus(raw: unknown): BackendStatus {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value === 'running') return 'running';
  if (value === 'stopped') return 'stopped';
  return 'error';
}

function statusMeta(status: BackendStatus): { label: string; color: string; bg: string } {
  switch (status) {
    case 'running':
      return {
        label: 'Running',
        color: 'var(--color-success)',
        bg: 'var(--color-success-bg)',
      };
    case 'stopped':
      return {
        label: 'Stopped',
        color: 'var(--color-danger)',
        bg: 'var(--color-danger-bg)',
      };
    case 'error':
      return {
        label: 'Error',
        color: 'var(--color-warning)',
        bg: 'rgba(234, 179, 8, 0.14)',
      };
    default:
      return {
        label: 'Checking…',
        color: 'var(--muted)',
        bg: 'var(--surface-2)',
      };
  }
}

async function revokeEphemeralToken(token: string): Promise<void> {
  try {
    await fetch(`${getLocalServerApiBaseUrl()}/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
  } catch {
    // Best-effort cleanup of the short-lived re-auth token.
  }
}

export function ServerControlsCard({ isAdmin }: { isAdmin: boolean }) {
  const [isServer, setIsServer] = useState<boolean | null>(null);
  const [status, setStatus] = useState<BackendStatus>('checking');
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [adminPassword, setAdminPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authError, setAuthError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isAdmin) {
      setIsServer(false);
      return;
    }

    let alive = true;
    (async () => {
      if (isTauriEnvironment()) {
        const role = await getMachineRole();
        if (!alive) return;
        if (role === 'CLIENT') {
          setIsServer(false);
          return;
        }
        if (role === 'SERVER') {
          setIsServer(true);
          return;
        }
      }

      try {
        const identity = await api<{ machine_role?: string }>('/machine/identity');
        if (!alive) return;
        setIsServer(String(identity?.machine_role ?? '').toUpperCase() === 'SERVER');
      } catch {
        if (alive) setIsServer(false);
      }
    })();

    return () => { alive = false; };
  }, [isAdmin]);

  const pollStatus = useCallback(async () => {
    if (isTauriEnvironment()) {
      try {
        const raw = await invoke<string>('backend_status');
        setStatus(normalizeStatus(raw));
        return;
      } catch {
        // Fall through to HTTP health probe if the command is unavailable.
      }
    }

    try {
      await checkServerHealth();
      setStatus('running');
    } catch {
      setStatus('stopped');
    }
  }, []);

  useEffect(() => {
    if (!isAdmin || isServer !== true) return;
    let alive = true;

    const run = async () => {
      if (!alive) return;
      await pollStatus();
    };

    void run();
    const timer = window.setInterval(() => {
      void run();
    }, STATUS_POLL_MS);

    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [isAdmin, isServer, pollStatus]);

  if (!isAdmin || isServer !== true) return null;

  const badge = statusMeta(status);
  const inTauri = isTauriEnvironment();

  function openAction(action: Exclude<PendingAction, null>) {
    setPendingAction(action);
    setAdminPassword('');
    setShowPassword(false);
    setAuthError('');
  }

  function closeModal() {
    if (busy) return;
    setPendingAction(null);
    setAdminPassword('');
    setShowPassword(false);
    setAuthError('');
  }

  async function confirmAction() {
    if (!pendingAction || busy) return;
    const password = adminPassword.trim();
    if (!password) {
      setAuthError('Admin password is required.');
      return;
    }

    const user = currentUser();
    const username = user?.username;
    if (!username) {
      setAuthError('Unable to identify the current admin account.');
      return;
    }

    setBusy(true);
    setAuthError('');
    try {
      const loginRes = await api<{ access_token?: string; role?: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
        skipAuthLogout: true,
      });

      if (loginRes?.role && loginRes.role.toUpperCase() !== 'ADMIN') {
        if (loginRes.access_token) void revokeEphemeralToken(loginRes.access_token);
        setAuthError('Admin privileges are required.');
        return;
      }

      if (loginRes?.access_token) {
        void revokeEphemeralToken(loginRes.access_token);
      }

      if (pendingAction === 'shutdown') {
        await invoke('shutdown_server_backend');
        setStatus('stopped');
        toast.success('Server backend stopped.');
      } else {
        await invoke('restart_server_backend');
        setStatus('checking');
        toast.success('Server backend restarting...');
        window.setTimeout(() => { void pollStatus(); }, 1500);
      }

      setPendingAction(null);
      setAdminPassword('');
      setShowPassword(false);
    } catch (e) {
      setAuthError((e as Error).message || 'Admin re-authentication failed.');
    } finally {
      setBusy(false);
    }
  }

  const isShutdown = pendingAction === 'shutdown';

  return (
    <div className="glass-panel settings-card" style={{ gridColumn: '1 / -1' }}>
      <div className="settings-card-title">
        <div>
          <h3>Server Controls</h3>
          <p className="muted">Manage the local backend process on this SERVER machine.</p>
        </div>
        <span className="settings-symbol"><Icon name="shield-check" size={20} /></span>
      </div>

      <div style={{ display: 'grid', gap: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <span className="muted" style={{ fontSize: 'var(--text-xs)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em' }}>
            Backend Status
          </span>
          <span
            data-testid="server-backend-status"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.4rem',
              padding: '0.2rem 0.65rem',
              borderRadius: 999,
              fontSize: 'var(--text-xs)',
              fontWeight: 600,
              color: badge.color,
              background: badge.bg,
              border: `1px solid ${badge.color}`,
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: badge.color,
                display: 'inline-block',
              }}
            />
            {badge.label}
          </span>
        </div>

        <p className="muted" style={{ margin: 0, fontSize: 'var(--text-xs)', lineHeight: 1.5 }}>
          This machine is running as a SERVER. Closing the frontend keeps the backend running for client connections.
        </p>

        {!inTauri && (
          <p className="muted" style={{ margin: 0, fontSize: 'var(--text-xs)' }}>
            Shutdown and restart controls are available only in the desktop app.
          </p>
        )}

        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-danger"
            disabled={!inTauri || busy}
            onClick={() => openAction('shutdown')}
          >
            Shutdown Server Backend
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!inTauri || busy}
            onClick={() => openAction('restart')}
            style={{
              borderColor: 'var(--color-warning)',
              color: 'var(--color-warning)',
            }}
          >
            Restart Server Backend
          </button>
        </div>
      </div>

      {pendingAction && (
        <Modal
          role="dialog"
          ariaModal
          ariaLabel={isShutdown ? 'Shutdown Server Backend' : 'Restart Server Backend'}
          onBackdropClick={closeModal}
        >
          <div
            className="modal-card"
            style={{ width: 'min(440px, 100%)' }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Escape') closeModal(); }}
          >
            <div className="modal-header">
              <h3>{isShutdown ? 'Shutdown Server Backend' : 'Restart Server Backend'}</h3>
              <button
                type="button"
                className="modal-close"
                onClick={closeModal}
                disabled={busy}
                aria-label="Close"
              >
                <Icon name="close-x" size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'grid', gap: '0.75rem' }}>
              <p className="muted" style={{ margin: 0, fontSize: 'var(--text-sm)', lineHeight: 1.5 }}>
                {isShutdown
                  ? 'This will stop the backend. Clients will not be able to connect.'
                  : 'This will briefly stop and restart the backend. Connected clients will reconnect automatically.'}
              </p>
              <div className="field" style={{ margin: 0 }}>
                <label htmlFor="server-control-admin-password">Admin Password</label>
                <div className="pwd-wrapper">
                  <input
                    id="server-control-admin-password"
                    type={showPassword ? 'text' : 'password'}
                    autoFocus
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void confirmAction(); }}
                    placeholder="Enter admin password"
                    aria-label="Admin password"
                    autoComplete="current-password"
                    disabled={busy}
                  />
                  <button
                    type="button"
                    className="pwd-toggle-btn"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    <Icon name={showPassword ? 'eye-off' : 'eye'} size={16} />
                  </button>
                </div>
              </div>
              {authError && (
                <p role="alert" style={{ margin: 0, color: 'var(--color-danger)', fontSize: 'var(--text-xs)' }}>
                  {authError}
                </p>
              )}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-ghost btn-md" onClick={closeModal} disabled={busy}>
                Cancel
              </button>
              <button
                type="button"
                className={isShutdown ? 'btn-danger' : 'btn-primary'}
                onClick={() => void confirmAction()}
                disabled={busy}
              >
                {busy
                  ? (isShutdown ? 'Stopping…' : 'Restarting…')
                  : (isShutdown ? 'Confirm Shutdown' : 'Confirm Restart')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
