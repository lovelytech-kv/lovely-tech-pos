import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { ItemsWorkspace } from './ItemsWorkspace';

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

const consumableItem = {
  ...baseItem,
  item_id: 'cons-1',
  item_code: 'GLC0001',
  description: 'Flux paste',
  item_kind: 'CONSUMABLE',
};

function installApi(options: { items?: any[]; posts?: any[] } = {}) {
  const items = options.items ?? [];
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path.startsWith('/items/admin-list')) {
      const params = new URLSearchParams(path.split('?')[1] || '');
      const kind = params.get('kind') || 'POS';
      return items.filter((item) => (item.item_kind || 'POS') === kind);
    }
    if (path === '/items/masters') {
      return {
        categories: [{ id: 'cat1', name: 'Consumables Cat', parent_id: null, code_prefix: 'GLC', unit_prefix: null }],
        item_types: [],
      };
    }
    if (path === '/inventory/summary') return [];
    if (path.startsWith('/brands')) return [];
    if (path.startsWith('/phone-models')) return [];
    if (path.startsWith('/items/check-name')) return { exists: false };
    if (path.endsWith('/variants')) return [];
    if (path.startsWith('/items/categories') && method === 'POST') return { id: 'new-cat', name: 'New' };
    if (path === '/items' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      options.posts?.push(body);
      return { item_id: 'new-cons', item_code: 'GLC0002' };
    }
    if (path.endsWith('/warranty-default')) return {};
    return {};
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('Chunk 8a Part F — Items workspace consumables', () => {
  it('shows consumable items on the Consumables tab only', async () => {
    installApi({
      items: [
        { ...baseItem, item_id: 'pos-1', description: 'Phone case' },
        { ...baseItem, item_id: 'rep-1', description: 'Good screen', item_kind: 'REPAIR' },
        consumableItem,
      ],
    });
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);

    await screen.findByText('Phone case');
    expect(screen.queryByText('Flux paste')).not.toBeInTheDocument();
    expect(apiMock).toHaveBeenCalledWith('/items/admin-list?kind=CONSUMABLE&limit=200&offset=0');

    fireEvent.click(screen.getByRole('tab', { name: /Consumables/ }));
    expect(screen.getByText('Flux paste')).toBeInTheDocument();
    expect(screen.queryByText('Phone case')).not.toBeInTheDocument();
    expect(screen.queryByText('Good screen')).not.toBeInTheDocument();
  });

  it('locks tracking method to QUANTITY_FIFO and sends item_kind CONSUMABLE on create', async () => {
    const posts: any[] = [];
    installApi({ posts });
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);

    fireEvent.click(await screen.findByRole('button', { name: /Add Item/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Consumable' }));

    const tracking = screen.getByLabelText('Tracking Method') as HTMLSelectElement;
    expect(tracking).toBeDisabled();
    expect(tracking.value).toBe('QUANTITY_FIFO');
    expect(Array.from(tracking.options).map((option) => option.value)).toEqual(['QUANTITY_FIFO']);
    expect(screen.getByText(/Consumables are always tracked by Quantity \/ FIFO only/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Brand')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Model')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Compatibility Mode/)).not.toBeInTheDocument();

    // Chunk 13b-2: POS-only sale price/barcode fields are hidden for consumables.
    expect(screen.queryByLabelText(/Sale price/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Item name/), { target: { value: 'Soldering flux' } });
    fireEvent.change(screen.getByLabelText('Category *'), { target: { value: 'cat1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Item' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].item_kind).toBe('CONSUMABLE');
    expect(posts[0].tracking_method).toBe('QUANTITY_FIFO');
    expect(posts[0].category_id).toBe('cat1');
    expect(posts[0].brand).toBeNull();
    expect(posts[0].model).toBeNull();
    expect(posts[0].compatibility_mode).toBeNull();
    expect(posts[0].master_sale_price).toBeNull();
  });
});
