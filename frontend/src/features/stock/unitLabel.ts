import { escapeHtml } from '../../utils/escapeHtml';

export type UnitLabelData = {
  serial_number: string;
  item_code?: string | null;
  description?: string | null;
};

/**
 * Small 40mm x 20mm unit label template (Chunk 6c).
 * Text-only by design: the frontend has no barcode library and no new
 * dependency is added for label printing.
 */
export function unitLabelHTML(units: UnitLabelData[]): string {
  const labels = units.map((unit) => {
    const code = escapeHtml(unit.serial_number || '');
    const sku = escapeHtml(unit.item_code || '');
    const description = escapeHtml(unit.description || '');
    return `<div class="unit-label">
      <div class="unit-label-code">${code}</div>
      <div class="unit-label-sku">SKU: ${sku}</div>
      <div class="unit-label-desc">${description}</div>
    </div>`;
  }).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Unit labels</title>
    <link rel="icon" href="data:," />
    <style>
      @page { size: 40mm 20mm; margin: 0; }
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; }
      body { font-family: Arial, Helvetica, sans-serif; color: #000; }
      .unit-label { width: 40mm; height: 20mm; padding: 1.5mm 2mm; overflow: hidden; page-break-after: always; break-after: page; display: flex; flex-direction: column; justify-content: center; gap: 0.5mm; }
      .unit-label:last-child { page-break-after: auto; break-after: auto; }
      .unit-label-code { font-family: 'Consolas', 'Menlo', monospace; font-size: 14pt; line-height: 1.05; font-weight: 800; letter-spacing: 0.03em; }
      .unit-label-sku { font-size: 6.5pt; font-weight: 700; }
      .unit-label-desc { font-size: 6pt; line-height: 1.15; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
      @media print { .unit-label { page-break-after: always; break-after: page; } .unit-label:last-child { page-break-after: auto; break-after: auto; } }
    </style></head><body>${labels}</body></html>`;
}
