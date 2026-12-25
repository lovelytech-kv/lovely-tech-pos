import { toast } from '../ui/toast';

export type PrintHtmlOptions = {
  /** Called when the print frame cannot be created or printing fails. */
  onError?: (message: string) => void;
  /**
   * How long to keep the frame alive when the engine never emits `afterprint`.
   * Defaults to two minutes.
   */
  cleanupTimeoutMs?: number;
};

const DEFAULT_CLEANUP_MS = 120_000;
const ASSET_TIMEOUT_MS = 2_000;

function reportError(message: string, options: PrintHtmlOptions): void {
  if (options.onError) options.onError(message);
  else toast.error(message);
}

function waitForImages(doc: Document): Promise<void> {
  const images = Array.from(doc.images || []);
  return Promise.all(
    images.map((image) => {
      if (image.complete) return Promise.resolve();
      return new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        image.addEventListener('load', done, { once: true });
        image.addEventListener('error', done, { once: true });
        // Never hold the print dialog forever on a broken or remote image.
        window.setTimeout(done, ASSET_TIMEOUT_MS);
      });
    }),
  ).then(() => undefined);
}

async function waitForFrameAssets(frameWindow: Window, frameDoc: Document): Promise<void> {
  if (frameDoc.readyState !== 'complete') {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      frameWindow.addEventListener('load', done, { once: true });
      // document.write() can finish without emitting load in some WebViews.
      window.setTimeout(done, 1_500);
    });
  }
  // Custom/web fonts (if a template ever uses one) must be ready before printing.
  if (frameDoc.fonts?.ready) {
    await Promise.race([
      frameDoc.fonts.ready.catch(() => undefined),
      new Promise<void>((resolve) => window.setTimeout(resolve, 500)),
    ]);
  }
  await waitForImages(frameDoc);
}

/**
 * Print an HTML document without opening a popup window.
 *
 * Tauri's webview (and popup-blocking browsers) reject `window.open()`, which
 * used to break receipt printing. Instead we render the document inside a
 * hidden, off-screen iframe and ask that frame's window to print. The iframe is
 * removed once the print dialog closes, with a long timeout as a safety net.
 *
 * The HTML must not contain its own auto-print script; this helper calls
 * `print()` itself once the document and its images are ready.
 */
export async function printHtml(html: string, options: PrintHtmlOptions = {}): Promise<boolean> {
  if (typeof document === 'undefined') {
    reportError('Printing is not available in this environment.', options);
    return false;
  }

  let frame: HTMLIFrameElement | null = null;
  let fallbackTimer: number | undefined;

  const cleanup = () => {
    if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
    fallbackTimer = undefined;
    if (frame?.parentNode) frame.parentNode.removeChild(frame);
    frame = null;
  };

  try {
    const created = document.createElement('iframe');
    created.setAttribute('aria-hidden', 'true');
    created.setAttribute('tabindex', '-1');
    created.setAttribute('title', 'Receipt print frame');
    // Off-screen rather than display:none: some engines render a blank page
    // when the print frame is not laid out at all.
    created.style.position = 'fixed';
    created.style.top = '0';
    created.style.left = '-10000px';
    created.style.width = '0';
    created.style.height = '0';
    created.style.border = '0';
    frame = created;

    (document.body ?? document.documentElement).appendChild(created);

    const frameWindow = created.contentWindow;
    const frameDoc = frameWindow?.document;
    if (!frameWindow || !frameDoc) throw new Error('Could not create the print frame.');

    frameDoc.open();
    frameDoc.write(html);
    frameDoc.close();

    await waitForFrameAssets(frameWindow, frameDoc);

    // Let layout settle before the print dialog snapshots the frame.
    await new Promise<void>((resolve) => window.setTimeout(resolve, 60));

    try {
      frameWindow.addEventListener('afterprint', () => {
        // Give the engine a moment to release the print job before removal.
        window.setTimeout(cleanup, 250);
      }, { once: true });
    } catch {
      // `afterprint` is optional; the timeout below always cleans up.
    }

    fallbackTimer = window.setTimeout(cleanup, options.cleanupTimeoutMs ?? DEFAULT_CLEANUP_MS);

    try {
      if (typeof frameWindow.focus === 'function') frameWindow.focus();
      frameWindow.print();
    } catch (error) {
      cleanup();
      throw error;
    }

    return true;
  } catch (error) {
    cleanup();
    reportError(
      `Could not print: ${error instanceof Error && error.message ? error.message : 'unknown error'}`,
      options,
    );
    return false;
  }
}
