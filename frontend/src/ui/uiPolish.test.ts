import { describe, expect, it } from 'vitest';
// @ts-expect-error node:fs is available at test runtime; the app build does not include @types/node.
import { readFileSync } from 'node:fs';

declare const process: { cwd(): string };
const cwd = process.cwd().replace(/\\/g, '/');
const cssPath = cwd.endsWith('/frontend') ? `${cwd}/src/styles.css` : `${cwd}/frontend/src/styles.css`;
const css = readFileSync(cssPath, 'utf8');

function declarations(source: string, property: string): string[] {
  const re = new RegExp(`(?<![\\w-])${property}\\s*:\\s*([^;}{]+?)(?=\\s*[;}])`, 'g');
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(source))) out.push(match[1].trim());
  return out;
}

describe('Chunk 10a — UI polish contracts', () => {
  it('defines the typography, weight, line-height and spacing tokens', () => {
    for (const token of [
      '--text-xs',
      '--text-sm',
      '--text-md',
      '--text-base',
      '--text-lg',
      '--text-xl',
      '--text-2xl',
      '--text-3xl',
      '--fw-normal',
      '--fw-medium',
      '--fw-semibold',
      '--fw-bold',
      '--leading-tight',
      '--leading-normal',
      '--leading-table',
      '--space-1',
      '--space-2',
      '--space-3',
      '--space-4',
      '--space-5',
      '--space-6',
      '--space-8',
    ]) {
      expect(css, `missing token ${token}`).toMatch(new RegExp(`${token}\\s*:`));
    }
  });

  it('uses typography tokens for every font-size declaration', () => {
    const allowed = /^(var\(--text-(2xs|xs|sm|md|base|lg|xl|2xl|3xl)\)(!important)?|inherit|0|clamp\([^)]+\)|2\.5rem|3\.25rem|58px)$/;
    const sizes = declarations(css, 'font-size');
    expect(sizes.length).toBeGreaterThan(100);
    for (const size of sizes) {
      expect(size, `arbitrary font-size: ${size}`).toMatch(allowed);
    }
  });

  it('uses only standard font-weight tokens (400/500/600/700)', () => {
    const weights = declarations(css, 'font-weight');
    expect(weights.length).toBeGreaterThan(50);
    for (const weight of weights) {
      expect(weight, `non-standard font-weight: ${weight}`).toMatch(
        /^var\(--fw-(normal|medium|semibold|bold)\)(!important)?$/,
      );
    }
  });

  it('keeps spacing declarations on the 4px token scale (only 1-3px micro offsets remain raw)', () => {
    const spacingProps = /(?<![-\w])(padding(?:-(?:top|right|bottom|left))?|margin(?:-(?:top|right|bottom|left))?|gap|row-gap|column-gap)\s*:\s*([^;}{]+?)(?=\s*[;}])/g;
    let match: RegExpExecArray | null;
    let seen = 0;
    while ((match = spacingProps.exec(css))) {
      const value = match[2];
      seen++;
      if (/var\(|calc\(|env\(/.test(value)) continue;
      for (const raw of value.match(/-?\d*\.?\d+px/g) ?? []) {
        const n = Math.abs(parseFloat(raw));
        expect(n, `arbitrary spacing value: ${match[1]}: ${value}`).toBeLessThanOrEqual(3);
      }
    }
    expect(seen).toBeGreaterThan(200);
  });

  it('provides shared hover, focus-visible, disabled and active states', () => {
    // Focus ring for buttons, fields, icon buttons, modal close, table rows and toggles.
    expect(css).toMatch(/\.icon-button:focus-visible/);
    expect(css).toMatch(/\.modal-close:focus-visible/);
    expect(css).toMatch(/\.data-table--interactive tbody tr:focus-visible/);
    expect(css).toMatch(/input:focus-visible/);
    expect(css).toMatch(/select:focus-visible/);
    expect(css).toMatch(/textarea:focus-visible/);
    expect(css).toMatch(/\.toggle-row input:focus-visible \+ i/);
    // Disabled controls reduce opacity and show not-allowed.
    expect(css).toMatch(/button:disabled[\s\S]{0,200}opacity:\s*0\.55/);
    expect(css).toMatch(/button:disabled[\s\S]{0,200}cursor:\s*not-allowed/);
    // Active + loading states.
    expect(css).toMatch(/button\.btn-primary:not\(:disabled\):active/);
    expect(css).toMatch(/button\.btn-primary \.spinner/);
    // Hover on table rows and search dropdown.
    expect(css).toMatch(/\.data-table tbody tr:hover/);
    expect(css).toMatch(/\.sales-suggest-item:hover/);
  });

  it('normalizes modal padding, empty states and POS polish', () => {
    expect(css).toMatch(/\.modal-body\s*\{[^}]*padding:\s*var\(--space-5\)/);
    expect(css).toMatch(/\.modal-actions\s*\{[^}]*justify-content:\s*flex-end/);
    expect(css).toMatch(/\.empty-state\s*\{[^}]*display:\s*grid/);
    expect(css).toMatch(/\.sales-totals \.total-row \.amount\s*\{[^}]*font-size:\s*var\(--text-3xl\)/);
    expect(css).toMatch(/\.sales-complete-btn\s*\{[^}]*background:\s*var\(--accent\)/);
    expect(css).toMatch(/\.data-table,\s*[\s\S]*?\.report-table[\s\S]*?font-size:\s*var\(--text-sm\)/);
  });
});
