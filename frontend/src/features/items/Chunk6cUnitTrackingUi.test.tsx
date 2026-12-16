import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { ItemsWorkspace } from './ItemsWorkspace';
import { CategoryTypeManager } from './CategoryTypeManager';

const apiMock = vi.mocked(api);

const baseItem = {
  item_id: 'item-1',
  item_code: 'LVT0001',
  description: 'Tracked item',
  brand: null,
  model: null,
  compatible_models: null,
  category_id: 'cat1',
  item_type_id: null,
  item_kind: 'POS',
  tracking_method: 'QUANTITY_FIFO',
  has_stock_movements: false,
  compatibility_mode: null,
  brand_id: null,
  brand_name: null,
  model_id: null,
  model_name: null,
  item_compatibility: [],
  master_sale_price: '100.00',
  low_stock_threshold: 5,
  version: 1,
  is_active: true,
  barcodes: [],
  warranty_default: null,
};

function installWorkspaceApi(options: { items?: any[]; posts?: any[]; puts?: any[] } = {}) {
  const items = options.items ?? [];
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path.startsWith('/items/admin-list')) {
      const kind = new URLSearchParams(path.split('?')[1] || '').get('kind') || 'POS';
      return items.filter((item) => (item.item_kind || 'POS') === kind);
    }
    if (path === '/items/masters') {
      return {
        categories: [{ id: 'cat1', name: 'Phones', parent_id: null, code_prefix: 'PHN', unit_prefix: 'PHU' }],
        item_types: [],
      };
    }
    if (path === '/inventory/summary') return [];
    if (path.startsWith('/brands')) return [];
    if (path.startsWith('/phone-models')) return [];
    if (path.startsWith('/items/check-name')) return { exists: false };
    if (path.endsWith('/variants')) return [];
    if (path === '/items' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      options.posts?.push(body);
      return { item_id: 'new-item', item_code: 'LVT0002' };
    }
    if (path.endsWith('/warranty-default')) return {};
    if (/^\/items\/[^/]+$/.test(path) && method === 'PUT') {
      const body = JSON.parse(String(init?.body));
      options.puts?.push({ path, body });
      return { ...baseItem, ...body };
    }
    return {};
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('Chunk 6c Part A — tracking method selector', () => {
  it('defaults new POS items to QUANTITY_FIFO and shows method helper text', async () => {
    installWorkspaceApi();
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /Add Item/i }));

    const select = screen.getByLabelText('Tracking Method') as HTMLSelectElement;
    expect(select.value).toBe('QUANTITY_FIFO');
    const values = Array.from(select.options).map((option) => option.value);
    expect(values).toEqual(['QUANTITY_FIFO', 'IMEI', 'INDIVIDUAL_UNIT']);
    expect(screen.getByText('Counted stock; FIFO costing. No per-unit codes.')).toBeInTheDocument();

    fireEvent.change(select, { target: { value: 'INDIVIDUAL_UNIT' } });
    expect(screen.getByText('Each physical unit gets an auto code (e.g., DSP00001).')).toBeInTheDocument();

    fireEvent.change(select, { target: { value: 'IMEI' } });
    expect(screen.getByText('Each unit identified by IMEI / serial number.')).toBeInTheDocument();
  });

  it('does not offer IMEI tracking for REPAIR items', async () => {
    installWorkspaceApi();
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /Add Item/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Repair Item' }));

    const select = screen.getByLabelText('Tracking Method') as HTMLSelectElement;
    const values = Array.from(select.options).map((option) => option.value);
    expect(values).toEqual(['QUANTITY_FIFO', 'INDIVIDUAL_UNIT']);
    expect(values).not.toContain('IMEI');
  });

  it('sends tracking_method when creating an item', async () => {
    const posts: any[] = [];
    installWorkspaceApi({ posts });
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /Add Item/i }));

    fireEvent.change(screen.getByLabelText(/Item name/), { target: { value: 'Unit tracked phone' } });
    fireEvent.change(screen.getByLabelText('Category *'), { target: { value: 'cat1' } });
    fireEvent.change(screen.getByLabelText(/Sale price/), { target: { value: '500' } });
    fireEvent.change(screen.getByLabelText('Tracking Method'), { target: { value: 'INDIVIDUAL_UNIT' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Item' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].tracking_method).toBe('INDIVIDUAL_UNIT');
  });

  it('disables tracking method for a cashier on an item with stock movements', async () => {
    installWorkspaceApi({ items: [{ ...baseItem, has_stock_movements: true }] });
    render(<ModalProvider><ItemsWorkspace isAdmin={false} onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /Open Tracked item/i }));

    const select = screen.getByLabelText('Tracking Method') as HTMLSelectElement;
    expect(select).toBeDisabled();
    expect(screen.getByText('Cannot change tracking method after stock exists')).toBeInTheDocument();
  });

  it('prompts admin for override reason and password when changing tracking on an item with movements', async () => {
    const puts: any[] = [];
    installWorkspaceApi({
      items: [{ ...baseItem, has_stock_movements: true }],
      puts,
    });
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /Edit Tracked item/i }));

    const select = screen.getByLabelText('Tracking Method') as HTMLSelectElement;
    expect(select).not.toBeDisabled();
    fireEvent.change(select, { target: { value: 'INDIVIDUAL_UNIT' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Item' }));

    const reasonInput = await screen.findByPlaceholderText('Override reason');
    fireEvent.change(reasonInput, { target: { value: 'Reclassify as individual units' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    const passwordInput = await screen.findByPlaceholderText('Password');
    fireEvent.change(passwordInput, { target: { value: 'admin-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.tracking_method).toBe('INDIVIDUAL_UNIT');
    expect(puts[0].body.admin_override).toBe(true);
    expect(puts[0].body.override_reason).toBe('Reclassify as individual units');
  });
});

describe('Chunk 6c Part G — category code prefixes', () => {
  const categories = [
    { id: 'c1', name: 'Phones', parent_id: null, code_prefix: 'IMD', unit_prefix: 'DSP', item_count: 4 },
    { id: 'c2', name: 'Accessories', parent_id: null, code_prefix: 'ACC', unit_prefix: 'ACU', item_count: 0 },
  ];

  beforeEach(() => {
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (path === '/items/masters') return { categories, item_types: [] };
      if (path.startsWith('/items/categories/') && method === 'PUT') return { id: 'c1', warning: null };
      return {};
    });
  });

  it('shows prefix fields, helper text and warning for categories with items', async () => {
    const onClose = vi.fn();
    render(<ModalProvider><CategoryTypeManager onClose={onClose} onError={vi.fn()} /></ModalProvider>);
    await screen.findByLabelText('New category name');
    const phoneRow = screen.getAllByText('Phones').find((el) => el.classList.contains('category-manager-name'))?.closest('.category-manager-row') as HTMLElement;
    fireEvent.click(within(phoneRow).getByRole('button', { name: 'Edit' }));

    const codePrefix = screen.getByLabelText('Item Code Prefix') as HTMLInputElement;
    const unitPrefix = screen.getByLabelText('Unit Code Prefix') as HTMLInputElement;
    expect(codePrefix.value).toBe('IMD');
    expect(unitPrefix.value).toBe('DSP');
    expect(screen.getByText(/Example: IMD/)).toBeInTheDocument();
    expect(screen.getByText('Changing the prefix will not rename existing items. New items will use the new prefix.')).toBeInTheDocument();

    fireEvent.change(codePrefix, { target: { value: 'TOOLONG12345' } });
    expect(screen.getByText(/Item Code Prefix must be 1-10 alphanumeric characters/)).toBeInTheDocument();

    fireEvent.change(codePrefix, { target: { value: 'acc' } });
    expect(screen.getByText('Item Code Prefix is already used by another category')).toBeInTheDocument();

    fireEvent.change(unitPrefix, { target: { value: 'acu' } });
    expect(screen.getByText('Unit Code Prefix is already used by another category')).toBeInTheDocument();
  });

  it('saves valid prefixes and sends null for cleared values', async () => {
    const calls: any[] = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (path === '/items/masters') return { categories, item_types: [] };
      if (path.startsWith('/items/categories/') && method === 'PUT') {
        calls.push({ path, body: JSON.parse(String(init?.body)) });
        return { id: 'c1', warning: null };
      }
      return {};
    });
    render(<ModalProvider><CategoryTypeManager onClose={vi.fn()} onError={vi.fn()} /></ModalProvider>);
    await screen.findByLabelText('New category name');
    const phoneRow = screen.getAllByText('Phones').find((el) => el.classList.contains('category-manager-name'))?.closest('.category-manager-row') as HTMLElement;
    fireEvent.click(within(phoneRow).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Item Code Prefix'), { target: { value: 'new1' } });
    fireEvent.change(screen.getByLabelText('Unit Code Prefix'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body.code_prefix).toBe('NEW1');
    expect(calls[0].body.unit_prefix).toBeNull();
  });
});
