import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { login, API_BASE_URL } from '../../api/client';
import { Icon } from '../../components/Icon';
import { useShopProfile } from '../settings/ShopContext';
import { ForgotPasswordModal } from './ForgotPasswordModal';
import {
  consumeSessionNotice,
  PERMISSIONS_CHANGED_MESSAGE,
  SESSION_ENDED_MESSAGE,
} from '../../lib/sessionNotice';

export function Login({onLogin,notice}:{onLogin:(u:any)=>void; notice?: string | null}) {
  const [username,setUsername]=useState('');
  const [password,setPassword]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [showForgot,setShowForgot]=useState(false);
  const [sessionNotice,setSessionNotice] = useState<string | null>(() =>
    notice !== undefined ? notice : consumeSessionNotice(),
  );

  useEffect(() => {
    if (notice !== undefined) setSessionNotice(notice);
  }, [notice]);

  useEffect(() => {
    const onSessionExpired = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string; reason?: string }>).detail;
      const message = detail?.message
        ?? (detail?.reason === 'permissions_changed' ? PERMISSIONS_CHANGED_MESSAGE : SESSION_ENDED_MESSAGE);
      setSessionNotice(message);
    };
    window.addEventListener('ltpos:session-expired', onSessionExpired);
    return () => window.removeEventListener('ltpos:session-expired', onSessionExpired);
  }, []);
  const { getShopName, getLogoDataUrl } = useShopProfile();
  const shopName = getShopName();
  const logoUrl = getLogoDataUrl();
  const initials = shopName.slice(0, 2).toUpperCase();

  async function submit(e:FormEvent){
    e.preventDefault(); setError(''); setBusy(true);
    try { onLogin(await login(username.trim(),password)); }
    catch(err){ setError(err instanceof Error?err.message:'Login failed'); }
    finally { setBusy(false); }
  }

  return <>
    <div className="login-page">
      <div className="login-decoration"><div className="login-orbit one"/><div className="login-orbit two"/><div className="login-grid"/></div>
      <div className="login-brand-panel">
        {logoUrl ? (
          <div className="login-logo-large">
            <img src={logoUrl} alt={`${shopName} logo`} />
          </div>
        ) : (
          <div className="login-logo-large login-logo-fallback">{initials}</div>
        )}
        <span className="eyebrow">{shopName.toUpperCase()}</span>
        <h1>Run the shop.<br/><em>Simply.</em></h1>
        <p>Sales, stock, repairs, warranty and day-end control in one offline-first POS.</p>
        <div className="login-feature-list"><span><Icon name="check" size={12} /> Branch-aware inventory</span><span><Icon name="check" size={12} /> Atomic sales & payments</span><span><Icon name="check" size={12} /> Audit-ready history</span></div>
      </div>
      <form className="login-card glass-card" onSubmit={submit}>
        <div className="login-card-head"><div><span className="eyebrow">SECURE SIGN IN</span><h2>Welcome back</h2><p>Use your {shopName} account to continue.</p></div><span className="secure-dot"><Icon name="dot" size={14} /></span></div>
        <label>Username<input autoFocus autoComplete="username" placeholder="Enter username" value={username} onChange={e=>setUsername(e.target.value)}/></label>
        <label>Password<input type="password" autoComplete="current-password" placeholder="Enter password" value={password} onChange={e=>setPassword(e.target.value)}/></label>
        <div style={{ textAlign: 'right', marginTop: '-0.4rem' }}>
          <button
            type="button"
            className="forgot-password-link"
            onClick={() => setShowForgot(true)}
          >
            Forgot password?
          </button>
        </div>
        {sessionNotice&&!error&&<div className="error login-error" role="alert">{sessionNotice}</div>}
        {error&&<div className="error login-error">{error}</div>}
        <button aria-label="Login" className="login-submit" disabled={busy||!username.trim()||!password}>{busy?'Signing in…':'Sign in to POS'} <span><Icon name="arrow-right" size={16} /></span></button>
        <div className="login-footer"><span>Server</span><b>{API_BASE_URL}</b></div>
      </form>
    </div>

    {showForgot && (
      <ForgotPasswordModal
        onClose={() => setShowForgot(false)}
        onSuccess={(u) => {
          setShowForgot(false);
          setUsername(u);
          setPassword('');
          setError('');
        }}
      />
    )}
  </>;
}