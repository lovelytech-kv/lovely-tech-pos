import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
// @ts-expect-error node:fs is available at test runtime; the app build does not include @types/node.
import { readFileSync } from 'node:fs';

let mockShopName: string | null = 'Test Shop';

vi.mock('../features/settings/ShopContext', () => ({
  useShopProfile: () => ({
    profile: mockShopName ? { name: mockShopName } : null,
    loading: false,
    refetch: vi.fn().mockResolvedValue(undefined),
    getShopName: () => mockShopName || 'Lovely Tech',
    getLogoDataUrl: () => null,
    getDeveloperPhone: () => '',
  }),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { AppChrome, TitleBar } from './TitleBar';

const invokeMock = vi.mocked(invoke);
const listenMock = vi.mocked(listen);

type MaximizedHandler = (event: { payload: boolean }) => void;
let maximizedHandlers: MaximizedHandler[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  mockShopName = 'Test Shop';
  maximizedHandlers = [];
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'window_is_maximized') return false;
    if (command === 'window_toggle_maximize') return true;
    return undefined;
  });
  listenMock.mockImplementation(async (event: string, handler: unknown) => {
    if (event === 'window-maximized-changed') {
      maximizedHandlers.push(handler as MaximizedHandler);
    }
    return () => {};
  });
});

declare const process: { cwd(): string };

describe('Chunk 10b — TitleBar', () => {
  it('renders the brand and three window control buttons with a drag region', async () => {
    const { container } = render(<TitleBar />);

    expect(screen.getByText('Test Shop')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Minimize' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Maximize' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(container.querySelector('[data-tauri-drag-region]')).not.toBeNull();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('window_is_maximized'));
  });

  it('marks every non-button title-bar target as draggable while keeping controls clickable', () => {
    const { container } = render(<TitleBar />);
    const titlebar = container.querySelector('.titlebar');

    expect(titlebar).toHaveAttribute('data-tauri-drag-region');
    expect(titlebar?.querySelector('.titlebar-brand')).toHaveAttribute('data-tauri-drag-region');
    expect(titlebar?.querySelector('.titlebar-logo-fallback')).toHaveAttribute('data-tauri-drag-region');
    expect(titlebar?.querySelector('.titlebar-title')).toHaveAttribute('data-tauri-drag-region');
    expect(titlebar?.querySelector('.titlebar-drag-region')).toHaveAttribute('data-tauri-drag-region');
    expect(titlebar?.querySelectorAll('button[data-tauri-drag-region]')).toHaveLength(0);
  });

  it('falls back to Lovely Tech POS when the shop identity is not loaded', async () => {
    mockShopName = null;
    render(<TitleBar />);
    expect(screen.getByText('Lovely Tech POS')).toBeInTheDocument();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('window_is_maximized'));
  });

  it('calls window_minimize when Minimize is clicked', async () => {
    render(<TitleBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('window_minimize'));
  });

  it('calls window_toggle_maximize and switches to Restore', async () => {
    render(<TitleBar />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('window_is_maximized'));
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('window_toggle_maximize'));
    expect(await screen.findByRole('button', { name: 'Restore' })).toBeInTheDocument();
  });

  it('calls window_close when Close is clicked (one-shot, no confirm)', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<TitleBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('window_close'));
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('updates the maximize icon when window-maximized-changed fires', async () => {
    render(<TitleBar />);
    await waitFor(() => expect(listenMock).toHaveBeenCalledWith('window-maximized-changed', expect.any(Function)));
    expect(maximizedHandlers.length).toBeGreaterThan(0);

    act(() => maximizedHandlers[0]({ payload: true }));
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();

    act(() => maximizedHandlers[0]({ payload: false }));
    expect(screen.getByRole('button', { name: 'Maximize' })).toBeInTheDocument();
  });

  it('silently no-ops when the Tauri invoke bridge is unavailable', async () => {
    invokeMock.mockRejectedValue(new Error('no tauri'));
    render(<TitleBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('window_close'));
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('renders around login/setup content (chrome is always visible)', async () => {
    render(
      <AppChrome>
        <div>Login screen content</div>
      </AppChrome>,
    );
    expect(screen.getByText('Login screen content')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Minimize' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Maximize' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('window_is_maximized'));
  });

  it('offsets app content and fixed alerts below the title bar', () => {
    const cwd = process.cwd().replace(/\\/g, '/');
    const cssPath = cwd.endsWith('/frontend') ? `${cwd}/src/styles.css` : `${cwd}/frontend/src/styles.css`;
    const css = readFileSync(cssPath, 'utf8');
    const shell = /\.app-shell\s*\{([^}]*)\}/.exec(css)?.[1] || '';
    const titlebar = /\.titlebar\s*\{([^}]*)\}/.exec(css)?.[1] || '';
    const offlineBanner = /\.server-offline-banner\s*\{([^}]*)\}/.exec(css)?.[1] || '';
    const toastStack = /\.toast-stack\s*\{([^}]*)\}/.exec(css)?.[1] || '';

    expect(shell).toMatch(/padding-top:\s*var\(--titlebar-height\)/);
    expect(titlebar).toMatch(/position:\s*fixed/);
    expect(titlebar).toMatch(/height:\s*var\(--titlebar-height\)/);
    expect(offlineBanner).toMatch(/top:\s*calc\(var\(--titlebar-height,\s*32px\)\s*\+/);
    expect(toastStack).toMatch(/top:\s*calc\(var\(--titlebar-height,\s*32px\)\s*\+/);
  });

  it('stays below portal modals in the stacking order', () => {
    const cwd = process.cwd().replace(/\\/g, '/');
    const cssPath = cwd.endsWith('/frontend') ? `${cwd}/src/styles.css` : `${cwd}/frontend/src/styles.css`;
    const css = readFileSync(cssPath, 'utf8');
    const match = /\.titlebar\s*\{[^}]*z-index:\s*(\d+)/.exec(css);
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBeLessThan(9999);
  });
});
