import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const confirmMock = vi.fn();
const promptMock = vi.fn();
vi.mock('../../ui/modals', () => ({
  useModal: () => ({ confirm: confirmMock, prompt: promptMock }),
}));
vi.mock('../../ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('../../api/client', () => ({ api: vi.fn() }));

import { api } from '../../api/client';
import { ErrorLogPanel } from './ErrorLogPanel';

const apiMock = vi.mocked(api);

const unresolvedRow = {
  id: 'err-1',
  branch_id: 'branch-1',
  occurred_at: new Date().toISOString(),
  source: 'FRONTEND' as const,
  severity: 'ERROR' as const,
  error_type: 'TypeError',
  message: 'Cannot read property x of undefined',
  stack_trace: 'TypeError: boom\n  at Login (main.tsx:10)',
  context_json: { route: '/pos', build_sha: 'abc' },
  request_id: 'req-1',
  user_id: null,
  user_display_name: null,
  resolved: false,
  resolved_at: null,
  resolved_by: null,
  resolved_by_name: null,
  resolution_note: null,
};

const stats = {
  total_unresolved: 3,
  last_24h: 2,
  last_7d: 3,
  by_source: { FRONTEND: 2, BACKEND: 1 },
  by_severity: { ERROR: 2, FATAL: 1 },
};

function mockApi(options: { detail?: typeof unresolvedRow; failDetail?: boolean } = {}) {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/admin/error-logs/stats') return stats;
    if (path.startsWith('/admin/error-logs?')) {
      return { total: 1, limit: 50, offset: 0, items: [unresolvedRow] };
    }
    if (path === '/admin/error-logs/err-1') {
      if (options.failDetail) throw new Error('detail failed');
      return options.detail ?? unresolvedRow;
    }
    if (path === '/admin/error-logs/cleanup?older_than_days=30') {
      return { deleted: 4, older_than_days: 30 };
    }
    if (path === '/admin/error-logs/err-1/resolve') {
      expect(init?.method).toBe('POST');
      return { id: 'err-1', resolved: true, resolved_at: new Date().toISOString() };
    }
    throw new Error(`unexpected api call: ${path}`);
  });
}

describe('ErrorLogPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    confirmMock.mockReset();
    promptMock.mockReset();
  });

  it('renders stats and error rows, then opens the detail modal', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<ErrorLogPanel onError={vi.fn()} />);

    expect(await screen.findByText('Cannot read property x of undefined')).toBeInTheDocument();
    expect(screen.getAllByText('Unresolved').length).toBeGreaterThan(0);
    expect(screen.getAllByText('3').length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: 'View' }));
    expect(await screen.findByText('Stack trace')).toBeInTheDocument();
    expect(screen.getByText(/TypeError: boom/)).toBeInTheDocument();
    expect(screen.getByText(/route/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeDisabled();
  });

  it('resolves one error with a note and admin password after confirmation', async () => {
    mockApi();
    promptMock.mockResolvedValueOnce('admin-password');
    confirmMock.mockResolvedValueOnce(true);
    const user = userEvent.setup();
    render(<ErrorLogPanel onError={vi.fn()} />);

    await screen.findByText('Cannot read property x of undefined');
    await user.click(screen.getByRole('button', { name: 'View' }));
    await user.type(await screen.findByLabelText('Resolution note (required)'), 'Patched login guard');
    await user.click(screen.getByRole('button', { name: 'Resolve' }));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        '/admin/error-logs/err-1/resolve',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
    const call = apiMock.mock.calls.find(([path]) => path === '/admin/error-logs/err-1/resolve');
    const body = JSON.parse(String(call?.[1]?.body));
    expect(body.resolution_note).toBe('Patched login guard');
    expect(body.admin_password).toBe('admin-password');
    expect(call?.[1]?.skipAuthLogout).toBe(true);
    expect(promptMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'password' }));
  });

  it('shows resolve errors inside the detail modal without closing it', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/admin/error-logs/stats') return stats;
      if (path.startsWith('/admin/error-logs?')) {
        return { total: 1, limit: 50, offset: 0, items: [unresolvedRow] };
      }
      if (path === '/admin/error-logs/err-1') return unresolvedRow;
      if (path === '/admin/error-logs/err-1/resolve') {
        throw new Error('Incorrect admin password');
      }
      throw new Error(`unexpected api call: ${path}`);
    });
    promptMock.mockResolvedValueOnce('wrong');
    confirmMock.mockResolvedValueOnce(true);
    const onError = vi.fn();
    const user = userEvent.setup();
    render(<ErrorLogPanel onError={onError} />);

    await screen.findByText('Cannot read property x of undefined');
    await user.click(screen.getByRole('button', { name: 'View' }));
    await user.type(await screen.findByLabelText('Resolution note (required)'), 'Fixed issue');
    await user.click(screen.getByRole('button', { name: 'Resolve' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect admin password');
    expect(screen.getByRole('dialog', { name: 'Error detail' })).toBeInTheDocument();
  });

  it('deletes only after the cleanup confirmation', async () => {
    mockApi();
    confirmMock.mockResolvedValueOnce(true);
    const user = userEvent.setup();
    render(<ErrorLogPanel onError={vi.fn()} />);

    await screen.findByText('Cannot read property x of undefined');
    await user.click(screen.getByRole('button', { name: 'Delete Resolved Older than 30d' }));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        '/admin/error-logs/cleanup?older_than_days=30',
        expect.objectContaining({ method: 'DELETE' }),
      ),
    );
  });

  it('does not call the API when the cleanup confirmation is cancelled', async () => {
    mockApi();
    confirmMock.mockResolvedValueOnce(false);
    const user = userEvent.setup();
    render(<ErrorLogPanel onError={vi.fn()} />);

    await screen.findByText('Cannot read property x of undefined');
    await user.click(screen.getByRole('button', { name: 'Delete Resolved Older than 30d' }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalled());
    expect(
      apiMock.mock.calls.some(([path]) => String(path).includes('/cleanup')),
    ).toBe(false);
  });
});
