import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

vi.mock('../settings/ShopContext', () => ({
  useShopProfile: () => ({
    profile: null,
    loading: false,
    refetch: vi.fn().mockResolvedValue(undefined),
    getShopName: () => 'Test Shop',
    getLogoDataUrl: () => null,
    getDeveloperPhone: () => '',
  }),
}));

import { api } from '../../api/client';
import { SalesTab } from './POSHome';

const apiMock = vi.mocked(api);

const results = [
  { item_id: '11111111-1111-4111-8111-111111111111', item_code: 'SKU-1', description: 'Test item one', sale_price: '100.00', stock: '5', is_serialized: false },
  { item_id: '22222222-2222-4222-8222-222222222222', item_code: 'SKU-2', description: 'Test item two', sale_price: '200.00', stock: '3', is_serialized: false },
  { item_id: '33333333-3333-4333-8333-333333333333', item_code: 'SKU-3', description: 'Test item three', sale_price: '300.00', stock: '0', is_serialized: false },
];

function installApi(searchResults = results) {
  apiMock.mockImplementation(((path: string) => {
    if (path.startsWith('/inventory/serialized/search')) return Promise.resolve([]);
    if (path.startsWith('/inventory/items/search')) return Promise.resolve(searchResults);
    if (path === '/branch/profile') return Promise.resolve({});
    if (path.startsWith('/invoice-templates/default')) return Promise.resolve({});
    return Promise.resolve({});
  }) as typeof api);
}

beforeEach(() => {
  vi.clearAllMocks();
  installApi();
});

afterEach(() => {
  cleanup();
});

describe('POS live item search', () => {
  it('shows a debounced dropdown and adds the highlighted result with ArrowDown + Enter', async () => {
    render(<SalesTab isAdmin={false} onError={vi.fn()} onNavigate={vi.fn()} />);
    const input = screen.getByPlaceholderText(/Scan barcode/i) as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'test' } });

    await waitFor(() => {
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    });
    const listbox = screen.getByRole('listbox');
    const options = within(listbox).getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options[0]).toHaveTextContent('Test item one');
    expect(options[0]).toHaveTextContent('Rs. 100.00');
    expect(options[0]).toHaveTextContent('Stock 5');

    // First ArrowDown highlights the first row, the second highlights row 2.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(within(screen.getByRole('listbox')).getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByText(/Added: Test item two/)).toBeInTheDocument();
    });
    expect(input.value).toBe('');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(input);
  });

  it('closes the dropdown with Escape without touching the cart', async () => {
    render(<SalesTab isAdmin={false} onError={vi.fn()} onNavigate={vi.fn()} />);
    const input = screen.getByPlaceholderText(/Scan barcode/i) as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'test' } });
    await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument());

    fireEvent.keyDown(input, { key: 'Escape' });

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input.value).toBe('test');
  });

  it('adds the only result on Enter when nothing is highlighted', async () => {
    installApi([results[0]]);
    render(<SalesTab isAdmin={false} onError={vi.fn()} onNavigate={vi.fn()} />);
    const input = screen.getByPlaceholderText(/Scan barcode/i) as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'unique' } });
    await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument());

    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByText(/Added: Test item one/)).toBeInTheDocument();
    });
    expect(input.value).toBe('');
  });
});
