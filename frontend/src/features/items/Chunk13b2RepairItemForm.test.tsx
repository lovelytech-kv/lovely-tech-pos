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

const categories = [
  { id: 'pos1', name: 'Phones', parent_id: null, category_kind: 'POS' },
  { id: 'rep1', name: 'Displays', parent_id: null, category_kind: 'REPAIR' },
  { id: 'con1', name: 'Shop Supplies', parent_id: null, category_kind: 'CONSUMABLE' },
];

function installApi(options: { posts?: any[]; puts?: any[] } = {}) {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path.startsWith('/items/admin-list')) return [];
    if (path === '/items/masters') return { categories, item_types: [] };
    if (path === '/inventory/summary') return [];
    if (path.startsWith('/brands')) return [];
    if (path.startsWith('/phone-models')) return [];
    if (path.startsWith('/items/check-name')) return { exists: false };
    if (path.startsWith('/items/categories/') && method === 'PUT') {
      const body = JSON.parse(String(init?.body));
      options.puts?.push({ path, body });
      return { id: 'pos1', warning: null };
    }
    if (path === '/items/categories' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      options.posts?.push(body);
      return { id: 'new-cat', name: body.name, category_kind: body.category_kind };
    }
    if (path === '/items' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      options.posts?.push(body);
      return { item_id: 'new-item', item_code: 'REP0001' };
    }
    if (path.endsWith('/warranty-default')) return {};
    return {};
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('Chunk 13b-2 — Repair item form and category separation', () => {
  it('shows dedicated REPAIR fields, filters categories by kind and sends a repair payload', async () => {
    const posts: any[] = [];
    installApi({ posts });
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);

    fireEvent.click(await screen.findByRole('button', { name: /Add Item/i }));

    // POS form: only POS categories in the dropdown.
    const categorySelect = screen.getByLabelText('Category *') as HTMLSelectElement;
    expect(Array.from(categorySelect.options).map((option) => option.value)).toEqual(['', 'pos1']);
    expect(screen.getByLabelText(/Sale price/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Compatibility Mode/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Repair Item' }));

    // POS-only fields disappear for REPAIR; Sale price stays optional at the bottom (Chunk 16o Fix 1).
    expect(screen.queryByLabelText(/Item name/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Sale price.*optional/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Barcode/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Low stock alert/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Brand')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Model')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Compatible models/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Description \/ Quality/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Compatibility Mode/)).toBeInTheDocument();

    const repairCategory = screen.getByLabelText('Category *') as HTMLSelectElement;
    expect(Array.from(repairCategory.options).map((option) => option.value)).toEqual(['', 'rep1']);
    const tracking = screen.getByLabelText('Tracking Method') as HTMLSelectElement;
    expect(Array.from(tracking.options).map((option) => option.value)).toEqual(['QUANTITY_FIFO', 'INDIVIDUAL_UNIT']);

    fireEvent.change(repairCategory, { target: { value: 'rep1' } });
    fireEvent.change(screen.getByLabelText(/^Compatibility Mode/), { target: { value: 'UNIVERSAL' } });
    expect(screen.getByText(/Universal — works with any compatible phone/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Description \/ Quality/), { target: { value: 'X088 Open Mouth' } });
    expect(screen.getByTestId('repair-name-preview').textContent).toContain('X088 OPEN MOUTH');

    fireEvent.click(screen.getByRole('button', { name: 'Create Item' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].item_kind).toBe('REPAIR');
    expect(posts[0].category_id).toBe('rep1');
    expect(posts[0].compatibility_mode).toBe('UNIVERSAL');
    expect(posts[0].tracking_method).toBe('QUANTITY_FIFO');
    expect(posts[0].master_sale_price).toBeNull();
    expect(posts[0].brand).toBeNull();
    expect(posts[0].model).toBeNull();
    expect(posts[0].compatible_models).toBeNull();
    expect(posts[0].item_compatibility).toEqual([]);
  });

  it('shows PART_CONNECTOR_BASED description hint and previews display name', async () => {
    installApi();
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /Add Item/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Repair Item' }));
    fireEvent.change(screen.getByLabelText(/^Compatibility Mode/), { target: { value: 'PART_CONNECTOR_BASED' } });
    expect(screen.getByText(/Part identifier goes in Description/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Description \/ Quality/), { target: { value: 'X088 Open Mouth' } });
    expect(screen.getByTestId('repair-name-preview').textContent).toContain('X088 OPEN MOUTH');
  });

  it('confirms and clears incompatible fields when switching item kind', async () => {
    installApi();
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /Add Item/i }));

    fireEvent.change(screen.getByLabelText(/Sale price/), { target: { value: '250' } });
    fireEvent.change(screen.getByLabelText('Brand'), { target: { value: 'Apple' } });

    fireEvent.click(screen.getByRole('button', { name: 'Repair Item' }));
    expect(await screen.findByText('Switching item kind will clear incompatible fields. Continue?')).toBeInTheDocument();
    const cancelButtons = screen.getAllByRole('button', { name: 'Cancel' });
    fireEvent.click(cancelButtons[cancelButtons.length - 1]);
    expect((screen.getByLabelText(/Sale price/) as HTMLInputElement).value).toBe('250');

    fireEvent.click(screen.getByRole('button', { name: 'Repair Item' }));
    await screen.findByText('Switching item kind will clear incompatible fields. Continue?');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    // Chunk 16o Fix 1: REPAIR items now keep an optional sale price field at the bottom
    await waitFor(() => expect(screen.getByLabelText(/Sale price/i)).toBeInTheDocument());
    expect((screen.getByLabelText(/Sale price/i) as HTMLInputElement).value).toBe('250');

    // Switching back to POS shows the cleared Brand field again.
    fireEvent.click(screen.getByRole('button', { name: 'POS Item' }));
    expect((screen.getByLabelText('Brand') as HTMLInputElement).value).toBe('');
  });

  it('shows only CONSUMABLE categories and locks tracking with no POS or compatibility fields', async () => {
    installApi();
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /Add Item/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Consumable' }));

    const categorySelect = screen.getByLabelText('Category *') as HTMLSelectElement;
    expect(Array.from(categorySelect.options).map((option) => option.value)).toEqual(['', 'con1']);
    expect(screen.queryByLabelText(/Sale price/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Barcode/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Low stock alert/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Brand')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Model')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Compatibility Mode/)).not.toBeInTheDocument();
    const tracking = screen.getByLabelText('Tracking Method') as HTMLSelectElement;
    expect(tracking).toBeDisabled();
    expect(tracking.value).toBe('QUANTITY_FIFO');
  });

  it('manages category kinds in Categories & Item Types and sends category_kind on create/edit', async () => {
    const calls: any[] = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (path === '/items/masters') {
        return {
          categories: categories.map((category) => ({ ...category, code_prefix: null, unit_prefix: null, item_count: 0 })),
          item_types: [],
        };
      }
      if (path === '/items/categories' && method === 'POST') {
        const body = JSON.parse(String(init?.body));
        calls.push({ method, path, body });
        return { id: 'new-cat', name: body.name, category_kind: body.category_kind };
      }
      if (path.startsWith('/items/categories/') && method === 'PUT') {
        const body = JSON.parse(String(init?.body));
        calls.push({ method, path, body });
        return { id: 'pos1', warning: null };
      }
      return {};
    });

    render(<ModalProvider><CategoryTypeManager onClose={vi.fn()} onError={vi.fn()} /></ModalProvider>);
    await screen.findByLabelText('New category name');

    const phoneRow = screen.getAllByText('Phones')
      .find((el) => el.classList.contains('category-manager-name'))
      ?.closest('.category-manager-row') as HTMLElement;
    expect(within(phoneRow).getByText('POS')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('New category name'), { target: { value: 'Screens' } });
    fireEvent.change(screen.getByLabelText('New category kind'), { target: { value: 'REPAIR' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Category' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST').body.category_kind).toBe('REPAIR');

    fireEvent.click(within(phoneRow).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Category kind'), { target: { value: 'REPAIR' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    expect(calls.find((call) => call.method === 'PUT').body.category_kind).toBe('REPAIR');
  });
});
