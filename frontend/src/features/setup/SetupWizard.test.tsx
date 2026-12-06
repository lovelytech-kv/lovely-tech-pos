import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SetupWizard } from './SetupWizard';

vi.mock('../../api/client', () => ({ api: vi.fn() }));

import { api } from '../../api/client';

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockResolvedValue({ join_mode: 'SERVER_REQUIRES_SETUP' });
});

async function openAdminStep() {
  render(<SetupWizard onComplete={vi.fn()} />);
  await screen.findByText(/Is this the main POS server/i);
  fireEvent.click(screen.getByRole('button', { name: /Continue/i }));
  fireEvent.click(await screen.findByRole('button', { name: /Start a new shop/i }));
  fireEvent.click(await screen.findByRole('button', { name: /Get Started/i }));
  fireEvent.change(await screen.findByPlaceholderText('e.g. Lovely Tech'), { target: { value: 'Test Shop' } });
  fireEvent.click(screen.getByRole('button', { name: /Continue/i }));
  await screen.findByRole('heading', { name: 'Admin account' });
}

describe('SetupWizard validation', () => {
  it('rejects a whitespace-only admin password before calling the API', async () => {
    await openAdminStep();

    fireEvent.change(screen.getByPlaceholderText('admin'), { target: { value: 'owner' } });
    fireEvent.change(screen.getByPlaceholderText('Your name'), { target: { value: 'Shop Owner' } });
    fireEvent.change(screen.getByPlaceholderText('At least 8 characters'), { target: { value: '        ' } });
    fireEvent.change(screen.getByPlaceholderText('Re-enter password'), { target: { value: '        ' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Account & Continue/i }));

    expect(await screen.findByText('Password cannot be only spaces')).toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalledWith('/setup/initialize', expect.anything());
  });

  it('rejects an invalid shop email without leaving the shop step', async () => {
    render(<SetupWizard onComplete={vi.fn()} />);
    await screen.findByText(/Is this the main POS server/i);
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Start a new shop/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Get Started/i }));

    fireEvent.change(await screen.findByPlaceholderText('e.g. Lovely Tech'), { target: { value: 'Test Shop' } });
    fireEvent.change(screen.getByPlaceholderText('shop@example.com'), { target: { value: 'not-an-email' } });
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    await waitFor(() => {
      expect(screen.getByText(/Enter a valid email address/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Shop information/i)).toBeInTheDocument();
  });
});
