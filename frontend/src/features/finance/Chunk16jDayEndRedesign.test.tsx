import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { DayEnd } from './DayEnd';

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/day/status') {
      return {
        day_session_id: 'day-1',
        business_date: '2026-12-24',
        status: 'OPEN',
        opening_cash: 5000,
        expected_cash: 12500,
        version: 1,
      };
    }
    if (path === '/backup/status') {
      return { status: 'OK', last_drill: { status: 'PASS', timestamp: '2026-12-24T08:00:00Z', duration_seconds: 1.2 } };
    }
    return {};
  });
});

afterEach(() => cleanup());

describe('Chunk 16j — Cash/Day redesign without Reload/SIM UI', () => {
  it('removes Reload/SIM controls and renders the redesigned Cash/Day layout', async () => {
    render(<ModalProvider><DayEnd isAdmin onError={vi.fn()} /></ModalProvider>);

    expect(await screen.findByRole('heading', { name: 'Cash / Day' })).toBeInTheDocument();
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.getAllByText('Expected Cash').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Other Cash In')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Complete Day End' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cashier Shift End' })).toBeInTheDocument();

    // Reload/SIM UI must NOT appear in Cash/Day tab.
    expect(screen.queryByText(/Day-End Reload/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add Reload/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Dialog/i)).not.toBeInTheDocument();

    // Admin Opening Cash Correction starts collapsed and opens on click.
    expect(screen.queryByPlaceholderText('Correct opening cash')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByPlaceholderText('Correct opening cash')).toBeInTheDocument();
  });
});
