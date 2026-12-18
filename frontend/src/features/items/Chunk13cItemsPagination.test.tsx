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
        rows = rows.filter((item) => [
          item.description,
          item.item_code,
          item.brand ?? '',
          item.model ?? '',
          item.compatible_models ?? '',
          ...(item.barcodes || []),
        ].join(' ').toLowerCase().includes(q));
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

function itemsFixture(extra: any[] = []) {
  const newest = makeItem('newest', 'Newest Phone');
  const rest = Array.from({ length: 300 }, (_, index) => {
    const suffix = String(index).padStart(3, '0');
    const needle = index === 250 ? ' Needle250' : '';
    return makeItem(`pos-${suffix}`, `Paged Item ${suffix}${needle}`);
  });
  return [newest, ...extra, ...rest];
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('Chunk 13c — items admin list pagination and search', () => {
  it('shows Load More for more than 200 items and loads the next page on click', async () => {
    installPaginatedApi(itemsFixture());
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);

    await screen.findByText('Newest Phone');
    expect(screen.queryByText('Paged Item 250 Needle250')).not.toBeInTheDocument();
    const loadMore = screen.getByRole('button', { name: 'Load more POS items' });
    expect(loadMore).toBeEnabled();

    fireEvent.click(loadMore);

    await waitFor(() => expect(screen.getByText('Paged Item 250 Needle250')).toBeInTheDocument());
    expect(apiMock).toHaveBeenCalledWith('/items/admin-list?kind=POS&limit=200&offset=200');
    expect(screen.queryByRole('button', { name: 'Load more POS items' })).not.toBeInTheDocument();
  }, 20000);

  it('searches all items beyond 200 rows, hides Load More while searching, and restores it on reset', async () => {
    installPaginatedApi(itemsFixture());
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);

    await screen.findByText('Newest Phone');
    expect(screen.queryByText('Paged Item 250 Needle250')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load more POS items' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search items'), { target: { value: 'Needle250' } });

    await screen.findByText('Paged Item 250 Needle250', {}, { timeout: 5000 });
    const searchCall = apiMock.mock.calls.map(([path]) => String(path))
      .find((path) => path.startsWith('/items/admin-list?kind=POS&q=Needle250'));
    expect(searchCall).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more POS items' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));

    await waitFor(
      () => expect(screen.getByRole('button', { name: 'Load more POS items' })).toBeInTheDocument(),
      { timeout: 5000 },
    );
    expect(screen.getByText('Newest Phone')).toBeInTheDocument();
  }, 20000);

  it('finds a newly added item from an active search after refreshing', async () => {
    const items = itemsFixture();
    installPaginatedApi(items);
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);

    await screen.findByText('Newest Phone');
    fireEvent.change(screen.getByLabelText('Search items'), { target: { value: 'FreshArrival' } });
    await screen.findByText('No items match', {}, { timeout: 5000 });

    items.unshift(makeItem('fresh', 'FreshArrival Phone'));
    fireEvent.click(screen.getByRole('button', { name: /Refresh/i }));

    await screen.findByText('FreshArrival Phone', {}, { timeout: 5000 });
  }, 20000);
});
