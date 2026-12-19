import { useEffect, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useShopProfile } from '../features/settings/ShopContext';

const WINDOW_MAXIMIZED_CHANGED_EVENT = 'window-maximized-changed';

async function safeInvoke<T = unknown>(command: string): Promise<T | undefined> {
  try {
    return await invoke<T>(command);
  } catch {
    // Plain browser dev / tests have no Tauri bridge: no-op.
    return undefined;
  }
}

/**
 * Chunk 10b - in-app window chrome. The OS title bar is hidden
 * (`decorations: false`), so this bar provides dragging, brand identity and
 * minimize / maximize / close controls on every screen (login, setup, app).
 * It sits below portal modals (z-index 9999) at z-index 9000.
 */
export function TitleBar() {
  const { profile, getLogoDataUrl } = useShopProfile();
  const [maximized, setMaximized] = useState(false);
  const brandName = profile?.name?.trim() || 'Lovely Tech POS';
  const logoUrl = getLogoDataUrl();

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    (async () => {
      const isMaximized = await safeInvoke<boolean>('window_is_maximized');
      if (active && typeof isMaximized === 'boolean') setMaximized(isMaximized);

      try {
        const off = await listen<boolean>(WINDOW_MAXIMIZED_CHANGED_EVENT, (event) => {
          if (active) setMaximized(Boolean(event.payload));
        });
        if (active) unlisten = off;
        else off();
      } catch {
        // Not running inside Tauri: ignore.
      }
    })();

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const handleMinimize = () => {
    void safeInvoke('window_minimize');
  };

  const handleToggleMaximize = async () => {
    const next = await safeInvoke<boolean>('window_toggle_maximize');
    if (typeof next === 'boolean') {
      setMaximized(next);
    } else {
      const current = await safeInvoke<boolean>('window_is_maximized');
      if (typeof current === 'boolean') setMaximized(current);
    }
  };

  const handleClose = () => {
    void safeInvoke('window_close');
  };

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-brand" data-tauri-drag-region>
        {logoUrl ? (
          <img className="titlebar-logo" src={logoUrl} alt="" data-tauri-drag-region />
        ) : (
          <span className="titlebar-logo titlebar-logo-fallback" aria-hidden="true" data-tauri-drag-region>LT</span>
        )}
        <span className="titlebar-title" data-tauri-drag-region>{brandName}</span>
      </div>
      <div className="titlebar-drag-region" data-tauri-drag-region />
      <div className="titlebar-controls">
        <button
          type="button"
          className="titlebar-button btn-sm btn-icon"
          aria-label="Minimize"
          title="Minimize"
          onClick={handleMinimize}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <line x1="2.5" y1="8" x2="13.5" y2="8" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </button>
        <button
          type="button"
          className="titlebar-button btn-sm btn-icon"
          aria-label={maximized ? 'Restore' : 'Maximize'}
          title={maximized ? 'Restore' : 'Maximize'}
          onClick={handleToggleMaximize}
        >
          {maximized ? (
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.4">
              <rect x="2.5" y="5.5" width="7" height="7" />
              <path d="M5.5 5.5V3.5h7v7h-2" />
            </svg>
          ) : (
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.4">
              <rect x="3" y="3" width="10" height="10" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="titlebar-button titlebar-close btn-sm btn-icon"
          aria-label="Close"
          title="Close"
          onClick={handleClose}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </header>
  );
}

/**
 * App chrome layer: always renders the TitleBar above the current screen
 * (login, setup wizard, or the authenticated dashboard).
 */
export function AppChrome({ children }: { children: ReactNode }) {
  return (
    <div className="app-shell">
      <TitleBar />
      <div className="app-shell-content">{children}</div>
    </div>
  );
}

export default TitleBar;
