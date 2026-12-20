import { useEffect, useRef, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useShopProfile } from '../features/settings/ShopContext';
import { Modal } from '../ui/Modal';
import { Icon } from './Icon';

const WINDOW_MAXIMIZED_CHANGED_EVENT = 'window-maximized-changed';
const WINDOW_CLOSE_REQUESTED_EVENT = 'window-close-requested';

async function safeInvoke<T = unknown>(command: string): Promise<T | undefined> {
  try {
    return await invoke<T>(command);
  } catch {
    // Plain browser dev / tests have no Tauri bridge: no-op.
    return undefined;
  }
}

/**
 * Chunk 10b / 16g - in-app window chrome. The OS title bar is hidden
 * (`decorations: false`), so this bar provides dragging, brand identity and
 * minimize / maximize / close controls on every screen (login, setup, app).
 * Close (X) and OS close requests (Alt+F4) show a confirmation dialog before
 * calling the one-shot `window_close` command.
 * It sits below portal modals (z-index 9999) at z-index 9000.
 */
export function TitleBar() {
  const { profile, getLogoDataUrl } = useShopProfile();
  const [maximized, setMaximized] = useState(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const closeTriggerRef = useRef<HTMLButtonElement>(null);
  const brandName = profile?.name?.trim() || 'Lovely Tech POS';
  const logoUrl = getLogoDataUrl();

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];

    (async () => {
      const isMaximized = await safeInvoke<boolean>('window_is_maximized');
      if (active && typeof isMaximized === 'boolean') setMaximized(isMaximized);

      try {
        const offMax = await listen<boolean>(WINDOW_MAXIMIZED_CHANGED_EVENT, (event) => {
          if (active) setMaximized(Boolean(event.payload));
        });
        if (active) unlisteners.push(offMax);
        else offMax();
      } catch {
        // Not running inside Tauri: ignore.
      }

      try {
        const offClose = await listen(WINDOW_CLOSE_REQUESTED_EVENT, () => {
          if (active && !closingRef.current) {
            setCloseConfirmOpen(true);
          }
        });
        if (active) unlisteners.push(offClose);
        else offClose();
      } catch {
        // Not running inside Tauri: ignore.
      }
    })();

    return () => {
      active = false;
      for (const off of unlisteners) off();
    };
  }, []);

  // Focus Cancel safely and close dialog on Escape.
  useEffect(() => {
    if (!closeConfirmOpen) return;
    cancelBtnRef.current?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !closingRef.current) {
        event.preventDefault();
        event.stopPropagation();
        setCloseConfirmOpen(false);
        closeTriggerRef.current?.focus();
      }
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [closeConfirmOpen]);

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

  const handleCloseClick = () => {
    if (closingRef.current) return;
    setCloseConfirmOpen(true);
  };

  const handleCancelClose = () => {
    if (closingRef.current) return;
    setCloseConfirmOpen(false);
    closeTriggerRef.current?.focus();
  };

  const handleConfirmClose = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    void safeInvoke('window_close');
  };

  return (
    <>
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
            ref={closeTriggerRef}
            type="button"
            className="titlebar-button titlebar-close btn-sm btn-icon"
            aria-label="Close"
            title="Close"
            onClick={handleCloseClick}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      {closeConfirmOpen && (
        <Modal
          role="alertdialog"
          ariaLabel={`Close ${brandName}?`}
          onBackdropClick={handleCancelClose}
          zIndex={10050}
        >
          <div className="modal-card close-confirm-modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header close-confirm-header">
              <div className="close-confirm-title-wrap">
                <span className="close-confirm-icon" aria-hidden="true">
                  <Icon name="warning-triangle" size={18} />
                </span>
                <div>
                  <h3>Close {brandName}?</h3>
                  <p className="muted">Prevent accidental exit</p>
                </div>
              </div>
              <button
                type="button"
                className="modal-close"
                aria-label="Cancel close"
                disabled={closing}
                onClick={handleCancelClose}
              >
                <Icon name="close-x" size={18} />
              </button>
            </div>
            <div className="modal-body close-confirm-body">
              <p>Are you sure you want to close the application? Any unsaved entries on screen will be discarded.</p>
            </div>
            <div className="modal-actions close-confirm-actions">
              <button
                ref={cancelBtnRef}
                type="button"
                className="btn-secondary btn-md"
                disabled={closing}
                onClick={handleCancelClose}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-danger btn-md"
                disabled={closing}
                onClick={handleConfirmClose}
              >
                {closing ? 'Closing…' : 'Close'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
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
