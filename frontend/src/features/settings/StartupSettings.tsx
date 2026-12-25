import { useEffect, useState } from 'react';
import {
  disable as disableTauriAutostart,
  enable as enableTauriAutostart,
  isEnabled as isTauriAutostartEnabled,
} from '@tauri-apps/plugin-autostart';
import { apiLocal } from '../../api/client';
import { getInjectedMachineRole, getMachineRole, isTauriEnvironment, type MachineRole } from '../../services/discovery';
import { Icon } from '../../components/Icon';
import { Modal } from '../../ui/Modal';
import { toast } from '../../ui/toast';
import type { AutostartStatus } from '../../services/systemStatus';

const inputStyle: React.CSSProperties = {
  padding: '0.5rem 0.75rem',
  border: '1px solid var(--line)',
  borderRadius: 8,
  background: 'var(--surface)',
  color: 'var(--text)',
  fontSize: 'var(--text-sm)',
  width: '100%',
};

export function StartupSettings({ isAdmin }: { isAdmin: boolean }) {
  const [status, setStatus] = useState<AutostartStatus | null>(null);
  const [localRole, setLocalRole] = useState<MachineRole>(() => getInjectedMachineRole());
  const [tauriEnabled, setTauriEnabled] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [promptOpen, setPromptOpen] = useState(false);
  const [pendingEnabled, setPendingEnabled] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [saveError, setSaveError] = useState('');

  async function load() {
    try {
      setLoading(true);
      setLoadError('');
      const resolvedLocalRole = await getMachineRole();
      setLocalRole(resolvedLocalRole);
      const next = await apiLocal<AutostartStatus>('/system/autostart');
      setStatus(next);
      if (isTauriEnvironment()) {
        try {
          setTauriEnabled(await isTauriAutostartEnabled());
        } catch {
          setTauriEnabled(false);
        }
      } else {
        setTauriEnabled(null);
      }
    } catch (e) {
      setLoadError((e as Error).message || 'Could not read startup settings');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function requestToggle(next: boolean) {
    if (!isAdmin || saving || !status?.supported) return;
    setPendingEnabled(next);
    setAdminPassword('');
    setSaveError('');
    setPromptOpen(true);
  }

  function cancelPrompt() {
    if (saving) return;
    setPromptOpen(false);
    setAdminPassword('');
    setSaveError('');
  }

  async function confirmToggle() {
    if (!adminPassword.trim()) {
      setSaveError('Admin password is required.');
      return;
    }
    const inTauri = isTauriEnvironment();
    const previousTauri = tauriEnabled;
    try {
      setSaving(true);
      setSaveError('');
      // The single Settings toggle drives both owners: the Tauri plugin (this
      // user's app entry) and the backend API (SERVER scheduled task). The Tauri
      // change happens first so a failed backend call can be rolled back.
      if (inTauri) {
        if (pendingEnabled) {
          await enableTauriAutostart();
        } else {
          await disableTauriAutostart();
        }
      }
      const next = await apiLocal<AutostartStatus>('/system/autostart', {
        method: 'POST',
        body: JSON.stringify({
          enabled: pendingEnabled,
          client_autostart_handled: inTauri,
          admin_password: adminPassword,
        }),
        // Wrong re-auth password returns 401; do not treat it as session expiry.
        skipAuthLogout: true,
      });
      setStatus(next);
      if (inTauri) setTauriEnabled(pendingEnabled);
      setPromptOpen(false);
      setAdminPassword('');
      toast.success(
        pendingEnabled
          ? 'Lovely Tech POS will start automatically when this Windows user signs in.'
          : 'Windows autostart disabled for this machine.',
      );
    } catch (e) {
      if (inTauri && previousTauri !== null) {
        try {
          if (previousTauri) {
            await enableTauriAutostart();
          } else {
            await disableTauriAutostart();
          }
        } catch {
          /* keep the original error; the next reload re-reads plugin state */
        }
      }
      const msg = (e as Error).message || 'Could not change autostart';
      setSaveError(msg);
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="glass-panel settings-card" style={{ gridColumn: '1 / -1' }}>
        <div className="settings-card-title"><div><h3>Windows Startup</h3><p className="muted">Loading…</p></div></div>
        <div style={{ textAlign: 'center', padding: '1rem' }}><span className="spinner" /></div>
      </div>
    );
  }

  if (loadError || !status) {
    return (
      <div className="glass-panel settings-card" style={{ gridColumn: '1 / -1' }}>
        <div className="settings-card-title"><div><h3>Windows Startup</h3><p className="muted">Could not read this machine's startup setting.</p></div></div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <p className="muted" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>{loadError || 'Startup settings unavailable'}</p>
          <button type="button" className="btn-secondary" onClick={() => void load()}>Retry</button>
        </div>
      </div>
    );
  }

  const isServer = localRole !== 'UNKNOWN'
    ? localRole === 'SERVER'
    : status.machine_role === 'SERVER';
  const supported = status.supported;
  const inTauri = isTauriEnvironment();
  const tauriOn = tauriEnabled === true;
  // SERVER: both the backend ONLOGON task and this user's app entry must exist.
  // CLIENT: only the Tauri app entry exists on this laptop.
  const enabled = !supported
    ? false
    : inTauri
      ? (isServer ? tauriOn && status.enabled : tauriOn)
      : status.enabled;
  const label = !supported ? 'Unavailable' : enabled ? 'Enabled' : 'Disabled';

  return (
    <div className="glass-panel settings-card" style={{ gridColumn: '1 / -1' }}>
      <div className="settings-card-title">
        <div>
          <h3>Windows Startup</h3>
          <p className="muted">
            {isServer
              ? 'Starts the shop server and this POS window when the Windows user signs in.'
              : 'Starts this POS window when the Windows user signs in. The server runs on the SERVER laptop.'}
          </p>
        </div>
      </div>

      <label className="toggle-row" style={{ marginTop: 0 }}>
        <span>
          <b>Start automatically when Windows starts</b>
          <small>
            {supported
              ? `Autostart: ${label}. This preference applies to this computer only.`
              : 'This feature is only available on Windows.'}
          </small>
        </span>
        <input
          type="checkbox"
          checked={enabled}
          disabled={!isAdmin || !supported || saving}
          onChange={(e) => requestToggle(e.target.checked)}
          aria-label="Start automatically when Windows starts"
        />
        <i />
      </label>

      {status.error && (
        <p role="alert" style={{ margin: '0.6rem 0 0', color: 'var(--color-danger)', fontSize: 'var(--text-xs)' }}>
          <Icon name="warning-triangle" size={13} /> {status.error}
        </p>
      )}
      {isServer && supported && (
        <p className="muted" style={{ margin: '0.6rem 0 0', fontSize: 'var(--text-xs)' }}>
          Startup method: <b>Windows user sign-in (no admin required)</b>. Closing the window keeps the server running for LAN clients.
          {status.scheduled_task_present && status.scheduled_task_name && (
            <> Legacy task detected: <b>{status.scheduled_task_name}</b>.</>
          )}
        </p>
      )}
      {!isAdmin && (
        <p className="muted" style={{ margin: '0.6rem 0 0', fontSize: 'var(--text-xs)' }}>
          Only an administrator can change this setting. Current state: <b>{label}</b>.
        </p>
      )}
      {isAdmin && supported && (
        <p className="muted" style={{ margin: '0.6rem 0 0', fontSize: 'var(--text-xs)' }}>
          Disable this if the POS should only be opened manually. The setting is stored on this computer, not in the shop database.
        </p>
      )}

      {promptOpen && (
        <Modal
          role="dialog"
          ariaModal
          ariaLabel="Confirm Windows autostart change"
          onBackdropClick={cancelPrompt}
          zIndex={10020}
          overlayStyle={{ background: 'rgba(0,0,0,0.55)', display: 'grid', placeItems: 'center', padding: '1rem' }}
        >
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Escape') cancelPrompt(); }}
            style={{
              width: '100%',
              maxWidth: 420,
              padding: '1.25rem',
              display: 'grid',
              gap: '0.75rem',
              background: 'var(--surface)',
              color: 'var(--text)',
              border: '1px solid var(--line)',
              borderRadius: 14,
              boxShadow: 'var(--shadow-lg)',
            }}
          >
            <h3 style={{ margin: 0, color: 'var(--text)' }}>{pendingEnabled ? 'Enable' : 'Disable'} Windows autostart</h3>
            <p className="muted" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>
              {pendingEnabled
                ? 'Lovely Tech POS will open automatically after this Windows user signs in.'
                : 'Lovely Tech POS will no longer open automatically after sign-in.'}
            </p>
            <input
              type="password"
              autoFocus
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void confirmToggle(); }}
              placeholder="Admin password"
              aria-label="Admin password"
              disabled={saving}
              style={inputStyle}
            />
            {saveError && <p role="alert" style={{ margin: 0, color: 'var(--color-danger)', fontSize: 'var(--text-sm)' }}>{saveError}</p>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button type="button" className="btn-secondary btn-md" onClick={cancelPrompt} disabled={saving}>Cancel</button>
              <button type="button" className="btn-primary btn-md" onClick={() => void confirmToggle()} disabled={saving}>
                {saving ? 'Saving…' : 'Confirm'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
