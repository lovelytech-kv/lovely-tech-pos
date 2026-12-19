import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { currentUser, logout, ensureApiBaseResolved, resetApiBaseResolution, api } from './api/client';
import { clearSessionNotice, peekSessionNotice, SESSION_ENDED_MESSAGE } from './lib/sessionNotice';
import { Icon } from './components/Icon';
import { Login } from './features/auth/Login';
import { ChangePassword } from './features/auth/ChangePassword';
import { POSHome } from './features/pos/POSHome';
import { DiscoveryStatus } from './components/DiscoveryStatus';
import { AdminManualServerPanel } from './components/AdminManualServerPanel';
import { AppChrome } from './components/TitleBar';
import { RecoveryCodesDisplay } from './features/users/RecoveryCodesDisplay';
import {
  DISCOVERY_CANDIDATES_EVENT,
  ensureLocalBackendRunning,
  getInjectedMachineRole,
  getLastDiscoveredCandidates,
  getMachineRole as resolveMachineRole,
  isClientOrManualMode,
  isTauriEnvironment,
  setPinnedShopUuid,
  type DiscoveryCandidate,
} from './services/discovery';
import {
  getOrCreateMachineConfig,
  setSetupState,
  clearTransientSetupState,
  loadMachineConfig,
  computeClientSetupState,
  isReadySetupState,
  isTransientSetupState,
  fetchMachineIdentityFromBackend,
  syncLocalFromBackend,
  type MachineRole,
  type MachineConfig,
  type SetupState,
} from './services/machine-config';
import { logger } from './lib/logger';
import { installErrorReporting, reportError } from './lib/errorReporter';
import { startTimeSync } from './lib/time';
import { ClockDriftBanner } from './components/ClockDriftBanner';
import { ServerStatusBanner } from './components/ServerStatusBanner';
import { ThemeProvider } from './theme/ThemeProvider';
import { ShopProvider } from './features/settings/ShopContext';
import { ToastContainer } from './ui/ToastContainer';
import { ModalProvider } from './ui/modals';
import { Modal } from './ui/Modal';
import { SetupWizard } from './features/setup/SetupWizard';
import './styles.css';

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    logger.error('unhandled render error', { error });
    reportError({
      severity: 'FATAL',
      error,
      context: { component_stack: (info.componentStack || '').slice(0, 2000) },
    });
  }

  render() {
    if (!this.state.error) return this.props.children;
    const e = this.state.error;
    return (
      <div
        role="alert"
        style={{
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          padding: 24,
          background: '#111827',
          color: '#f9fafb',
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        <div
          style={{
            width: 'min(560px, 100%)',
            background: '#1f2937',
            border: '1px solid #374151',
            borderRadius: 12,
            padding: 24,
            display: 'grid',
            gap: 12,
          }}
        >
          <h2 style={{ margin: 0, color: '#f87171', fontSize: 20 }}>Something went wrong</h2>
          <p style={{ margin: 0, color: '#d1d5db', fontSize: 14, lineHeight: 1.5 }}>
            An unexpected display error occurred. Click Reload to recover, or share the error details below with support.
          </p>
          <pre
            style={{
              margin: 0,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              background: '#111827',
              color: '#fca5a5',
              padding: 12,
              borderRadius: 8,
              fontSize: 12,
              maxHeight: 220,
              overflow: 'auto',
            }}
          >
            {e.message}
            {e.stack ? `\n\n${e.stack.slice(0, 1500)}` : ''}
          </pre>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: '8px 16px',
                borderRadius: 8,
                border: 0,
                background: '#df3b32',
                color: '#fff',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Reload
            </button>
            <button
              type="button"
              onClick={() => {
                logout();
                window.location.reload();
              }}
              style={{
                padding: '8px 16px',
                borderRadius: 8,
                border: '1px solid #4b5563',
                background: 'transparent',
                color: '#e5e7eb',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              Clear saved session and reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}

async function testServerUrlClient(url: string): Promise<boolean> {
  const clean = url.replace(/\/$/, '');
  const apiBase = clean.endsWith('/api/v1') ? clean : `${clean}/api/v1`;
  const candidates = [`${apiBase}/health`, `${clean}/health`];

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);

  try {
    for (const u of candidates) {
      try {
        const res = await fetch(u, { signal: controller.signal, cache: 'no-store' });
        if (res.ok) {
          try {
            const body = await res.json();
            if (body?.status === 'ok') return true;
          } catch {
            /* try next */
          }
        }
      } catch (e) {
        if ((e as Error).name === 'AbortError') return false;
      }
    }
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

function App() {
  const [user, setUser] = useState(currentUser());
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [bootPhase, setBootPhase] = useState<'discovering' | 'failed' | 'ready'>('discovering');
  // Chunk 44 — a CLIENT/manual boot starts already "ready" so the setup gate is
  // never rendered, not even for a single frame.
  const [setupStatus, setSetupStatus] = useState<'checking' | 'required' | 'ready'>(
    () => (isClientOrManualMode() ? 'ready' : 'checking'),
  );
  const [machineStatus, setMachineStatus] = useState<'idle' | 'checking' | 'ready' | 'client-error'>('idle');
  const [machineCheckTrigger, setMachineCheckTrigger] = useState(0);
  const [machineError, setMachineError] = useState<string | null>(null);
  const [showManualConfig, setShowManualConfig] = useState(false);
  const [manualConfigError, setManualConfigError] = useState<string | null>(null);
  const [discoveryCandidates, setDiscoveryCandidates] = useState<DiscoveryCandidate[]>(
    () => getLastDiscoveredCandidates(),
  );
  const [machineRole, setMachineRoleState] = useState<MachineRole | null>(null);
  const [machineConfig, setMachineConfig] = useState<MachineConfig | null>(null);
  const [setupState, setSetupStateLocal] = useState<SetupState | null>(null);
  const [pendingRecoveryCodes, setPendingRecoveryCodes] = useState<string[]>([]);
  const skipMachineCheckRef = useRef(false);
  // Chunk 42 — once an Admin manually configures the client's server URL, the
  // setup wizard / discovery gates must not block the login screen again.
  // Chunk 44 — a persisted manual override or a known CLIENT role must bypass
  // immediately on boot, not only after re-configuring in this session.
  const manualClientBypassRef = useRef(isClientOrManualMode());

  useEffect(() => {
    const h = (event: Event) => {
      logout();
      setUser(null);
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      const message = detail?.message || peekSessionNotice() || SESSION_ENDED_MESSAGE;
      clearSessionNotice();
      setSessionNotice(message);
    };
    window.addEventListener('ltpos:session-expired', h);
    return () => window.removeEventListener('ltpos:session-expired', h);
  }, []);

  useEffect(() => {
    const updateCandidates = (event: Event) => {
      const detail = (event as CustomEvent<DiscoveryCandidate[]>).detail;
      if (Array.isArray(detail)) setDiscoveryCandidates(detail);
    };
    window.addEventListener(DISCOVERY_CANDIDATES_EVENT, updateCandidates);
    return () => window.removeEventListener(DISCOVERY_CANDIDATES_EVENT, updateCandidates);
  }, []);

  useEffect(() => {
    // Server time is authoritative for business dates; fetch in the background.
    startTimeSync();
  }, []);

  useEffect(() => {
    if (!isTauriEnvironment()) {
      setMachineRoleState(null);
      setSetupStateLocal(null);
      return;
    }

    let alive = true;
    (async () => {
      // Chunk 34 — never assume CLIENT on first run. The shell injects
      // SERVER when the installer wrote the server-mode marker; the command
      // fallback covers a page load that beat the injection.
      const injected = getInjectedMachineRole();
      const resolved = injected === 'UNKNOWN' ? await resolveMachineRole() : injected;
      if (!alive) return;
      const role: MachineRole = resolved === 'CLIENT' ? 'CLIENT' : 'SERVER';
      const config = getOrCreateMachineConfig(role);
      setMachineRoleState(config.machine_role);
      setMachineConfig(config);
      setSetupStateLocal(config.setup_state);
      // Chunk 14 — probe existing backend before spawning (Tauri SERVER only).
      if (role === 'SERVER') {
        void ensureLocalBackendRunning(role);
      }
    })();

    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await ensureApiBaseResolved();
        if (alive) {
          setBootPhase('ready');
          if (isTauriEnvironment()) {
            const current = loadMachineConfig();
            if (current?.machine_role === 'CLIENT') {
              const nextState = computeClientSetupState(current.setup_state, 'success');
              if (nextState === 'SERVER_DETECTED') {
                setSetupState(nextState);
                setSetupStateLocal(nextState);
              } else if (isReadySetupState(nextState)) {
                setSetupStateLocal(nextState);
              }
            }
          }
        }
      } catch (err) {
        if (alive) {
          setBootPhase('failed');
          if (isTauriEnvironment()) {
            const current = loadMachineConfig();
            if (current?.machine_role === 'CLIENT') {
              const error = err as { code?: string };
              let result: 'success' | 'identity_mismatch' | 'no_servers' | 'all_unreachable' | 'error' = 'error';
              if (error.code === 'IDENTITY_MISMATCH') result = 'identity_mismatch';
              else if (error.code === 'NO_SERVERS') result = 'no_servers';
              else if (error.code === 'ALL_UNREACHABLE') result = 'all_unreachable';
              const nextState = computeClientSetupState(current.setup_state, result);
              setSetupState(nextState);
              setSetupStateLocal(nextState);
            }
          }
        }
      }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (bootPhase !== 'ready') return;
    // Chunk 44 — a CLIENT laptop or a manual-IP connection must NEVER ask the
    // server whether it is initialized: a server that reports
    // `initialized: false` would force the Setup Wizard onto the client. Both
    // modes skip the check entirely and land on Login.
    if (isClientOrManualMode(machineRole)) {
      manualClientBypassRef.current = true;
      setSetupStatus('ready');
      return;
    }
    // In Tauri the shell resolves the machine role asynchronously on first
    // run. Wait for it before deciding that this is a SERVER.
    if (isTauriEnvironment() && machineRole === null) return;
    if (manualClientBypassRef.current) {
      setSetupStatus('ready');
      return;
    }
    let alive = true;
    (async () => {
      try {
        const result = await api<{ is_initialized?: boolean; initialized?: boolean; reason: string; user_count: number; has_admin: boolean; join_mode?: string }>('/setup/status');
        if (!alive) return;
        const initialized = result.is_initialized ?? result.initialized ?? false;
        setSetupStatus(initialized ? 'ready' : 'required');
      } catch {
        if (alive) setSetupStatus('ready');
      }
    })();
    return () => { alive = false; };
  }, [bootPhase, machineRole]);

  // Chunk 12b — Machine identity check after setup is ready
  useEffect(() => {
    if (setupStatus !== 'ready') return;
    if (manualClientBypassRef.current) {
      setMachineStatus('ready');
      return;
    }
    if (skipMachineCheckRef.current) {
      // Setup just finished; go straight to Login instead of flashing a
      // "Verifying machine…" screen.
      skipMachineCheckRef.current = false;
      setMachineStatus('ready');
      return;
    }
    let alive = true;
    (async () => {
      setMachineStatus('checking');
      setMachineError(null);
      try {
        const identity = await fetchMachineIdentityFromBackend();
        if (!alive) return;
        if (!identity) {
          // Backend unreachable → assume SERVER (safe default for existing installs)
          setMachineStatus('ready');
          return;
        }
        try { syncLocalFromBackend(identity); } catch { /* ignore */ }
        if (identity.machine_role === 'CLIENT') {
          if (!identity.server_url) {
            setMachineError('This machine is configured as a CLIENT but no server URL is set. Contact your administrator.');
            setMachineStatus('client-error');
            return;
          }
          const ok = await testServerUrlClient(identity.server_url);
          if (!alive) return;
          if (!ok) {
            setMachineError(`Cannot reach server at ${identity.server_url}. Check that the server laptop is on and connected to the same network.`);
            setMachineStatus('client-error');
            return;
          }
        }
        setMachineStatus('ready');
      } catch {
        if (alive) setMachineStatus('ready');
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setupStatus, machineCheckTrigger]);

  const handleRetryDiscovery = async () => {
    try {
      await resetApiBaseResolution();
      setBootPhase('ready');
      if (isTauriEnvironment()) {
        const current = loadMachineConfig();
        if (current?.machine_role === 'CLIENT') {
          const nextState = computeClientSetupState(current.setup_state, 'success');
          if (nextState === 'SERVER_DETECTED') {
            setSetupState(nextState);
            setSetupStateLocal(nextState);
          } else if (isReadySetupState(nextState)) {
            setSetupStateLocal(nextState);
          }
        }
      }
    } catch (err) {
      setBootPhase('failed');
      if (isTauriEnvironment()) {
        const current = loadMachineConfig();
        if (current?.machine_role === 'CLIENT') {
          const error = err as { code?: string };
          let result: 'success' | 'identity_mismatch' | 'no_servers' | 'all_unreachable' | 'error' = 'error';
          if (error.code === 'IDENTITY_MISMATCH') result = 'identity_mismatch';
          else if (error.code === 'NO_SERVERS') result = 'no_servers';
          else if (error.code === 'ALL_UNREACHABLE') result = 'all_unreachable';
          const nextState = computeClientSetupState(current.setup_state, result);
          setSetupState(nextState);
          setSetupStateLocal(nextState);
        }
      }
    }
  };

  const handleConfigureManual = (message?: string) => {
    setManualConfigError(message ?? null);
    setShowManualConfig(true);
    setBootPhase('failed');
  };

  const handleSetupComplete = (recoveryCodes?: string[]) => {
    // Chunk 34 — after POST /setup/initialize, go straight to Login instead of
    // reloading (or leaving the operator on a "Setup in progress" screen).
    // Recovery codes stay visible over the login screen until dismissed.
    skipMachineCheckRef.current = true;
    setUser(null);
    setMachineStatus('ready');
    setSetupStatus('ready');
    setSetupState('READY');
    if (recoveryCodes && recoveryCodes.length > 0) {
      setPendingRecoveryCodes(recoveryCodes);
    }
  };

  const handleRetryMachineCheck = () => {
    setMachineError(null);
    setMachineStatus('idle');
    setMachineCheckTrigger((t) => t + 1);
  };

  const handleManualConfigured = (identity?: Record<string, string> | null) => {
    // Chunk 4.5 — pin the shop UUID from the first verified join so a later
    // DHCP/IP change cannot silently point this client at a different shop.
    setPinnedShopUuid(identity?.shop_uuid);
    // Chunk 42 — a verified manual client configuration skips the setup wizard
    // and the machine gate entirely and lands on Login.
    manualClientBypassRef.current = true;
    setShowManualConfig(false);
    setManualConfigError(null);
    setBootPhase('ready');
    setSetupStatus('ready');
    setMachineStatus('ready');
    setMachineError(null);
    if (isTauriEnvironment()) {
      const current = loadMachineConfig();
      if (current?.machine_role === 'CLIENT') {
        const updated = setSetupState('READY');
        if (updated) {
          setMachineConfig(updated);
          setSetupStateLocal('READY');
          setMachineRoleState('CLIENT');
        }
      }
    }
    logger.info('manual server configured', { identity: identity ?? null });
  };

  if (bootPhase === 'ready' && machineConfig && isTransientSetupState(machineConfig.setup_state)) {
    clearTransientSetupState();
  }

  if (bootPhase === 'discovering') {
    return (
      <DiscoveryStatus
        onReady={() => setBootPhase('ready')}
        onConfigureManual={handleConfigureManual}
        candidates={discoveryCandidates}
      />
    );
  }

  if (bootPhase === 'failed' || showManualConfig) {
    return (
      <AdminManualServerPanel
        initialError={manualConfigError ?? undefined}
        candidates={discoveryCandidates}
        onConfigured={handleManualConfigured}
        onBack={() => {
          setManualConfigError(null);
          setShowManualConfig(false);
          setBootPhase('failed');
        }}
        onRetry={handleRetryDiscovery}
      />
    );
  }

  if (setupStatus === 'checking') {
    return (
      <div style={{ minHeight: '100%', display: 'grid', placeItems: 'center', background: 'var(--page)', color: 'var(--muted)' }}>
        <div style={{ display: 'grid', placeItems: 'center', gap: '0.75rem' }}>
          <span className="spinner spinner-lg" />
          <span style={{ fontSize: 'var(--text-sm)' }}>Checking setup…</span>
        </div>
      </div>
    );
  }

  // Chunk 34 — on a SERVER with `initialized: false`, show the wizard itself.
  // The old machine-state gate put "Setup in progress" here instead, which
  // left a fresh install stuck until an Admin signed in somewhere else.
  // Chunk 44 — CLIENT/manual boots never reach this branch (their setup status
  // is forced to `ready` above), so cashiers never see the Setup Wizard or the
  // "Setup in progress" screen.
  if (setupStatus === 'required') {
    return <SetupWizard onComplete={handleSetupComplete} />;
  }

  if (machineStatus === 'checking' || machineStatus === 'idle') {
    return (
      <div style={{ minHeight: '100%', display: 'grid', placeItems: 'center', background: 'var(--page)', color: 'var(--muted)' }}>
        <div style={{ display: 'grid', placeItems: 'center', gap: '0.75rem' }}>
          <span className="spinner spinner-lg" />
          <span style={{ fontSize: 'var(--text-sm)' }}>Verifying machine…</span>
        </div>
      </div>
    );
  }

  if (machineStatus === 'client-error') {
    return (
      <div style={{ minHeight: '100%', display: 'grid', placeItems: 'center', background: 'var(--page)', padding: '2rem' }}>
        <div style={{ maxWidth: 520, background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 14, padding: '1.5rem', boxShadow: '0 20px 48px rgba(0,0,0,0.08)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.75rem' }}>
            <span><Icon name="warning-triangle" size={28} /></span>
            <h2 style={{ margin: 0, fontSize: 'var(--text-xl)', color: '#dc2626' }}>Server Connection Issue</h2>
          </div>
          <p className="muted" style={{ margin: '0 0 1rem', lineHeight: 1.6, fontSize: 'var(--text-sm)' }}>
            {machineError || 'This machine cannot reach its configured server.'}
          </p>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button type="button" className="primary" onClick={handleRetryMachineCheck}>Retry</button>
            <button type="button" className="btn-secondary" onClick={() => { logout(); setUser(null); setMachineStatus('ready'); }}>
              Skip and Go to Login
            </button>
          </div>
          <p className="muted" style={{ margin: '0.75rem 0 0', fontSize: 'var(--text-xs)' }}>
            If the server is unreachable, contact your administrator to verify the server URL in Settings → Machine Role.
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      {user ? (
        user.must_change_password ? (
          <ChangePassword user={user} onDone={setUser} onLogout={() => { logout(); setUser(null); }} />
        ) : (
          <POSHome user={user} onLogout={() => setUser(null)} />
        )
      ) : (
        <Login
          notice={sessionNotice}
          onLogin={(u) => { clearSessionNotice(); setSessionNotice(null); setUser(u); }}
        />
      )}

      {pendingRecoveryCodes.length > 0 && (
        <Modal role="dialog" ariaModal ariaLabel="Save your recovery codes">
          <div className="modal-card" style={{ width: 'min(720px, 100%)', maxHeight: '90vh', overflowY: 'auto', padding: '1.5rem' }}>
            <RecoveryCodesDisplay
              codes={pendingRecoveryCodes}
              title="Save Your Recovery Codes"
              subtitle="Setup is complete. Save these one-time codes somewhere safe before signing in — they will NOT be shown again."
              onClose={() => setPendingRecoveryCodes([])}
            />
          </div>
        </Modal>
      )}
    </>
  );
}

const rootEl = typeof document !== 'undefined' ? document.getElementById('root') : null;
if (rootEl) {
  installErrorReporting();
  createRoot(rootEl).render(
    <React.StrictMode>
      <ErrorBoundary>
        <ThemeProvider>
          <ShopProvider>
            <ModalProvider>
              <AppChrome>
                <App />
              </AppChrome>
              <ServerStatusBanner />
              <ClockDriftBanner />
              <ToastContainer />
            </ModalProvider>
          </ShopProvider>
        </ThemeProvider>
      </ErrorBoundary>
    </React.StrictMode>
  );
}