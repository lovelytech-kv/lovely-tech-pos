import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { ItemsWorkspace } from './ItemsWorkspace';

const apiMock = vi.mocked(api);

const categories = [
  { id: 'pos1', name: 'Phones', parent_id: null, category_kind: 'POS', category_kind_explicit: true },
  { id: 'rep1', name: 'Displays', parent_id: null, category_kind: 'REPAIR', category_kind_explicit: true },
  { id: 'con1', name: 'Glue & Solder', parent_id: null, category_kind: 'CONSUMABLE', category_kind_explicit: true },
  { id: 'leg1', name: 'Legacy Mixed', parent_id: null, category_kind: 'POS', category_kind_explicit: false },
];

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith('/items/admin-list')) return [];
    if (path === '/items/masters') return { categories, item_types: [] };
    if (path === '/inventory/summary') return [];
    if (path.startsWith('/brands')) return [];
    if (path.startsWith('/phone-models')) return [];
    return {};
  });
});

afterEach(() => cleanup());

describe('Chunk 16j — Items toolbar category filter separation', () => {
  it('shows only matching kind categories in the toolbar filter and excludes explicit cross-kind categories', async () => {
    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);

    const filter = (await screen.findByLabelText('Filter by category')) as HTMLSelectElement;
    // POS tab: POS explicit + legacy implicit POS (NOT REPAIR or CONSUMABLE explicit).
    expect(Array.from(filter.options).map((o) => o.value)).toEqual(['', 'pos1', 'leg1']);

    fireEvent.click(screen.getByRole('tab', { name: /Repair Items/i }));
    expect(Array.from(filter.options).map((o) => o.value)).toEqual(['', 'rep1', 'leg1']);

    fireEvent.click(screen.getByRole('tab', { name: /Consumables/i }));
    expect(Array.from(filter.options).map((o) => o.value)).toEqual(['', 'con1', 'leg1']);
  });
});
