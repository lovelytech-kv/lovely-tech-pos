import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from './test-utils';
import { AdminManualServerPanel } from './components/AdminManualServerPanel';

vi.mock('./api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api/client')>();
  return {
    ...actual,
    configureManualServer: vi.fn(),
  };
});

describe('Chunk 4.5 discovery candidate list', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows source labels for multiple discovered servers and lets admin pick one', () => {
    const candidates = [
      { host: '192.168.1.10', port: 8000, baseUrl: 'http://192.168.1.10:8000/api/v1', source: 'udp' as const },
      { host: '192.168.1.11', port: 8000, baseUrl: 'http://192.168.1.11:8000/api/v1', source: 'subnet' as const },
      { host: '192.168.1.12', port: 8000, baseUrl: 'http://192.168.1.12:8000/api/v1', source: 'mdns' as const },
    ];
    render(
      <AdminManualServerPanel
        candidates={candidates}
        onConfigured={vi.fn()}
        onBack={vi.fn()}
        onRetry={async () => {}}
      />,
    );

    expect(screen.getByText('UDP')).toBeInTheDocument();
    expect(screen.getByText('SUBNET')).toBeInTheDocument();
    expect(screen.getByText('MDNS')).toBeInTheDocument();

    const useButtons = screen.getAllByText('Use');
    fireEvent.click(useButtons[1]);
    const input = screen.getByPlaceholderText(/http:\/\/192.168.1.50:8000/) as HTMLInputElement;
    expect(input.value).toBe('http://192.168.1.11:8000/api/v1');
  });
});
