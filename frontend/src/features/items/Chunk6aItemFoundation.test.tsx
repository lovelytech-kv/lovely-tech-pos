import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ModalProvider } from '../../ui/modals';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../../api/client';
import { BrandManager } from './BrandModelManager';
import { ItemsWorkspace } from './ItemsWorkspace';

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('Chunk 6a — brand and item hierarchy UI', () => {
  it('adds a brand in the Settings Brands panel and shows it in the list', async () => {
    let brands = [{ id: 'b1', name: 'Apple', is_active: true }];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (path === '/brands?include_inactive=true') return brands;
      if (path === '/brands' && method === 'POST') {
        const body = JSON.parse(String(init?.body));
        const created = { id: 'b2', name: body.name, is_active: true };
        brands = [...brands, created];
        return created;
      }
      return [];
    });

    render(<ModalProvider><BrandManager /></ModalProvider>);
    expect(await screen.findByText('Apple')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('New brand name'), { target: { value: 'Samsung' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Brand' }));
    await waitFor(() => expect(screen.getByText('Samsung')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('Search brands'), { target: { value: 'sam' } });
    expect(screen.getByText('Samsung')).toBeInTheDocument();
    expect(screen.queryByText('Apple')).not.toBeInTheDocument();
  });

  it('marks legacy item types and supports inline brand/model creation for repair compatibility', async () => {
    let brands: any[] = [];
    let models: any[] = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (path.startsWith('/items/admin-list')) return [];
      if (path === '/items/masters') {
        return {
          categories: [{ id: 'cat1', name: 'Charging', parent_id: null }],
          item_types: [
            { id: 't1', code: 'PIN', name: 'Charging Pin', is_serialized: false, category_id: 'cat1' },
            { id: 'legacy', code: 'OLD', name: 'Legacy Type', is_serialized: false, category_id: null },
          ],
        };
      }
      if (path === '/inventory/summary') return [];
      if (path === '/brands?include_inactive=true') return brands;
      if (path === '/brands' && method === 'POST') {
        const body = JSON.parse(String(init?.body));
        const created = { id: `brand-${brands.length + 1}`, name: body.name, is_active: true };
        brands = [...brands, created];
        return created;
      }
      if (path === '/phone-models?include_inactive=true') return models;
      if (path === '/phone-models' && method === 'POST') {
        const body = JSON.parse(String(init?.body));
        const created = {
          id: `model-${models.length + 1}`, brand_id: body.brand_id, name: body.name, is_active: true,
        };
        models = [...models, created];
        return created;
      }
      if (path === '/items' && method === 'POST') return { item_id: 'new-1', item_code: 'LVT0001' };
      if (path.endsWith('/warranty-default')) return {};
      return [];
    });

    render(<ModalProvider><ItemsWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /Add Item/i }));
    fireEvent.change(screen.getByLabelText('Category *'), { target: { value: 'cat1' } });

    const itemTypeSelect = screen.getByLabelText(/Item type/i);
    const options = Array.from((itemTypeSelect as HTMLSelectElement).options).map((o) => o.textContent);
    expect(options.some((text) => text?.includes('Charging Pin'))).toBe(true);
    expect(options.some((text) => text?.includes('Legacy Type') && text?.includes('Legacy (Uncategorized)'))).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Repair Item' }));
    expect(screen.getByLabelText(/^Compatibility Mode/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Compatibility Mode/), { target: { value: 'MODEL_SPECIFIC' } });

    const brandSelect = screen.getByLabelText('Compatibility brand') as HTMLSelectElement;
    fireEvent.change(brandSelect, { target: { value: '__add_brand__' } });
    fireEvent.change(screen.getByLabelText('Inline new brand name'), { target: { value: 'Google' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(brandSelect.value).toBe('brand-1'));

    const modelSelect = screen.getByLabelText('Compatible model') as HTMLSelectElement;
    await waitFor(() => expect(modelSelect).not.toBeDisabled());
    fireEvent.change(modelSelect, { target: { value: '__add_model__' } });
    fireEvent.change(screen.getByLabelText('Inline new model name'), { target: { value: 'Pixel 9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(modelSelect.value).toBe('model-1'));

    // Switching mode away clears the selected brand/model.
    fireEvent.change(screen.getByLabelText(/^Compatibility Mode/), { target: { value: 'UNIVERSAL' } });
    expect(screen.queryByLabelText('Compatibility brand')).not.toBeInTheDocument();
    expect(screen.getByText(/Item Name is generated from Category \+ Description \/ Quality/i)).toBeInTheDocument();
  });
});
