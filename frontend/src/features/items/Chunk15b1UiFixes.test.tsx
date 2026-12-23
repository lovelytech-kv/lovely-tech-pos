import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { ItemsWorkspace } from './ItemsWorkspace';
import { CategoryTypeManager } from './CategoryTypeManager';
import { BrandModelManagerModal } from './BrandModelManagerModal';
import { RepairWorkspace } from '../repairs/RepairWorkspace';

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/permissions/mine') return [{ code: 'ITEM_ADD' }, { code: 'ITEM_EDIT' }];
    if (path.startsWith('/items/admin-list?kind=POS')) {
      return [{
        item_id: 'item-1',
        item_code: 'PHN0001',
        description: 'iPhone 13 128GB',
        brand: 'Apple',
        model: 'iPhone 13',
        compatible_models: null,
        category_id: 'cat-1',
        item_type_id: null,
        item_kind: 'POS',
        tracking_method: 'IMEI',
        compatibility_mode: null,
        brand_id: null,
        brand_name: null,
        model_id: null,
        model_name: null,
        item_compatibility: [],
        master_sale_price: '215000.00',
        low_stock_threshold: 5,
        version: 1,
        is_active: true,
        barcodes: [],
        warranty_default: null,
      }];
    }
    if (path.startsWith('/items/admin-list')) return [];
    if (path === '/items/masters') {
      return {
        categories: [{ id: 'cat-1', name: 'Phones', parent_id: null, category_kind: 'POS', item_count: 1 }],
        item_types: [{ id: 'type-1', code: 'mobile', name: 'Mobile', is_serialized: true, category_id: 'cat-1' }],
      };
    }
    if (path === '/inventory/summary') return [{ item_id: 'item-1', stock: 12 }];
    if (path.startsWith('/brands')) return [{ id: 'b-1', name: 'Apple', is_active: true }];
    if (path.startsWith('/phone-models')) return [{ id: 'm-1', brand_id: 'b-1', brand_name: 'Apple', name: 'iPhone 13', is_active: true }];
    if (path.startsWith('/items/check-name')) return { exists: false };
    if (path.startsWith('/repairs')) return [];
    return [];
  });
});

afterEach(() => cleanup());

describe('Chunk 15b-1 — Critical UI fixes (bugs 55, 56, 57, 58, 60)', () => {
  it('BUG 55: CategoryTypeManager renders Portal modal with grid, form, and footer Close', async () => {
    render(
      <ModalProvider>
        <CategoryTypeManager onClose={vi.fn()} onError={vi.fn()} />
      </ModalProvider>,
    );
    const dialog = await screen.findByRole('dialog', { name: /Categories & Item Types/i });
    expect(dialog.parentElement?.parentElement).toBe(document.body);
    expect(dialog.querySelector('.category-manager-grid')).not.toBeNull();
    expect((await screen.findAllByText('Phones')).length).toBeGreaterThan(0);
    expect(within(dialog).getAllByRole('button', { name: 'Close' }).length).toBeGreaterThanOrEqual(2);
  });

  it('BUG 56: BrandModelManagerModal uses wide Portal modal with structured brand/model forms', async () => {
    render(
      <ModalProvider>
        <BrandModelManagerModal onClose={vi.fn()} />
      </ModalProvider>,
    );
    const dialog = await screen.findByRole('dialog', { name: /Manage Brands and Phone Models/i });
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.querySelector('.modal-card-wide')).not.toBeNull();
    expect(dialog.querySelector('.brand-model-select-full')).not.toBeNull();
    expect(dialog.querySelector('.brand-model-filter-row')).not.toBeNull();
    expect(await screen.findByText('Add Phone Model')).toBeInTheDocument();
  });

  it('BUG 57: Items grid card displays SKU, compact media header, and feature badge', async () => {
    const { container } = render(
      <ModalProvider>
        <ItemsWorkspace isAdmin onError={vi.fn()} />
      </ModalProvider>,
    );
    expect(await screen.findByText('iPhone 13 128GB')).toBeInTheDocument();
    expect(screen.getByText('PHN0001')).toBeInTheDocument();
    expect(container.querySelector('.inv-card-media')).not.toBeNull();
    expect(container.querySelector('.inv-card-initial')).not.toBeNull();
    expect(screen.getByText('FIFO • IMEI • BARCODE')).toHaveClass('feature-badge');
  });

  it('BUG 58: Repair jobs Refresh uses btn-secondary btn-sm and fills full width without selection', async () => {
    const { container } = render(
      <ModalProvider>
        <RepairWorkspace isAdmin onError={vi.fn()} />
      </ModalProvider>,
    );
    const refreshBtn = await screen.findByRole('button', { name: 'Refresh' });
    expect(refreshBtn).toHaveClass('btn-secondary', 'btn-sm');
    expect(container.querySelector('.repairs-master-detail')).not.toBeNull();
    expect(container.querySelector('.repairs-list-pane')).not.toBeNull();
  });

  it('BUG 60: Add New Item modal uses Portal, neutral placeholder, hidden low counter, red error border, disabled Save', async () => {
    render(
      <ModalProvider>
        <ItemsWorkspace isAdmin onError={vi.fn()} />
      </ModalProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Add Item/i }));
    const dialog = await screen.findByRole('dialog', { name: /Add New Item/i });
    expect(dialog.parentElement?.parentElement).toBe(document.body);
    expect(within(dialog).getByText('No image')).toBeInTheDocument();
    expect(within(dialog).queryByText('0/255')).not.toBeInTheDocument();

    const saveBtn = within(dialog).getByRole('button', { name: /Create Item/i });
    expect(saveBtn).toBeDisabled();
    // Footer lives directly under .modal-card (sibling of scrollable .item-modal-body)
    const body = dialog.querySelector('.item-modal-body');
    const footer = dialog.querySelector('.modal-actions');
    expect(body).not.toBeNull();
    expect(footer).not.toBeNull();
    expect(body?.contains(footer as Node)).toBe(false);

    const nameInput = within(dialog).getByLabelText(/Item name \*/i);
    fireEvent.blur(nameInput);
    expect(nameInput).toHaveClass('input-error');
    expect(dialog.querySelector('.field-ok')).toBeNull();

    // Character counter appears only near limit (>= 80% of 255 = 204)
    fireEvent.change(nameInput, { target: { value: 'A'.repeat(210) } });
    expect(within(dialog).getByText('210/255')).toBeInTheDocument();
  });
});
