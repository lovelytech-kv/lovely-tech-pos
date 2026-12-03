import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { UpdateAvailableWidget } from './UpdateAvailableWidget';

vi.mock('../../api/client', () => ({ api: vi.fn() }));

import { api } from '../../api/client';

const apiMock = vi.mocked(api);

const available = {
  current_version: '0.6.0',
  latest_version: 'v0.6.1',
  update_available: true,
  release_url: 'https://example.test/release',
  release_notes_excerpt: 'Fixes and improvements',
  checked_at: '2026-12-03T10:00:00Z',
  error: null,
  from_cache: true,
  rate_limited: false,
  published_at: null,
  extra: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockResolvedValue(available);
});

describe('UpdateAvailableWidget', () => {
  it('shows the yellow update card to an admin', async () => {
    render(<UpdateAvailableWidget isAdmin onClose={vi.fn()} />);
    expect(await screen.findByText(/Lovely Tech POS/)).toBeInTheDocument();
    expect(screen.getByText('v0.6.1')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /View Release Notes/i })).toHaveAttribute('href', available.release_url);
    expect(screen.getByRole('button', { name: /Hide Update Available/i })).toBeInTheDocument();
  });

  it('renders nothing for a cashier', () => {
    const { container } = render(<UpdateAvailableWidget isAdmin={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when the app is up to date', async () => {
    apiMock.mockResolvedValue({ ...available, update_available: false, latest_version: 'v0.6.0' });
    const { container } = render(<UpdateAvailableWidget isAdmin />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
