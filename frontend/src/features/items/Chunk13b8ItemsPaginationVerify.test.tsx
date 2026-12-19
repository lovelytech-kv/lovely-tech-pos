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
  item_id: '',
  item_code: '',
  description: '',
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

function makeItem(id: string, description: string) {
  return {
    ...baseItem,
    item_id: id,
    item_code: id.toUpperCase(),
    description,
  };
}

function installPaginatedApi(items: any[]) {
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith('/items/admin-list')) {
      const params = new URLSearchParams(path.split('?')[1] || '');
      const kind = params.get('kind') || 'POS';
      const q = (params.get('q') || '').trim().toLowerCase();
      const offset = Number(params.get('offset') || 0);
      const limitParam = params.get('limit');
      const limit = limitParam === null ? null : Number(limitParam);
      let rows = items.filter((item) => (item.item_kind || 'POS') === kind);
      if (q) {
        rows = rows.filter((item) =>
          [
            item.description,
            item.item_code,
            item.brand ?? '',
            item.model ?? '',
            item.compatible_models ?? '',
            ...(item.barcodes || []),
          ]
            .join(' ')
            .toLowerCase()
            .includes(q),
        );
      }
      rows = rows.slice(offset);
      return limit === null ? rows : rows.slice(0, limit);
    }
    if (path === '/items/masters') {
      return {
        categories: [{ id: 'cat1', name: 'Phones', parent_id: null, code_prefix: 'PH', unit_prefix: null }],
        item_types: [],
      };
    }
    if (path === '/inventory/summary') return [];
    if (path.startsWith('/brands')) return [];
    if (path.startsWith('/phone-models')) return [];
    if (path === '/permissions/mine') return [];
    return {};
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('Chunk 13b-8 — Items >200 pagination combined verification', () => {
  it('supports Load More followed by search and reset while keeping >200 pagination intact', async () => {
    const items = Array.from({ length: 420 }, (_, index) => {
      const suffix = String(index).padStart(3, '0');
      const tag = index === 350 ? ' DeepNeedle350' : '';
      return makeItem(`item-${suffix}`, `Catalog Item ${suffix}${tag}`);
    });
    installPaginatedApi(items);
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);

    await screen.findByText('Catalog Item 000');
    const loadMore = screen.getByRole('button', { name: 'Load more POS items' });
    fireEvent.click(loadMore);

    await waitFor(() => expect(screen.getByText('Catalog Item 350 DeepNeedle350')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Load more POS items' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search items'), { target: { value: 'DeepNeedle350' } });
    await waitFor(
      () => expect(screen.queryByText('Catalog Item 000')).not.toBeInTheDocument(),
      { timeout: 5000 },
    );
    expect(screen.getByText('Catalog Item 350 DeepNeedle350')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more POS items' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'Load more POS items' })).toBeInTheDocument(),
      { timeout: 5000 },
    );
    expect(screen.getByText('Catalog Item 000')).toBeInTheDocument();
    expect(screen.getByText('Catalog Item 350 DeepNeedle350')).toBeInTheDocument();
  }, 45000);

  it('places a newly added item at the top of the list after refresh', async () => {
    const items = Array.from({ length: 305 }, (_, index) =>
      makeItem(`it-${String(index).padStart(3, '0')}`, `Existing Item ${String(index).padStart(3, '0')}`),
    );
    installPaginatedApi(items);
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);

    await screen.findByText('Existing Item 000');
    items.unshift(makeItem('brand-new', 'Brand New Top Item'));
    fireEvent.click(screen.getByRole('button', { name: /Refresh/i }));

    await screen.findByText('Brand New Top Item');
    const names = Array.from(document.querySelectorAll('.inv-card-name')).map((el) => el.textContent);
    expect(names[0]).toBe('Brand New Top Item');
  }, 20000);
});
