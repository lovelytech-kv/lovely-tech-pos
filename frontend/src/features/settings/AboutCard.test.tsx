import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AboutCard } from './AboutCard';

vi.mock('../../api/client', () => ({
  api: vi.fn(),
  checkServerHealth: vi.fn().mockResolvedValue({ status: 'ok', version: '0.6.0' }),
}));
vi.mock('../../ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { api } from '../../api/client';
import { toast } from '../../ui/toast';

const apiMock = vi.mocked(api);
const toastMock = vi.mocked(toast);

const status = {
  current_version: '0.6.0',
  latest_version: null as string | null,
  update_available: false,
  release_url: null,
  release_notes_excerpt: null,
  checked_at: '2026-12-04T10:00:00Z',
  error: null as string | null,
  from_cache: false,
  rate_limited: false,
  published_at: null,
  extra: {},
};

function mockApi(checkResult: typeof status) {
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/shop/identity') {
      return { shop_uuid: 'shop-1234', shop_name: 'Test', schema_version: 1, created_at: '2026-01-01' };
    }
    if (path === '/system/update-status') return status;
    if (path === '/system/update-check') return checkResult;
    throw new Error(`unexpected api call: ${path}`);
  });
}

async function runManualCheck(checkResult: typeof status) {
  mockApi(checkResult);
  const user = userEvent.setup();
  render(<AboutCard isAdmin />);
  await screen.findByText(/Updates can be checked anytime/);
  await user.click(screen.getByRole('button', { name: 'Check for Updates' }));
  await user.type(screen.getByLabelText('Admin password'), 'secret');
  await user.click(screen.getByRole('button', { name: 'Check now' }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AboutCard update-check toast', () => {
  it('reports the backend error instead of claiming the app is current', async () => {
    await runManualCheck({
      ...status,
      error: 'No published releases were found for this app.',
    });
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith('No published releases were found for this app.'));
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it('announces an available update', async () => {
    await runManualCheck({
      ...status,
      latest_version: 'v0.6.1',
      update_available: true,
    });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Update available: v0.6.1'));
  });

  it('says the app is current only for a clean up-to-date result', async () => {
    await runManualCheck({ ...status, latest_version: 'v0.6.0' });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('You are on the latest version.'));
  });
});
