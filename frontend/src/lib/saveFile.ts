/**
 * Save a generated report/export to disk.
 *
 * In a normal browser we keep the Blob + anchor flow.  Inside the Tauri shell
 * the WebView does not reliably start Blob downloads, so the user is asked for
 * a destination with the native save dialog and the bytes are written through
 * the filesystem plugin.  The dialog adds the chosen path to the fs scope.
 */

export type SaveFilter = { name: string; extensions: string[] };

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function browserDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Returns true when the file was saved, false when the user cancelled the
 * native save dialog. Falls back to a browser download if the plugin is not
 * available (for example when running the Vite dev server).
 */
export async function saveBlob(
  filename: string,
  blob: Blob,
  filters?: SaveFilter[],
): Promise<boolean> {
  if (isTauri()) {
    try {
      const [dialog, fs] = await Promise.all([
        import('@tauri-apps/plugin-dialog'),
        import('@tauri-apps/plugin-fs'),
      ]);
      const path = await dialog.save({ defaultPath: filename, filters });
      if (!path) return false;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await fs.writeFile(path, bytes);
      return true;
    } catch (error) {
      // A missing plugin or a rejected scope must not lose the report; the
      // browser fallback is still better than a silent failure.
      console.warn('Native save failed; falling back to browser download', error);
    }
  }
  browserDownload(filename, blob);
  return true;
}

export function filterForExtension(extension: string): SaveFilter[] {
  const ext = extension.replace(/^\./, '').toLowerCase();
  if (ext === 'xlsx') return [{ name: 'Excel Workbook', extensions: ['xlsx'] }];
  if (ext === 'pdf') return [{ name: 'PDF Document', extensions: ['pdf'] }];
  if (ext === 'txt') return [{ name: 'Text File', extensions: ['txt'] }];
  return [{ name: 'File', extensions: ext ? [ext] : ['*'] }];
}
