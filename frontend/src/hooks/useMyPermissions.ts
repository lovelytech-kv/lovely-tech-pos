import { useEffect, useState } from 'react';
import { api } from '../api/client';

type PermissionRow = { code: string; name?: string | null; description?: string | null };

export const PERMISSIONS_CHANGED_EVENT = 'ltpos:permissions-changed';

/** Ask every mounted useMyPermissions hook to refetch from the server. */
export function notifyPermissionsChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(PERMISSIONS_CHANGED_EVENT));
}

/**
 * Loads the signed-in user's effective server permission codes from
 * GET /permissions/mine. Per-user overrides (Chunk 42) are already applied by
 * the backend; Admin receives the complete catalogue.
 *
 * Returns `null` while loading so callers can avoid flashing permission-gated
 * surfaces before the server answers.
 *
 * Chunk 13a — the backend reads permissions fresh on every request and
 * invalidates sessions on permission edits, but a long-lived page still needs
 * to refresh its cached permission list. We refetch on mount (login), on
 * window focus, when the tab becomes visible, and on the explicit
 * `ltpos:permissions-changed` event (manual refresh / permission save).
 */
export function useMyPermissions(): string[] | null {
  const [codes, setCodes] = useState<string[] | null>(null);

  useEffect(() => {
    let alive = true;
    let requestSeq = 0;

    const load = () => {
      const seq = ++requestSeq;
      api<PermissionRow[]>('/permissions/mine')
        .then((rows) => {
          if (!alive || seq !== requestSeq) return;
          setCodes(Array.isArray(rows) ? rows.map((row) => String(row.code)) : []);
        })
        .catch(() => {
          if (alive && seq === requestSeq) setCodes([]);
        });
    };

    load();

    const onFocus = () => load();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') load();
    };
    const onChanged = () => load();

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener(PERMISSIONS_CHANGED_EVENT, onChanged);
    return () => {
      alive = false;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener(PERMISSIONS_CHANGED_EVENT, onChanged);
    };
  }, []);

  return codes;
}
