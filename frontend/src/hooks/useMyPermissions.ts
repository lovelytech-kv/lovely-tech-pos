import { useEffect, useState } from 'react';
import { api } from '../api/client';

type PermissionRow = { code: string; name?: string | null; description?: string | null };

/**
 * Loads the signed-in user's effective server permission codes from
 * GET /permissions/mine. Per-user overrides (Chunk 42) are already applied by
 * the backend; Admin receives the complete catalogue.
 *
 * Returns `null` while loading so callers can avoid flashing permission-gated
 * surfaces before the server answers.
 */
export function useMyPermissions(): string[] | null {
  const [codes, setCodes] = useState<string[] | null>(null);

  useEffect(() => {
    let alive = true;
    api<PermissionRow[]>('/permissions/mine')
      .then((rows) => {
        if (!alive) return;
        setCodes(Array.isArray(rows) ? rows.map((row) => String(row.code)) : []);
      })
      .catch(() => {
        if (alive) setCodes([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  return codes;
}
