/**
 * Backup status helpers (Chunk 18b).
 *
 * Local backup health and Google Drive health are deliberately separate. A
 * VERIFIED local backup is not proof that the off-site copy exists, so every
 * helper here takes only one side and the UI renders two independent rows.
 */

export type BackupTone = 'ok' | 'warn' | 'danger' | 'neutral';

export type UploadQueueCounts = {
  pending: number;
  in_progress: number;
  success: number;
  failed: number;
  abandoned: number;
};

export type BackupScheduleOut = {
  id: string;
  branch_id: string;
  enabled: boolean;
  schedule_time: string;
  schedule_frequency?: 'daily' | 'weekly' | string;
  schedule_day_of_week?: number | null;
  timezone: string;
  gdrive_enabled: boolean;
  gdrive_sync_mode?: 'folder' | 'rclone' | string;
  gdrive_local_path?: string | null;
  gdrive_retention_count?: number | null;
  gdrive_remote: string;
  gdrive_folder: string;
  last_backup_at?: string | null;
  last_backup_success_at?: string | null;
  last_backup_error?: string | null;
  last_upload_at?: string | null;
  last_upload_success_at?: string | null;
  last_upload_error?: string | null;
  last_attempt_at?: string | null;
  last_scheduled_slot_at?: string | null;
  updated_at?: string | null;
  updated_by?: string | null;
};

export type GDriveStatusOut = {
  configured: boolean;
  rclone_installed: boolean;
  sync_mode?: 'folder' | 'rclone' | string;
  local_path?: string | null;
  retention_count?: number | null;
  suggested_paths?: string[];
  remote?: string | null;
  folder?: string | null;
  last_upload_at?: string | null;
  last_upload_success_at?: string | null;
  last_upload_error?: string | null;
  queue: UploadQueueCounts;
};

export type DrillStatus = {
  status: 'PASS' | 'FAIL' | 'NEVER' | string;
  timestamp?: string | null;
  duration_seconds?: number | null;
  backup_filename?: string | null;
  failure_reason?: string | null;
};

export type BackupPointRow = {
  backup_id: string;
  state: string;
  filename: string;
  sha256: string | null;
  created_at?: string | null;
  verified_at: string | null;
  sync_state: string;
  remote_path?: string | null;
  deleted_at?: string | null;
  queue_id?: string | null;
  upload_status?: string | null;
  upload_attempts?: number | null;
  upload_error?: string | null;
  upload_next_attempt_at?: string | null;
};

export type BackupDeleteResult = {
  ok: boolean;
  backup_id: string;
  filename: string;
  local_deleted: boolean;
  local_error: string | null;
  remote_attempted: boolean;
  remote_deleted: boolean;
  remote_error: string | null;
};

export type BackupCleanupCandidate = {
  backup_id: string;
  filename: string;
  created_at: string;
  size_bytes: number | null;
  remote_queued: boolean;
};

export type BackupCleanupPreview = {
  candidates: BackupCleanupCandidate[];
  count: number;
  total_size_bytes: number;
  will_keep_latest_verified: boolean;
};

export type BackupCleanupFailure = {
  backup_id: string;
  error: string;
};

export type BackupCleanupResult = {
  deleted_count: number;
  failed: BackupCleanupFailure[];
  remote_deleted_count: number;
  local_deleted_count: number;
  more_remaining: number;
};

export type BackupStatusPlus = {
  status: string;
  last_backup_time?: string | null;
  last_drill?: DrillStatus | null;
  backup_schedule?: {
    configured?: boolean;
    enabled?: boolean;
    auto_enabled?: boolean;
    schedule_time?: string;
    schedule_frequency?: 'daily' | 'weekly' | string;
    schedule_day_of_week?: number | null;
    timezone?: string;
    gdrive_enabled?: boolean;
    gdrive_configured?: boolean;
    gdrive_sync_mode?: 'folder' | 'rclone' | string;
    gdrive_local_path?: string | null;
    gdrive_retention_count?: number | null;
    gdrive_remote?: string;
    gdrive_folder?: string;
    last_backup_at?: string | null;
    last_backup_success_at?: string | null;
    last_backup_error?: string | null;
    last_upload_at?: string | null;
    last_upload_success_at?: string | null;
    last_upload_error?: string | null;
    queue?: UploadQueueCounts;
    upload_pending?: number;
    upload_problem?: boolean;
    upload_failed?: number;
    upload_abandoned?: number;
    healthy?: boolean;
  } | null;
  sync_state?: string | null;
  filename?: string | null;
};

