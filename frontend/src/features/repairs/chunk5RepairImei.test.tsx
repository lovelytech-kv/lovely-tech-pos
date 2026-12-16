import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { RepairForm } from './RepairForm';
import { jobSheetHTML, type RepairRow } from './RepairWorkspace';

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockResolvedValue({ repair_id: 'r1', repair_no: 'REP-000001' });
});

afterEach(() => cleanup());

describe('RepairForm — optional IMEI', () => {
  it('saves the IMEI as device_imei and leaves Special Note untouched', async () => {
    const onError = vi.fn();
    render(<RepairForm onError={onError} />);

    fireEvent.change(screen.getByLabelText('Device Brand'), { target: { value: 'Samsung' } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'A15' } });
    fireEvent.change(screen.getByLabelText('IMEI / Serial (optional)'), {
      target: { value: '  356789012345678  ' },
    });
    fireEvent.change(screen.getByLabelText('Reported Fault'), {
      target: { value: 'No display' },
    });
    fireEvent.change(screen.getByLabelText('Special Note'), {
      target: { value: 'Handle with care' },
    });
    fireEvent.click(screen.getByText('Create Repair Job'));

    await waitFor(() => expect(apiMock).toHaveBeenCalled());
    expect(onError).not.toHaveBeenCalled();

    const [path, init] = apiMock.mock.calls[0];
    expect(path).toBe('/repairs');
    const body = JSON.parse(String(init?.body));
    expect(body.device_imei).toBe('356789012345678');
    expect(body.special_note).toBe('Handle with care');
    expect(body.special_note).not.toContain('IMEI');
  });

  it('sends null when the optional IMEI is left empty', async () => {
    render(<RepairForm />);

    fireEvent.change(screen.getByLabelText('Device Brand'), { target: { value: 'Samsung' } });
    fireEvent.change(screen.getByLabelText('Reported Fault'), {
      target: { value: 'Battery' },
    });
    fireEvent.click(screen.getByText('Create Repair Job'));

    await waitFor(() => expect(apiMock).toHaveBeenCalled());
    const body = JSON.parse(String(apiMock.mock.calls[0][1]?.body));
    expect(body.device_imei).toBeNull();
    expect(body.special_note).toBeNull();
  });
});

describe('repair job sheet — IMEI printing', () => {
  const row: RepairRow = {
    repair_id: 'r1',
    repair_no: 'REP-000001',
    status: 'RECEIVED',
    device_brand: 'Samsung',
    model: 'A15',
    customer_name: 'Asha',
    contact_no: '0771234567',
    date_in: '2026-12-16T10:00:00+05:30',
  };

  it('prints IMEI / Serial only when device_imei is present', () => {
    const html = jobSheetHTML({ ...row, device_imei: '356789012345678', special_note: 'Keep sim tray' } as any);
    expect(html).toContain('IMEI / Serial');
    expect(html).toContain('356789012345678');
    expect(html).toContain('Keep sim tray');
  });

  it('omits the IMEI label for repairs without device_imei and still prints legacy notes', () => {
    const legacyNote = 'IMEI/Serial: 111222333444555';
    const html = jobSheetHTML({ ...row, device_imei: null, special_note: legacyNote } as any);
    expect(html).not.toContain('IMEI / Serial</span>');
    expect(html).toContain(legacyNote);
  });
});
