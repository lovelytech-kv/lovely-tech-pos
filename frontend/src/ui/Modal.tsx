import { type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

type ModalProps = {
  children: ReactNode;
  /** Class for the click-catching overlay. Defaults to the shared `modal-overlay`. */
  overlayClassName?: string;
  /** Extra inline styles for the overlay (merged after positioning defaults). */
  overlayStyle?: CSSProperties;
  role?: string;
  ariaLabel?: string;
  ariaModal?: boolean;
  /** Called only when the backdrop itself is pressed, never the dialog card. */
  onBackdropClick?: () => void;
  zIndex?: number;
};

/**
 * Renders modal content at `document.body` through a React portal.
 *
 * WebView2 (the Tauri runtime) can trap `position: fixed` inside ancestors
 * that have `transform`, `filter`, `overflow: hidden` or a stacking context.
 * Portaling to body makes every modal a true viewport-level layer, so the
 * invoice editor and permission dialogs open full-size in the packaged EXE.
 */
export function Modal({
  children,
  overlayClassName = 'modal-overlay',
  overlayStyle,
  role = 'dialog',
  ariaLabel,
  ariaModal = true,
  onBackdropClick,
  zIndex = 9999,
}: ModalProps) {
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      className={overlayClassName}
      role={role}
      aria-modal={ariaModal ? 'true' : undefined}
      aria-label={ariaLabel}
      style={{ zIndex, ...overlayStyle }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onBackdropClick?.();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

export default Modal;