const EMPTY_QUEUE: UploadQueueCounts = {
  pending: 0,
  in_progress: 0,
  success: 0,
  failed: 0,
  abandoned: 0,
};

export function emptyQueue(): UploadQueueCounts {
  return { ...EMPTY_QUEUE };
}

export function toMillis(value?: string | null): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function relativeTime(value?: string | null, now: number = Date.now()): string {
  const then = toMillis(value);
  if (then === null) return 'never';
  const diffSeconds = Math.round((then - now) / 1000);
  const abs = Math.abs(diffSeconds);
  const suffix = diffSeconds < 0 ? 'ago' : 'from now';
  if (abs < 60) return 'just now';
  if (abs < 3600) {
    const minutes = Math.round(abs / 60);
    return `${minutes} min ${suffix}`;
  }
  // Keep hours up to 48h so the 24-48h "backup overdue" window is readable
  // ("30 hr ago"), then switch to days.
  if (abs < 86400 * 2) {
    const hours = Math.round(abs / 3600);
    return `${hours} hr ${suffix}`;
  }
  if (abs < 86400 * 30) {
    const days = Math.round(abs / 86400);
    return `${days} day${days === 1 ? '' : 's'} ${suffix}`;
  }
  return new Date(then).toLocaleDateString();
}

export function hoursSince(value?: string | null, now: number = Date.now()): number | null {
  const then = toMillis(value);
  if (then === null) return null;
  return (now - then) / 3_600_000;
}

export function timezoneLabel(timezone: string): string {
  if (timezone === 'Asia/Colombo') return 'Sri Lanka Time (Asia/Colombo)';
  return timezone || 'Asia/Colombo';
}

export function formatZonedDateTime(value?: string | null, timezone = 'Asia/Colombo'): string {
  const ms = toMillis(value);
  if (ms === null) return '—';
  try {
    return new Date(ms).toLocaleString(undefined, {
      timeZone: timezone || 'Asia/Colombo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return new Date(ms).toLocaleString();
  }
}

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** "Today 23:00" / "Tomorrow 23:00" / "Sunday 23:00" in the shop timezone (display only). */
export function nextScheduledRunLabel(
  scheduleTime: string,
  timezone: string,
  now: Date = new Date(),
  frequency: string = 'daily',
  dayOfWeek?: number | null,
): string {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec((scheduleTime || '').trim());
  if (!match) return '—';
  const targetHour = Number(match[1]);
  const targetMinute = Number(match[2]);
  const tz = timezone || 'Asia/Colombo';
  let parts: Record<string, string>;
  try {
    parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
        .formatToParts(now)
        .filter((part) => part.type !== 'literal')
        .map((part) => [part.type, part.value]),
    );
  } catch {
    return '—';
  }
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute);
  const nowMinutes = hour * 60 + minute;
  const targetMinutes = targetHour * 60 + targetMinute;
  const hhmm = `${String(targetHour).padStart(2, '0')}:${String(targetMinute).padStart(2, '0')}`;
  if ((frequency || 'daily').toLowerCase() === 'weekly') {
    const targetDow = dayOfWeek == null ? 6 : Math.max(0, Math.min(6, Number(dayOfWeek)));
    const localDateUtc = new Date(Date.UTC(year, month - 1, day));
    const currentDow = (localDateUtc.getUTCDay() + 6) % 7; // 0=Mon .. 6=Sun
    let delta = (targetDow - currentDow + 7) % 7;
    if (delta === 0 && targetMinutes <= nowMinutes) delta = 7;
    if (delta === 0) return `Today ${hhmm}`;
    if (delta === 1) return `Tomorrow ${hhmm}`;
    return `${DAY_NAMES[targetDow]} ${hhmm}`;
  }
  const dayOffset = targetMinutes > nowMinutes ? 0 : 1;
  const date = new Date(Date.UTC(year, month - 1, day + dayOffset));
  const isoDate = date.toISOString().slice(0, 10);
  if (dayOffset === 0) return `Today ${hhmm}`;
  if (dayOffset === 1) return `Tomorrow ${hhmm}`;
  return `${isoDate} ${hhmm}`;
}

export type BackupView = {
  tone: BackupTone;
  label: string;
  detail: string;
};

