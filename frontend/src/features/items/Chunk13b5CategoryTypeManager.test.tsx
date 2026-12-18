import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { CategoryTypeManager } from './CategoryTypeManager';

const apiMock = vi.mocked(api);
const categories = [
  { id: 'cat-pos', name: 'Phones', parent_id: null, category_kind: 'POS', item_count: 4 },
  { id: 'cat-repair', name: 'Displays', parent_id: null, category_kind: 'REPAIR', item_count: 2 },
  { id: 'cat-consumable', name: 'Shop Supplies', parent_id: null, category_kind: 'CONSUMABLE', item_count: 1 },
];
let types: Array<Record<string, unknown>> = [];
let createTypeBodies: Array<Record<string, unknown>> = [];

function installApi() {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/items/masters') return { categories, item_types: types };
    if (path === '/items/item-types' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      createTypeBodies.push(body);
      types = [...types, { ...body, id: `type-${types.length + 1}`, code: body.code, category_id: body.category_id }];
      return { id: `type-${types.length}` };
    }
    return {};
  });
}

function renderManager() {
  installApi();
  return render(
    <ModalProvider>
      <CategoryTypeManager onClose={vi.fn()} onError={vi.fn()} />
    </ModalProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  types = [
    { id: 'type-pos', code: 'phone_case', name: 'Phone Case', is_serialized: false, category_id: 'cat-pos' },
    { id: 'type-repair', code: 'display_panel', name: 'Display Panel', is_serialized: true, category_id: 'cat-repair' },
    { id: 'type-legacy', code: 'legacy', name: 'Legacy Type', is_serialized: false, category_id: null },
  ];
  createTypeBodies = [];
  installApi();
});
afterEach(() => cleanup());

describe('Chunk 13b-5 — category and item type manager', () => {
  it('filters item types by the selected category and keeps legacy types in All Categories', async () => {
    renderManager();
    const allPanel = await screen.findByRole('region', { name: 'All Categories — Item Types' });
    expect(within(allPanel).getByText('Phone Case')).toBeInTheDocument();
    expect(within(allPanel).getByText('Display Panel')).toBeInTheDocument();
    expect(within(allPanel).getByText('Legacy Type')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Phones POS 4 items/ }));
    const phonesPanel = screen.getByRole('region', { name: 'Phones — Item Types' });
    expect(within(phonesPanel).getByText('Phone Case')).toBeInTheDocument();
    expect(within(phonesPanel).queryByText('Display Panel')).not.toBeInTheDocument();
    expect(within(phonesPanel).queryByText('Legacy Type')).not.toBeInTheDocument();
  });

  it('filters only the left category list by kind and category search does not change the selected types', async () => {
    renderManager();
    await screen.findByRole('region', { name: 'All Categories — Item Types' });
    fireEvent.click(screen.getByRole('button', { name: /Phones POS 4 items/ }));

    fireEvent.change(screen.getByLabelText('Search categories'), { target: { value: 'Display' } });
    expect(screen.queryByRole('button', { name: /Phones POS 4 items/ })).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Phones — Item Types' })).getByText('Phone Case')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search categories'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'REPAIR' }));
    expect(screen.getByRole('button', { name: /Displays REPAIR 2 items/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Phones POS 4 items/ })).not.toBeInTheDocument();
    const allPanel = screen.getByRole('region', { name: 'All Categories — Item Types' });
    expect(within(allPanel).getByText('Phone Case')).toBeInTheDocument();
    expect(within(allPanel).getByText('Display Panel')).toBeInTheDocument();
  });

  it('opens category editing in the shared Portal modal and retains prefix and kind fields', async () => {
    renderManager();
    await screen.findByRole('region', { name: 'All Categories — Item Types' });
    const phoneRow = screen.getAllByText('Phones').find((element) => element.classList.contains('category-manager-name'))
      ?.closest('.category-manager-row') as HTMLElement;
    fireEvent.click(within(phoneRow).getByRole('button', { name: 'Edit' }));

    const editDialog = screen.getByRole('dialog', { name: 'Edit Category' });
    expect(within(editDialog).getByLabelText('Category name')).toHaveValue('Phones');
    expect(within(editDialog).getByLabelText('Category kind')).toHaveValue('POS');
    expect(within(editDialog).getByLabelText('Item Code Prefix')).toBeInTheDocument();
    expect(within(editDialog).getByLabelText('Unit Code Prefix')).toBeInTheDocument();
  });

  it('opens the add-type modal with the selected category prefilled and creates the scoped type', async () => {
    renderManager();
    await screen.findByRole('region', { name: 'All Categories — Item Types' });
    fireEvent.click(screen.getByRole('button', { name: /Phones POS 4 items/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Item Type' }));

    const nameInput = await screen.findByLabelText('Item type name');
    const categorySelect = screen.getByLabelText('Item type category') as HTMLSelectElement;
    expect(categorySelect.value).toBe('cat-pos');
    fireEvent.change(nameInput, { target: { value: 'Tempered Glass' } });
    const addTypeDialog = screen.getByRole('dialog', { name: 'Add Item Type' });
    fireEvent.click(within(addTypeDialog).getByRole('button', { name: 'Add Item Type' }));

    await waitFor(() => expect(createTypeBodies).toHaveLength(1));
    expect(createTypeBodies[0]).toMatchObject({
      name: 'Tempered Glass',
      code: 'tempered_glass',
      category_id: 'cat-pos',
      is_serialized: false,
    });
    expect(screen.queryByRole('dialog', { name: 'Add Item Type' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Phones — Item Types' })).getByText('Tempered Glass')).toBeInTheDocument();
  });
});
