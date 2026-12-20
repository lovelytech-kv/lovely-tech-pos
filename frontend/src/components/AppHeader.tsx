import { ReactNode, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { CASH_CHANGED_EVENT } from '../lib/cashEvents';
import { Icon } from './Icon';
import { ThemeToggle } from '../theme/ThemeToggle';
import { todayLocal } from '../utils/date';
import { nowServer } from '../lib/time';

type HeaderUser = { display_name: string; role: string };

type AppHeaderProps = {
  title: string;
  user: HeaderUser;
  onLogout?: () => void;
  onOpenSettings?: () => void;
  hideDateTime?: boolean;
  children?: ReactNode;
};

type DayStatus = {
  day_session_id?: string | null;
  status?: string;
  expected_cash?: string | number | null;
};

const CASH_FORMAT = new Intl.NumberFormat('en-LK', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: '2-digit',
  month: 'short',
});

const DATE_TITLE_FORMAT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: '2-digit',
  month: 'long',
  year: 'numeric',
});

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function AppHeader({ title, user, onLogout, onOpenSettings, hideDateTime = false, children }: AppHeaderProps) {
  const [now, setNow] = useState<Date>(() => nowServer());
  const [expectedCash, setExpectedCash] = useState<string | number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuItemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Close user menu on outside click or Escape key.
  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (menuWrapRef.current && !menuWrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenuOpen(false);
        menuTriggerRef.current?.focus();
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  // Focus first item when opened via keyboard/click.
  useEffect(() => {
    if (!menuOpen) return;
    const first = menuItemRefs.current.find(Boolean);
    first?.focus();
  }, [menuOpen]);

  function onMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const items = menuItemRefs.current.filter((el): el is HTMLButtonElement => Boolean(el));
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(idx + 1) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  }

  // Header clock - server-adjusted, updates every minute, cleaned up on unmount.
  useEffect(() => {
    const id = window.setInterval(() => setNow(nowServer()), 60000);
    return () => window.clearInterval(id);
  }, []);

  // Live Expected Cash for the open day.  Cashier has DAY_MANAGE, so the
  // existing /day/status endpoint is available to both roles.  It refreshes
  // on every drawer-changing action, on window focus and every 15 seconds.
  useEffect(() => {
    let alive = true;
    const loadExpectedCash = async () => {
      try {
        const status = await api<DayStatus>('/day/status');
        if (alive) setExpectedCash(status?.expected_cash ?? 0);
      } catch {
        if (alive) setExpectedCash(null);
      }
    };
    void loadExpectedCash();
    const timer = window.setInterval(() => { void loadExpectedCash(); }, 15000);
    const onCashChanged = () => { void loadExpectedCash(); };
    const onFocus = () => { void loadExpectedCash(); };
    const onVisibility = () => { if (document.visibilityState === 'visible') void loadExpectedCash(); };
    window.addEventListener(CASH_CHANGED_EVENT, onCashChanged);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener(CASH_CHANGED_EVENT, onCashChanged);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Derive the date from the shop-local calendar date, never UTC.
  const localDate = todayLocal(now);
  const [year, month, day] = localDate.split('-').map(Number);
  const shopDate = new Date(year, month - 1, day);
  const dateLabel = DATE_FORMAT.format(shopDate);
  const dateTitle = DATE_TITLE_FORMAT.format(shopDate);
  // 12-hour shop clock: 2:35 PM (never 14:35).
  const hours24 = now.getHours();
  const hours12 = hours24 % 12 || 12;
  const minutes = pad2(now.getMinutes());
  const meridiem = hours24 < 12 ? 'AM' : 'PM';
  const timeLabel = `${hours12}:${minutes} ${meridiem}`;
  const isoTime = `${pad2(hours24)}:${minutes}`;
  const nameParts = user.display_name.trim().split(/\s+/).filter(Boolean);
  const initials = (nameParts.length >= 2
    ? `${nameParts[0][0]}${nameParts[nameParts.length - 1][0]}`
    : user.display_name.trim().slice(0, 2) || '?').toUpperCase();
  const expectedCashLabel = expectedCash === null
    ? null
    : `Rs. ${CASH_FORMAT.format(Number(expectedCash) || 0)}`;

  return (
    <header className="v0-header app-header glass-card">
      <div className="app-header-title">
        <h1 title={title}>{title}</h1>
        <div className="header-datetime">
          {!hideDateTime && (
            <>
              <span className="header-date-pill">
                <Icon name="calendar" size={15} className="header-date-pill-icon" />
                <time className="header-date-pill-text" dateTime={localDate} title={dateTitle}>{dateLabel}</time>
              </span>
              <span className="header-time-pill">
                <Icon name="clock" size={20} className="header-time-pill-icon" />
                <time className="header-time-pill-text" dateTime={`${localDate}T${isoTime}`} title={timeLabel}>{timeLabel}</time>
              </span>
            </>
          )}
          {expectedCashLabel !== null && (
            <span
              className="header-cash-pill"
              title="Expected cash in the open drawer: opening cash + cash sales + cash in + reload − cash refunds"
              aria-live="polite"
            >
              <Icon name="cash" size={17} className="header-cash-pill-icon" />
              <span className="header-cash-pill-label">Expected Cash:</span>
              <span className="header-cash-pill-label-short">Cash:</span>
              <b className="header-cash-pill-value">{expectedCashLabel}</b>
            </span>
          )}
        </div>
      </div>
      <div className="app-header-actions">
        <ThemeToggle compact />
        {children}
        <div className="app-user-menu" ref={menuWrapRef}>
          <button
            ref={menuTriggerRef}
            type="button"
            className={`app-user-menu-trigger${menuOpen ? ' is-open' : ''}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={`User menu for ${user.display_name}`}
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            <span className="avatar" aria-hidden="true">{initials}</span>
            <span className="app-header-user-text">
              <b>{user.display_name}</b>
              <small>{user.role}</small>
            </span>
            <Icon name="chevron-down" size={14} className="app-user-menu-chevron" />
          </button>
          {menuOpen && (
            <div
              className="app-user-menu-dropdown"
              role="menu"
              aria-label="Account menu"
              onKeyDown={onMenuKeyDown}
            >
              <div className="app-user-menu-info">
                <b>{user.display_name}</b>
                <span className="app-user-menu-role">{user.role}</span>
              </div>
              <div className="app-user-menu-divider" role="separator" />
              {onOpenSettings && (
                <button
                  ref={(el) => { menuItemRefs.current[0] = el; }}
                  type="button"
                  role="menuitem"
                  className="app-user-menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenSettings();
                  }}
                >
                  <Icon name="settings" size={15} />
                  <span>Settings</span>
                </button>
              )}
              {onLogout && (
                <button
                  ref={(el) => { menuItemRefs.current[onOpenSettings ? 1 : 0] = el; }}
                  type="button"
                  role="menuitem"
                  className="app-user-menu-item app-user-menu-logout"
                  onClick={() => {
                    setMenuOpen(false);
                    onLogout();
                  }}
                >
                  <Icon name="arrow-right" size={15} />
                  <span>Logout</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
