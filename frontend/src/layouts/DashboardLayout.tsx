import { ReactNode, useEffect, useState } from 'react';
import { checkServerHealth } from '../api/client';
import { NAV_ITEMS, getNavForRole } from '../config/navigation';
import { loadPermissions, getDefaultPermissions, type Permission } from '../config/permissions';
import { useShopProfile } from '../features/settings/ShopContext';
import { AppHeader } from '../components/AppHeader';
import { Icon } from '../components/Icon';
import { ChevronIcon, NavIcon } from '../components/NavIcon';
import { notifyPermissionsChanged } from '../hooks/useMyPermissions';

type User = { display_name: string; role: string; branch_id: string };

type Props = {
  user: User;
  activeKey: string;
  onNavigate: (key: string) => void;
  onLogout: () => void;
  children: ReactNode;
  headerActions?: ReactNode;
  /** Effective server permission codes (GET /permissions/mine). */
  serverPermissions?: string[];
};

const SIDEBAR_STORAGE_KEY = 'ltpos_sidebar_collapsed';

function loadSidebarCollapsed(): boolean {
  try {
    const raw = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (raw === null) return true;
    return raw === '1';
  } catch {
    return true;
  }
}

export function DashboardLayout({ user, activeKey, onNavigate, onLogout, children, headerActions, serverPermissions = [] }: Props) {
  const [serverState, setServerState] = useState<'checking' | 'online' | 'offline'>('checking');
  const [collapsed, setCollapsed] = useState<boolean>(loadSidebarCollapsed);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const isAdmin = user.role.toUpperCase() === 'ADMIN';
  const { getShopName, getLogoDataUrl } = useShopProfile();

  const rawShopName = getShopName();
  const shopName = rawShopName && rawShopName.trim() ? rawShopName.trim() : 'Lovely Tech POS';
  const logoUrl = getLogoDataUrl();
  const shopInitials = shopName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase() || 'LT';

  const role = isAdmin ? 'ADMIN' : 'CASHIER';
  const localPermissions: Permission[] = loadPermissions()[role] ?? getDefaultPermissions(role);
  const navItems = getNavForRole(role, [...localPermissions, ...serverPermissions]);
  const primaryItems = navItems.filter((item) => item.group === 'primary');
  const moreItems = navItems.filter((item) => item.group === 'more');
  const adminItems = navItems.filter((item) => item.group === 'admin');

  const navigateTo = (key: string) => {
    onNavigate(key);
    setMobileMoreOpen(false);
  };

  useEffect(() => {
    let alive = true;
    const check = async () => {
      try { await checkServerHealth(); if (alive) setServerState('online'); }
      catch { if (alive) setServerState('offline'); }
    };
    check();
    const timer = window.setInterval(check, 15000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [collapsed]);

  const activeLabel = NAV_ITEMS.find((item) => item.key === activeKey)?.label ?? shopName;
  const serverStatusLabel = serverState === 'online'
    ? 'LAN connected'
    : serverState === 'offline'
      ? 'LAN offline'
      : 'Checking LAN...';

  return (
    <main className={`v0-shell${collapsed ? ' sidebar-collapsed' : ''}`}>
      <aside className={`v0-sidebar glass-card${collapsed ? ' is-collapsed' : ''}`}>
        <div className="v0-sidebar-head">
          <button
            type="button"
            className="v0-brand"
            onClick={() => navigateTo('Dashboard')}
            aria-label={`Go to dashboard — ${shopName}`}
            title={shopName}
          >
            {logoUrl ? (
              <img src={logoUrl} alt={`${shopName} logo`} className="v0-brand-logo" />
            ) : (
              <span className="brand-mark" aria-hidden="true">{shopInitials}</span>
            )}
            <span className="brand-text">
              <strong>{shopName}</strong>
            </span>
          </button>
          <button
            className="v0-sidebar-toggle"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronIcon direction="right" /> : <ChevronIcon direction="left" />}
          </button>
        </div>
        <div className="v0-sidebar-scroll">
          <div className="v0-sidebar-label">Workspace</div>
          <nav className="v0-nav" aria-label="Main navigation">
            {primaryItems.map((item) => (
              <button
                key={item.key}
                className={activeKey === item.key ? 'active' : ''}
                onClick={() => navigateTo(item.key)}
                title={item.label}
                aria-current={activeKey === item.key ? 'page' : undefined}
              >
                <span className="nav-icon"><NavIcon name={item.icon} /></span>
                <span className="nav-label">{item.label}</span>
              </button>
            ))}
          </nav>
          <button
            className="v0-mobile-more-toggle"
            onClick={() => setMobileMoreOpen((value) => !value)}
            aria-expanded={mobileMoreOpen}
            aria-controls="secondary-navigation"
          >
            <span>More</span>
            <Icon name={mobileMoreOpen ? 'chevron-up' : 'chevron-down'} size={16} />
          </button>
          <div className="v0-sidebar-label more-label">More</div>
          <nav
            id="secondary-navigation"
            className={`v0-nav v0-nav-secondary${mobileMoreOpen ? ' mobile-open' : ''}`}
            aria-label="Secondary navigation"
          >
            {moreItems.map((item) => (
              <button
                key={item.key}
                className={activeKey === item.key ? 'active' : ''}
                onClick={() => navigateTo(item.key)}
                title={item.label}
                aria-current={activeKey === item.key ? 'page' : undefined}
              >
                <span className="nav-icon"><NavIcon name={item.icon} /></span>
                <span className="nav-label">{item.label}</span>
              </button>
            ))}
            {adminItems.map((item) => (
              <button
                key={item.key}
                className={activeKey === item.key ? 'active' : ''}
                onClick={() => navigateTo(item.key)}
                title={item.label}
                aria-current={activeKey === item.key ? 'page' : undefined}
              >
                <span className="nav-icon"><NavIcon name={item.icon} /></span>
                <span className="nav-label">{item.label}</span>
              </button>
            ))}
          </nav>
        </div>
        <div className="v0-sidebar-footer">
          <div
            className={`v0-connection connection-${serverState}`}
            role="status"
            aria-live="polite"
            aria-label={serverStatusLabel}
            title={serverStatusLabel}
          >
            <span className="online-dot" aria-hidden="true" />
            <span className="v0-connection-label">{serverStatusLabel}</span>
          </div>
        </div>
      </aside>

      <section className="v0-main">
        <AppHeader
          title={activeLabel}
          user={user}
          onLogout={onLogout}
          onOpenSettings={() => navigateTo('Settings')}
          hideDateTime={activeKey === 'Dashboard'}
        >
          {headerActions}
        </AppHeader>
        <div className="v0-content"><div className="tab-content" key={activeKey}>{children}</div></div>
      </section>
    </main>
  );
}