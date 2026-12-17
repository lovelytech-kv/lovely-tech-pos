import { useEffect, useState } from 'react';
import { api, checkServerHealth } from '../../api/client';
import { Icon } from '../../components/Icon';
import { toast } from '../../ui/toast';
import {
  EMPTY_UPDATE_STATUS,
  formatCheckedAt,
  type UpdateStatus,
} from '../../services/systemStatus';

// Auto-detect vendor logo files placed in frontend/src/assets/vendor/.
const vendorLogos = import.meta.glob('../../assets/vendor/logo-*.{png,jpg,jpeg,svg,webp}', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

function pickVendorLogo(theme: 'light' | 'dark'): string | null {
  const keys = Object.keys(vendorLogos);
  if (keys.length === 0) return null;
  const lightKey = keys.find((k) => /logo-light\./i.test(k));
  const darkKey = keys.find((k) => /logo-dark\./i.test(k));
  if (theme === 'dark') {
    if (darkKey) return vendorLogos[darkKey];
    if (lightKey) return vendorLogos[lightKey];
    return vendorLogos[keys[0]] ?? null;
  }
  if (lightKey) return vendorLogos[lightKey];
  if (darkKey) return vendorLogos[darkKey];
  return vendorLogos[keys[0]] ?? null;
}

function useCurrentTheme(): 'light' | 'dark' {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  useEffect(() => {
    const el = document.documentElement;
    const read = () => setTheme(el.dataset.theme === 'dark' ? 'dark' : 'light');
    read();
    const obs = new MutationObserver(read);
    obs.observe(el, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);
  return theme;
}

function VendorLogoFallback({ size }: { size: number }) {
  return (
    <div
      style={{
        width: size, height: size,
        borderRadius: Math.round(size * 0.23),
        background: 'linear-gradient(135deg, #e5493d, #a82820)',
        color: '#fff', display: 'grid', placeItems: 'center',
        fontSize: Math.round(size * 0.34), fontWeight: 700,
        letterSpacing: '-0.03em', flexShrink: 0,
      }}
    >
      LT
    </div>
  );
}

type ShopIdentity = { shop_uuid: string; shop_name: string | null; schema_version: number; created_at: string };
type HealthInfo = { status: string; version?: string; build?: string };

const inputStyle: React.CSSProperties = {
  padding: '0.5rem 0.75rem',
  border: '1px solid var(--line)',
  borderRadius: 8,
  background: 'var(--surface)',
  color: 'var(--text)',
  fontSize: 'var(--text-sm)',
  width: '100%',
};

export function AboutCard({ isAdmin = false }: { isAdmin?: boolean }) {
  const theme = useCurrentTheme();
  const logo = pickVendorLogo(theme);
  const [shopId, setShopId] = useState<string | null>(null);
  const [shopIdLoading, setShopIdLoading] = useState(true);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [update, setUpdate] = useState<UpdateStatus>(EMPTY_UPDATE_STATUS);
  const [checking, setChecking] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [checkError, setCheckError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const id = await api<ShopIdentity>('/shop/identity');
        if (alive) setShopId(id.shop_uuid);
      } catch {
        if (alive) setShopId(null);
      } finally {
        if (alive) setShopIdLoading(false);
      }
    })();
    (async () => {
      try {
        const h = await checkServerHealth();
        if (alive) setHealth(h as HealthInfo);
      } catch { /* version falls back below */ }
    })();
    (async () => {
      try {
        const u = await api<UpdateStatus>('/system/update-status');
        if (alive) setUpdate({ ...EMPTY_UPDATE_STATUS, ...u });
      } catch { /* update status is advisory only */ }
    })();
    return () => { alive = false; };
  }, []);

  const version = health?.version || update.current_version || '0.6.0';
  const build = health?.build || '';
  const updateAvailable = Boolean(update.update_available && update.latest_version);

  function openCheck() {
    if (checking) return;
    setAdminPassword('');
    setCheckError('');
    setPromptOpen(true);
  }

  function cancelCheck() {
    if (checking) return;
    setPromptOpen(false);
    setAdminPassword('');
    setCheckError('');
  }

  async function runCheck() {
    if (!adminPassword.trim()) {
      setCheckError('Admin password is required.');
      return;
    }
    try {
      setChecking(true);
      setCheckError('');
      const result = await api<UpdateStatus>('/system/update-check', {
        method: 'POST',
        body: JSON.stringify({ admin_password: adminPassword }),
        skipAuthLogout: true,
      });
      setUpdate({ ...EMPTY_UPDATE_STATUS, ...result });
      setPromptOpen(false);
      setAdminPassword('');
      if (result.error) {
        // Mirror the backend's actual state: a 404/offline result is not
        // "up to date", and the card already shows this message.
        toast.info(result.error);
      } else if (result.update_available && result.latest_version) {
        toast.success(`Update available: ${result.latest_version}`);
      } else {
        toast.success('You are on the latest version.');
      }
    } catch (e) {
      const msg = (e as Error).message || 'Update check failed';
      const sessionGone = /^(session expired or revoked|session locked due to inactivity|authentication required|user inactive|your permissions changed\. please login again\.)$/i.test(msg);
      if (sessionGone) {
        localStorage.removeItem('ltpos_token');
        localStorage.removeItem('ltpos_user');
        window.dispatchEvent(new CustomEvent('ltpos:session-expired'));
        return;
      }
      setCheckError(msg);
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="glass-panel settings-card" style={{ gridColumn: '1 / -1' }}>
      <div className="settings-card-title">
        <div>
          <h3>About</h3>
          <p className="muted">Software information, version and update status.</p>
        </div>
        <span className="settings-symbol"><Icon name="info-circle" size={20} /></span>
      </div>

      <div style={{ display: 'grid', gap: '1rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '1rem', background: 'var(--surface-2)', borderRadius: 12, border: '1px solid var(--line)' }}>
          {logo ? (
            <img src={logo} alt="Vendor logo" style={{ width: 64, height: 64, objectFit: 'contain', display: 'block', flexShrink: 0 }} />
          ) : (
            <VendorLogoFallback size={64} />
          )}
          <div>
            <div style={{ fontSize: 'var(--text-lg)', fontWeight: 700, color: 'var(--text)', letterSpacing: '-0.02em' }}>Lovely Tech</div>
            <div style={{ fontSize: 'var(--text-sm)', color: 'var(--muted)' }}>Mobile Phone Repair &amp; Accessories POS</div>
            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--muted)', marginTop: '0.25rem' }}>
              Version <b style={{ color: 'var(--text)' }}>v{version}</b>
              {build && build !== 'unknown' && <> · Build <b style={{ color: 'var(--text)', fontFamily: 'var(--font-mono)' }}>{build}</b></>}
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gap: '0.5rem', fontSize: 'var(--text-sm)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.5rem 0', borderBottom: '1px solid var(--line)' }}>
            <span className="muted">Vendor</span>
            <b style={{ color: 'var(--text)' }}>Lovely Tech</b>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.5rem 0', borderBottom: '1px solid var(--line)' }}>
            <span className="muted">Made in</span>
            <b style={{ color: 'var(--text)' }}>Sri Lanka 🇱🇰</b>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.5rem 0', borderBottom: '1px solid var(--line)' }}>
            <span className="muted">Built with</span>
            <b style={{ color: 'var(--text)' }}>React + FastAPI + Tauri</b>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.5rem 0', borderBottom: '1px solid var(--line)' }}>
            <span className="muted">Support</span>
            <b style={{ color: 'var(--text)' }}>Lovely Tech Support</b>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.5rem 0' }}>
            <span className="muted">Installation ID</span>
            <b style={{ color: 'var(--text)', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)' }}>
              {shopIdLoading ? '…' : shopId ? shopId.slice(0, 8) : '—'}
            </b>
          </div>
        </div>

        <div className="update-status-card">
          <div className="settings-card-title" style={{ marginBottom: '0.75rem' }}>
            <div>
              <h4 style={{ margin: 0 }}>Updates</h4>
              <p className="muted" style={{ margin: '0.2rem 0 0', fontSize: 'var(--text-xs)' }}>
                Last checked: {formatCheckedAt(update.checked_at)}
                {update.rate_limited ? ' · GitHub rate limit reached' : ''}
              </p>
            </div>
            <span className="settings-symbol" style={{ width: 36, height: 36 }}><Icon name="refresh" size={18} /></span>
          </div>

          {updateAvailable ? (
            <div className="update-available-banner" role="status">
              <div>
                <b><Icon name="download" size={16} /> Lovely Tech POS {update.latest_version} is available.</b>
                <p>You are on v{version}. Download and install it manually when convenient.</p>
                {update.release_notes_excerpt && <p className="update-notes">{update.release_notes_excerpt}</p>}
              </div>
              {update.release_url && (
                <a href={update.release_url} target="_blank" rel="noreferrer" className="btn-secondary">
                  View release notes
                </a>
              )}
            </div>
          ) : (
            <p className="muted" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>
              {update.error
                ? update.error
                : update.latest_version
                ? `You are on the latest version (v${version}).`
                : `You are on v${version}. Updates can be checked anytime.`}
            </p>
          )}

          {isAdmin ? (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.75rem' }}>
              <button type="button" className="btn-secondary" onClick={openCheck} disabled={checking}>
                {checking ? 'Checking…' : 'Check for Updates'}
              </button>
            </div>
          ) : (
            <p className="muted" style={{ margin: '0.6rem 0 0', fontSize: 'var(--text-xs)' }}>
              Ask an administrator to check for updates.
            </p>
          )}
        </div>

        <p className="muted" style={{ fontSize: 'var(--text-xs)', textAlign: 'center', margin: 0 }}>
          © 2026 Lovely Tech. All rights reserved.
        </p>
      </div>

      {promptOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm update check"
          onKeyDown={(e) => { if (e.key === 'Escape') cancelCheck(); }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'grid', placeItems: 'center', zIndex: 50, padding: '1rem' }}
        >
          <div className="glass-panel" style={{ width: '100%', maxWidth: 420, padding: '1.25rem', display: 'grid', gap: '0.75rem' }}>
            <h3 style={{ margin: 0 }}>Check for updates</h3>
            <p className="muted" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>
              This asks GitHub for the latest published release. Nothing is downloaded or installed automatically.
            </p>
            <input
              type="password"
              autoFocus
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void runCheck(); }}
              placeholder="Admin password"
              aria-label="Admin password"
              disabled={checking}
              style={inputStyle}
            />
            {checkError && <p role="alert" style={{ margin: 0, color: 'var(--color-danger)', fontSize: 'var(--text-sm)' }}>{checkError}</p>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button type="button" className="btn-ghost" onClick={cancelCheck} disabled={checking}>Cancel</button>
              <button type="button" className="btn-primary" onClick={() => void runCheck()} disabled={checking}>
                {checking ? 'Checking…' : 'Check now'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default AboutCard;
