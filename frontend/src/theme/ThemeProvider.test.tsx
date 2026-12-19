import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ThemeProvider, useTheme, type Density } from './ThemeProvider';
import { ErrorBoundary } from '../main';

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

  it('BUG 33: validates invalid density values and restores saved density on remount', () => {
    function InvalidHarness() {
      const { density, setDensity } = useTheme();
      return (
        <button type="button" onClick={() => setDensity('bogus' as Density)}>
          {density}
        </button>
      );
    }
    localStorage.setItem('ltpos_density', 'compact');
    const { unmount } = render(
      <ThemeProvider>
        <InvalidHarness />
      </ThemeProvider>,
    );
    expect(document.documentElement.dataset.density).toBe('compact');
    fireEvent.click(screen.getByRole('button', { name: 'compact' }));
    expect(document.documentElement.dataset.density).toBe('comfortable');
    expect(localStorage.getItem('ltpos_density')).toBe('comfortable');
    unmount();

    localStorage.setItem('ltpos_density', 'compact');
    render(
      <ThemeProvider>
        <DensityHarness />
      </ThemeProvider>,
    );
    expect(document.documentElement.dataset.density).toBe('compact');
  });

  it('BUG 33: ErrorBoundary catches render errors and renders friendly fallback with Reload', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    function Boom(): React.ReactElement {
      throw new Error('Test display crash');
    }
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByText(/Test display crash/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    spy.mockRestore();
  });
});
