import { describe, expect, it } from 'vitest';

import { DEFAULT_TEMPLATES, buildReceiptHTML } from './receiptTemplate';

const shop = {
  getShopName: () => 'Lovely Tech',
  getLogoDataUrl: () => null,
};

const fullShop = { phone: '077 029 0008', address: '', email: '' };

function saleWith(line: Record<string, unknown>) {
  return {
    invoice_no: 'INV-000123',
    sale_datetime: '2026-12-12T10:00:00+05:30',
    lines: [{ description: 'Screen Replacement', quantity: '1', unit_price: '3500.00', final_total: '3500.00', ...line }],
  };
}

async function render(sale: any, showWarrantyDetails: boolean) {
  return buildReceiptHTML(
    sale,
    shop,
    fullShop,
    { ...DEFAULT_TEMPLATES['80mm'], show_logo: false, show_warranty_details: showWarrantyDetails },
    { autoPrint: false },
  );
}

describe('receipt warranty details', () => {
  it('prints duration and expiry under the item when enabled', async () => {
    const html = await render(
      saleWith({
        warranty_type: 'MONTHS',
        warranty_duration_value: 12,
        warranty_expiry_date: '2027-12-12',
        warranty_status: 'ACTIVE',
      }),
      true,
    );
    expect(html).toContain('Warranty: 12 months (12 Dec 2027)');
  });

  it('omits the warranty line when the toggle is off', async () => {
    const html = await render(
      saleWith({
        warranty_type: 'MONTHS',
        warranty_duration_value: 12,
        warranty_expiry_date: '2027-12-12',
      }),
      false,
    );
    expect(html).not.toContain('Warranty:');
  });

  it('uses the custom rule text for CUSTOM warranties', async () => {
    const html = await render(
      saleWith({
        warranty_type: 'CUSTOM',
        warranty_custom_rule: '6 months parts only',
        warranty_expiry_date: '2027-06-12',
      }),
      true,
    );
    expect(html).toContain('Warranty: 6 months parts only (12 Jun 2027)');
  });

  it('skips voided warranties', async () => {
    const html = await render(
      saleWith({
        warranty_type: 'DAYS',
        warranty_duration_value: 30,
        warranty_expiry_date: '2027-01-11',
        warranty_status: 'VOID',
      }),
      true,
    );
    expect(html).not.toContain('Warranty:');
  });

  it('ignores lines without warranty information', async () => {
    const html = await render(saleWith({}), true);
    expect(html).not.toContain('Warranty:');
  });
});
