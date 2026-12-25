import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
// @ts-expect-error node:fs is available at test runtime; the app build does not include @types/node.
import { readFileSync } from 'node:fs';
import { ModalProvider } from './modals';

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, api: vi.fn() };
});

import { api } from '../api/client';
import { CustomersTab } from '../features/pos/POSHome';
import { RepairWorkspace } from '../features/repairs/RepairWorkspace';
import { RepairHistory } from '../features/repairs/RepairHistory';

const apiMock = vi.mocked(api);

declare const process: { cwd(): string };
const cwd = process.cwd().replace(/\\/g, '/');
const cssPath = cwd.endsWith('/frontend') ? `${cwd}/src/styles.css` : `${cwd}/frontend/src/styles.css`;
const css = readFileSync(cssPath, 'utf8');

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('Chunk 16n — Glass selected & layout CSS contracts', () => {
  it('defines reusable .glass-selected with translucent tint, accent border, blur, and readable text', () => {
    expect(css).toMatch(/\.glass-selected\s*\{[\s\S]*?rgba\(var\(--accent-rgb\),\s*0\.10\)/);
    expect(css).toMatch(/\.glass-selected\s*\{[\s\S]*?border-color:\s*var\(--accent\)/);
    expect(css).toMatch(/backdrop-filter:\s*blur\(8px\)/);
    expect(css).toMatch(/:root\[data-theme="dark"\]\s*\.glass-selected\s*\{[\s\S]*?rgba\(var\(--accent-rgb\),\s*0\.16\)/);
  });

  it('excludes .customer-row and .timeline-row from legacy solid-accent hover selector', () => {
    expect(css).toMatch(/:not\(\.customer-row\)/);
    expect(css).toMatch(/:not\(\.timeline-row\)/);
  });

  it('fixes drawer overlay flex layout and scrollable drawer body rules', () => {
    expect(css).toMatch(/\.drawer-overlay\s*\{[\s\S]*?display:\s*flex/);
    expect(css).toMatch(/\.rh-drawer-body\s*\{[\s\S]*?flex:\s*1\s+1\s+auto[\s\S]*?min-height:\s*0[\s\S]*?overflow-y:\s*auto/);
    expect(css).toMatch(/\.rp-drawer-body\s*\{[\s\S]*?flex:\s*1\s+1\s+auto[\s\S]*?min-height:\s*0[\s\S]*?overflow-y:\s*auto/);
    expect(css).toMatch(/\.cust-drawer-body\s*\{[\s\S]*?flex:\s*1\s+1\s+auto[\s\S]*?min-height:\s*0[\s\S]*?overflow-y:\s*auto/);
  });

  it('documents the UI design standard in styles.css', () => {
    expect(css).toMatch(/UI DESIGN STANDARD/);
    expect(css).toMatch(/Full-width list screens/);
    expect(css).toMatch(/glass selected/i);
  });
});

describe('Chunk 16n — CustomersTab full-width list + profile drawer + new customer modal', () => {
  it('opens customer profile in a drawer on row click and marks selected row with glass-selected', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/customers?q=')) {
        return [{
          customer_id: 'c-1',
          name: 'Nimal Perera',
          contact_no: '+94770290008',
          contact_no_normalized: '+94770290008',
          notes: 'VIP',
          version: 2,
        }];
      }
      if (path === '/customers/c-1/profile') {
        return {
          customer: { customer_id: 'c-1', created_at: '2026-01-10T09:00:00Z' },
          totals: { total_spent: '15000.00', outstanding_credit: '0.00', open_repairs_count: 1, last_visit: '2026-12-20T10:00:00Z' },
          sales_total: 0,
          purchased_items_total: 0,
          sales: [],
          purchased_items: [],
          repairs: [],
          product_warranties: [],
          repair_warranties: [],
          warranty_claims: [],
        };
      }
      return [];
    });

    render(<ModalProvider><CustomersTab onError={vi.fn()} /></ModalProvider>);

    const rowName = await screen.findByText('Nimal Perera');
    const rowButton = rowName.closest('button')!;
    expect(screen.getByText(/077 029 0008/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(rowButton);
    const dialog = await screen.findByRole('dialog', { name: /Customer profile: Nimal Perera/i });
    expect(dialog).toBeInTheDocument();
    expect(rowButton).toHaveClass('is-selected', 'glass-selected');
    expect(await screen.findByText('Rs. 15000.00')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('Chunk 16n — RepairWorkspace full-width list + detail drawer', () => {
  it('removes permanent empty detail panel and opens repair detail drawer on card click', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/repairs') {
        return [{
          repair_id: 'r-10',
          repair_no: 'REP-000010',
          repair_invoice_ref: 'INV-10',
          status: 'CHECKING',
          customer_name: 'Kasun',
          contact_no: '+94771112223',
          device_brand: 'Apple',
          model: 'iPhone 12',
          date_in: '2026-12-21T10:00:00Z',
          total_amount: '5000.00',
          final_amount: '5000.00',
          outstanding: '5000.00',
          version: 1,
        }];
      }
      if (path === '/repairs/r-10') {
        return {
          repair_id: 'r-10',
          repair_no: 'REP-000010',
          repair_invoice_ref: 'INV-10',
          status: 'CHECKING',
          customer_name: 'Kasun',
          contact_no: '+94771112223',
          device_brand: 'Apple',
          model: 'iPhone 12',
          date_in: '2026-12-21T10:00:00Z',
          labour_amount: '1000.00',
          final_amount: '5000.00',
          total_amount: '5000.00',
          outstanding: '5000.00',
          version: 1,
          parts: [],
          payments: [],
        };
      }
      if (path === '/repairs/r-10/timeline') return [];
      return [];
    });

    render(<ModalProvider><RepairWorkspace isAdmin onError={vi.fn()} /></ModalProvider>);
    const jobText = await screen.findByText('REP-000010');
    expect(screen.queryByText('Select a repair job')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    const cardBtn = jobText.closest('button')!;
    fireEvent.click(cardBtn);
    const dialog = await screen.findByRole('dialog', { name: 'Repair REP-000010' });
    expect(dialog).toBeInTheDocument();
    expect(cardBtn.closest('.rp-card')).toHaveClass('selected', 'glass-selected');
    expect(dialog.querySelector('.rp-drawer-body')).toBeInTheDocument();
    expect(dialog.querySelector('.drawer-footer')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('Chunk 16n — RepairHistory scrollable drawer with sticky footer', () => {
  it('portals drawer with scrollable body and sticky footer outside scroll body', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/repairs?')) {
        return {
          items: [{
            repair_id: 'rh-1',
            repair_no: 'REP-000077',
            status: 'DELIVERED',
            customer_name: 'Saman',
            contact_no: '+94775556667',
            device_brand: 'Samsung',
            model: 'A54',
            hand_over_date: '2026-12-20',
            final_amount: '8000.00',
            outstanding: '0.00',
          }],
          total: 1,
          limit: 50,
          offset: 0,
          has_more: false,
        };
      }
      if (path === '/repairs/rh-1') {
        return {
          repair_id: 'rh-1',
          repair_no: 'REP-000077',
          status: 'DELIVERED',
          version: 2,
          customer_name: 'Saman',
          contact_no: '+94775556667',
          device_brand: 'Samsung',
          model: 'A54',
          hand_over_date: '2026-12-20',
          final_amount: '8000.00',
          labour_amount: '2000.00',
          outstanding: '0.00',
          parts: [],
          payments: [],
        };
      }
      if (path === '/repairs/rh-1/timeline') return [];
      return [];
    });

    render(<ModalProvider><RepairHistory onError={vi.fn()} /></ModalProvider>);
    const row = await screen.findByText('REP-000077', {}, { timeout: 2000 });
    fireEvent.click(row);

    const dialog = await screen.findByRole('dialog', { name: 'Repair REP-000077' });
    const body = dialog.querySelector('.rh-drawer-body');
    const footer = dialog.querySelector('.drawer-footer');
    expect(body).toBeInTheDocument();
    expect(footer).toBeInTheDocument();
    expect(body!.contains(footer!)).toBe(false);
    expect(footer!.textContent).toContain('Reprint Job Sheet');
    expect(footer!.textContent).toContain('Close');
  });
});
