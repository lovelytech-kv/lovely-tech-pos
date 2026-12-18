import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ThemeProvider, useTheme } from './ThemeProvider';

function DensityHarness() {
  const { density, setDensity } = useTheme();
  return (
    <button
      type="button"
      onClick={() => setDensity(density === 'compact' ? 'comfortable' : 'compact')}
    >
      {density}
    </button>
  );
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.density;
});

afterEach(() => cleanup());

describe('Chunk 13c — workspace density', () => {
  it('toggles compact density, updates the root attribute, and persists it', () => {
    render(
      <ThemeProvider>
        <DensityHarness />
      </ThemeProvider>,
    );

    expect(document.documentElement.dataset.density).toBe('comfortable');
    fireEvent.click(screen.getByRole('button', { name: 'comfortable' }));
    expect(document.documentElement.dataset.density).toBe('compact');
    expect(localStorage.getItem('ltpos_density')).toBe('compact');

    fireEvent.click(screen.getByRole('button', { name: 'compact' }));
    expect(document.documentElement.dataset.density).toBe('comfortable');
    expect(localStorage.getItem('ltpos_density')).toBe('comfortable');
  });
});
