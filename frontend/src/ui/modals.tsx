import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../components/Icon';
import { Modal } from './Modal';

type ConfirmOpts = { title?: string; message: string; confirmText?: string; cancelText?: string };
type PromptOpts = {
  title?: string;
  message: string;
  defaultValue?: string;
  placeholder?: string;
  confirmText?: string;
  cancelText?: string;
  type?: 'text' | 'password';
};

type ModalContextValue = {
  confirm: (opts: ConfirmOpts) => Promise<boolean>;
  prompt: (opts: PromptOpts) => Promise<string | null>;
};

const ModalContext = createContext<ModalContextValue | null>(null);

type PendingConfirm = { kind: 'confirm'; opts: ConfirmOpts; resolve: (v: boolean) => void };
type PendingPrompt = { kind: 'prompt'; opts: PromptOpts; resolve: (v: string | null) => void };
type Pending = PendingConfirm | PendingPrompt;

export function ModalProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [input, setInput] = useState('');
  const [revealed, setRevealed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const confirm = useCallback((opts: ConfirmOpts) => {
    return new Promise<boolean>((resolve) => {
      setPending({ kind: 'confirm', opts, resolve });
    });
  }, []);

  const prompt = useCallback((opts: PromptOpts) => {
    return new Promise<string | null>((resolve) => {
      setInput(opts.defaultValue ?? '');
      setRevealed(false);
      setPending({ kind: 'prompt', opts, resolve });
      window.setTimeout(() => inputRef.current?.focus(), 50);
    });
  }, []);

  const close = (result: boolean | string | null) => {
    if (!pending) return;
    if (pending.kind === 'confirm') pending.resolve(result as boolean);
    else pending.resolve(typeof result === 'string' ? result : null);
    setPending(null);
    setRevealed(false);
  };

  const isPassword = pending?.kind === 'prompt' && pending.opts.type === 'password';

  return (
    <ModalContext.Provider value={{ confirm, prompt }}>
      {children}
      {pending && (
        <Modal
          role='dialog'
          ariaModal
          ariaLabel={pending.opts.title || pending.opts.message}
          onBackdropClick={() => close(pending.kind === 'confirm' ? false : null)}
          overlayStyle={{ background: 'rgba(0,0,0,0.55)', display: 'grid', placeItems: 'center', padding: 16 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: 'var(--surface)', border: '1px solid var(--line)',
              borderRadius: 14, padding: '1.25rem', width: 'min(420px, 100%)',
              color: 'var(--text)', boxShadow: '0 20px 48px rgba(0,0,0,0.3)',
            }}
          >
            {pending.opts.title && (
              <h3 style={{ margin: '0 0 0.5rem', fontSize: 'var(--text-base)', fontWeight: 700 }}>
                {pending.opts.title}
              </h3>
            )}
            <p style={{ margin: '0 0 1rem', fontSize: 'var(--text-sm)', lineHeight: 1.5 }}>
              {pending.opts.message}
            </p>
            {pending.kind === 'prompt' && (
              <div style={{ position: 'relative', marginBottom: '1rem' }}>
                <input
                  ref={inputRef}
                  type={isPassword && !revealed ? 'password' : 'text'}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={pending.opts.placeholder}
                  autoComplete={isPassword ? 'current-password' : 'off'}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') close(input);
                    if (e.key === 'Escape') close(null);
                  }}
                  style={{
                    width: '100%',
                    padding: isPassword ? '0.5rem 2.5rem 0.5rem 0.75rem' : '0.5rem 0.75rem',
                    border: '1px solid var(--line)', borderRadius: 8,
                    background: 'var(--surface-2)', color: 'var(--text)',
                    fontSize: 'var(--text-sm)',
                  }}
                />
                {isPassword && (
                  <button
                    type='button'
                    onClick={() => setRevealed((v) => !v)}
                    aria-label={revealed ? 'Hide password' : 'Show password'}
                    title={revealed ? 'Hide password' : 'Show password'}
                    style={{
                      position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)',
                      background: 'transparent', border: 0, cursor: 'pointer',
                      padding: '4px 6px', fontSize: 'var(--text-base)', lineHeight: 1,
                      color: 'var(--muted)',
                    }}
                  >
                    {revealed ? <Icon name="eye-off" size={16} /> : <Icon name="eye" size={16} />}
                  </button>
                )}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type='button'
                className='btn-secondary btn-md'
                onClick={() => close(pending.kind === 'confirm' ? false : null)}
                style={{ padding: '0.5rem 1rem', background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--line)', borderRadius: 8, cursor: 'pointer' }}
              >
                {pending.opts.cancelText ?? 'Cancel'}
              </button>
              <button
                type='button'
                className='btn-primary btn-md'
                onClick={() => close(pending.kind === 'confirm' ? true : input)}
                style={{ padding: '0.5rem 1rem', background: 'var(--accent)', color: '#fff', border: 0, borderRadius: 8, cursor: 'pointer', fontWeight: 600 }}
              >
                {pending.opts.confirmText ?? 'OK'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </ModalContext.Provider>
  );
}

export function useModal(): ModalContextValue {
  const ctx = useContext(ModalContext);
  if (!ctx) throw new Error('useModal must be used within ModalProvider');
  return ctx;
}

/**
 * Like useModal, but falls back to native browser dialogs when a surface is
 * rendered outside ModalProvider (isolated component tests / embedded views).
 * The real app always mounts ModalProvider, so portal modals are used there.
 */
export function useOptionalModal(): ModalContextValue {
  const ctx = useContext(ModalContext);
  if (ctx) return ctx;
  return {
    confirm: async (opts: ConfirmOpts) => {
      const text = opts.title ? `${opts.title}\n\n${opts.message}` : opts.message;
      return Promise.resolve(window.confirm(text));
    },
    prompt: async (opts: PromptOpts) => {
      const text = opts.title ? `${opts.title}\n\n${opts.message}` : opts.message;
      return Promise.resolve(window.prompt(text, opts.defaultValue ?? ''));
    },
  };
}