export function localBackupView(options: {
  autoEnabled: boolean | null;
  lastSuccess?: string | null;
  now?: number;
}): BackupView {
  const now = options.now ?? Date.now();
  const last = options.lastSuccess ?? null;
  if (options.autoEnabled === false) {
    return {
      tone: 'neutral',
      label: 'Automatic backup disabled',
      detail: last
        ? `Manual backups only · Last: ${relativeTime(last, now)}`
        : 'Manual backups only · No backup yet',
    };
  }
  const hours = hoursSince(last, now);
  if (hours === null) {
    return {
      tone: 'danger',
      label: 'No successful backup yet',
      detail: 'Create a verified backup now.',
    };
  }
  if (hours < 24) {
    return { tone: 'ok', label: `Last backup: ${relativeTime(last, now)}`, detail: 'Local backup is current.' };
  }
  if (hours < 48) {
    return {
      tone: 'warn',
      label: `Last backup: ${relativeTime(last, now)}`,
      detail: 'Backup overdue — check the Backup page.',
    };
  }
  return {
    tone: 'danger',
    label: `Last backup: ${relativeTime(last, now)}`,
    detail: 'Backup overdue — create a backup now.',
  };
}

export function gdriveBackupView(options: {
  configured: boolean | null;
  lastSuccess?: string | null;
  lastError?: string | null;
  queue?: UploadQueueCounts | null;
  now?: number;
}): BackupView {
  const now = options.now ?? Date.now();
  if (options.configured === false) {
    return {
      tone: 'neutral',
      label: 'Google Drive: Not configured',
      detail: 'Connect Google Drive in Settings.',
    };
  }
  const queue = options.queue ?? EMPTY_QUEUE;
  const failed = (queue.failed || 0) + (queue.abandoned || 0);
  if (failed > 0) {
    return {
      tone: 'warn',
      label: `Google Drive: ${failed} failed upload${failed === 1 ? '' : 's'}`,
      detail: 'See the Backup page to retry.',
    };
  }
  const pending = (queue.pending || 0) + (queue.in_progress || 0);
  if (pending > 0) {
    return {
      tone: 'warn',
      label: `Google Drive: ${pending} upload${pending === 1 ? '' : 's'} pending`,
      detail: 'Uploads retry automatically.',
    };
  }
  const last = options.lastSuccess ?? null;
  const hours = hoursSince(last, now);
  if (hours !== null && hours < 24) {
    return {
      tone: 'ok',
      label: `Google Drive: Synced ${relativeTime(last, now)}`,
      detail: 'Off-site copy is current.',
    };
  }
  if (hours !== null) {
    return {
      tone: 'warn',
      label: `Google Drive: Last upload ${relativeTime(last, now)}`,
      detail: 'Check the Backup page for upload status.',
    };
  }
  return {
    tone: 'warn',
    label: 'Google Drive: Not uploaded yet',
    detail: options.lastError ? 'Last upload failed — see the Backup page.' : 'Waiting for the first upload.',
  };
}

export function localBadge(state: string): { tone: BackupTone; label: string } {
  switch ((state || '').toUpperCase()) {
    case 'VERIFIED':
      return { tone: 'ok', label: 'Verified' };
    case 'CREATING':
      return { tone: 'warn', label: 'Creating' };
    case 'FAILED':
      return { tone: 'danger', label: 'Failed' };
    case 'IMPORTED':
      return { tone: 'neutral', label: 'Imported' };
    default:
      return { tone: 'neutral', label: state || 'Unknown' };
  }
}

export function gdriveBadge(status?: string | null): { tone: BackupTone; label: string } {
  switch ((status || '').toUpperCase()) {
    case 'PENDING':
      return { tone: 'warn', label: 'Pending' };
    case 'IN_PROGRESS':
      return { tone: 'warn', label: 'Uploading' };
    case 'SUCCESS':
      return { tone: 'ok', label: 'Synced' };
    case 'FAILED':
      return { tone: 'danger', label: 'Failed' };
    case 'ABANDONED':
      return { tone: 'danger', label: 'Abandoned' };
    case 'CANCELLED':
      return { tone: 'neutral', label: 'Cancelled' };
    default:
      return { tone: 'neutral', label: 'Not queued' };
  }
}

export function isRetryableUpload(status?: string | null): boolean {
  const s = (status || '').toUpperCase();
  return s === 'FAILED' || s === 'ABANDONED';
}
