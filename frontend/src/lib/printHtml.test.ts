import { afterEach, describe, expect, it, vi } from 'vitest';
import { printHtml } from './printHtml';

describe('printHtml', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('prints through a hidden iframe without opening a popup', async () => {
    const openSpy = vi.spyOn(window, 'open');
    const printSpy = vi.fn();
    const contentWindowDescriptor = Object.getOwnPropertyDescriptor(
      HTMLIFrameElement.prototype,
      'contentWindow',
    );

    // jsdom creates a fresh Window per iframe, so patch print as the getter is read.
    vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockImplementation(function (
      this: HTMLIFrameElement,
    ) {
      const win = contentWindowDescriptor!.get!.call(this) as Window;
      win.print = printSpy;
      return win;
    });

    const onError = vi.fn();
    const ok = await printHtml(
      '<!DOCTYPE html><html><head><style>body{color:red}</style></head><body><p>Receipt</p></body></html>',
      { onError, cleanupTimeoutMs: 5_000 },
    );

    expect(ok).toBe(true);
    expect(openSpy).not.toHaveBeenCalled();
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();

    const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Receipt print frame"]');
    expect(frame).not.toBeNull();
    expect(frame!.contentDocument!.querySelector('p')?.textContent).toBe('Receipt');

    // The frame is removed shortly after the print dialog closes.
    frame!.contentWindow!.dispatchEvent(new Event('afterprint'));
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    expect(document.querySelector('iframe[title="Receipt print frame"]')).toBeNull();
  });

  it('reports an error when the iframe cannot be created', async () => {
    vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue(null);
    const onError = vi.fn();

    const ok = await printHtml('<html><body>Receipt</body></html>', { onError });

    expect(ok).toBe(false);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('Could not create the print frame'));
    expect(document.querySelector('iframe[title="Receipt print frame"]')).toBeNull();
  });
});
