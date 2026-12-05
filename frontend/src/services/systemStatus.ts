/** Chunk 19 — shared response shapes for /system/autostart and /system/update-*.
 *  These mirror backend/app/api/routes/system.py exactly (quality gate G2).
 */

export type AutostartStatus = {
  enabled: boolean;
  supported: boolean;
  platform: string;
  machine_role: 'SERVER' | 'CLIENT' | string;
  registry_client_present: boolean;
  registry_backend_present: boolean;
  client_command: string | null;
  backend_command: string | null;
  scheduled_task_present?: boolean;
  scheduled_task_name?: string | null;
  backend_autostart_method?: string;
  task_user?: string | null;
  client_autostart_handled?: boolean;
  stored_enabled: boolean;
  updated_at: string | null;
  error: string | null;
};

export type UpdateStatus = {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string | null;
  release_notes_excerpt: string | null;
  checked_at: string | null;
  error: string | null;
  from_cache: boolean;
  rate_limited: boolean;
  published_at: string | null;
  extra: Record<string, unknown>;
};

export const EMPTY_UPDATE_STATUS: UpdateStatus = {
  current_version: '',
  latest_version: null,
  update_available: false,
  release_url: null,
  release_notes_excerpt: null,
  checked_at: null,
  error: null,
  from_cache: false,
  rate_limited: false,
  published_at: null,
  extra: {},
};

export function formatCheckedAt(iso: string | null, now = Date.now()): string {
  if (!iso) return 'Never';
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return 'Unknown';
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 45) return 'Just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}
