import { describe, expect, it } from 'vitest';
import {
  gdriveBackupView,
  gdriveBadge,
  localBackupView,
  localBadge,
  nextScheduledRunLabel,
  relativeTime,
  timezoneLabel,
} from './backupStatus';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date('2026-12-03T12:00:00+05:30').getTime();

function iso(offsetMs: number): string {
  return new Date(NOW + offsetMs).toISOString();
}

describe('localBackupView', () => {
  it('is green under 24 hours', () => {
    const view = localBackupView({ autoEnabled: true, lastSuccess: iso(-2 * HOUR), now: NOW });
    expect(view.tone).toBe('ok');
    expect(view.label).toContain('Last backup: 2 hr ago');
  });

  it('is amber between 24 and 48 hours', () => {
    const view = localBackupView({ autoEnabled: true, lastSuccess: iso(-30 * HOUR), now: NOW });
    expect(view.tone).toBe('warn');
    expect(view.detail).toMatch(/overdue/i);
  });

  it('is red over 48 hours', () => {
    const view = localBackupView({ autoEnabled: true, lastSuccess: iso(-3 * DAY), now: NOW });
    expect(view.tone).toBe('danger');
    expect(view.label).toContain('3 days ago');
  });

  it('is neutral when the owner disabled automatic backup', () => {
    const view = localBackupView({ autoEnabled: false, lastSuccess: iso(-3 * DAY), now: NOW });
    expect(view.tone).toBe('neutral');
    expect(view.label).toBe('Automatic backup disabled');
    expect(view.detail).toContain('Manual backups only');
  });

  it('is red when auto backup is on but nothing succeeded yet', () => {
    const view = localBackupView({ autoEnabled: true, lastSuccess: null, now: NOW });
    expect(view.tone).toBe('danger');
    expect(view.label).toContain('No successful backup');
  });
});

describe('gdriveBackupView', () => {
  const zeroQueue = { pending: 0, in_progress: 0, success: 0, failed: 0, abandoned: 0 };

  it('is neutral when Drive is not configured', () => {
    const view = gdriveBackupView({ configured: false, queue: zeroQueue, now: NOW });
    expect(view.tone).toBe('neutral');
    expect(view.label).toContain('Not configured');
  });

  it('surfaces failed/abandoned uploads separately from local health', () => {
    const view = gdriveBackupView({
      configured: true,
      lastSuccess: iso(-1 * HOUR),
      queue: { ...zeroQueue, abandoned: 2 },
      now: NOW,
    });
    expect(view.tone).toBe('warn');
    expect(view.label).toContain('2 failed uploads');
  });

  it('surfaces pending uploads', () => {
    const view = gdriveBackupView({
      configured: true,
      queue: { ...zeroQueue, pending: 1 },
      now: NOW,
    });
    expect(view.tone).toBe('warn');
    expect(view.label).toContain('1 upload pending');
  });

  it('is green when the last upload is under 24 hours old', () => {
    const view = gdriveBackupView({
      configured: true,
      lastSuccess: iso(-2 * HOUR),
      queue: zeroQueue,
      now: NOW,
    });
    expect(view.tone).toBe('ok');
    expect(view.label).toContain('Synced 2 hr ago');
  });
});

describe('badges and formatting', () => {
  it('maps local and Google Drive states to separate labels', () => {
    expect(localBadge('VERIFIED')).toEqual({ tone: 'ok', label: 'Verified' });
    expect(localBadge('FAILED').tone).toBe('danger');
    expect(gdriveBadge(undefined).label).toBe('Not queued');
    expect(gdriveBadge('IN_PROGRESS').label).toBe('Uploading');
    expect(gdriveBadge('SUCCESS').label).toBe('Synced');
    expect(gdriveBadge('ABANDONED').tone).toBe('danger');
  });

  it('uses 24-hour time and a clear timezone label', () => {
    expect(timezoneLabel('Asia/Colombo')).toBe('Sri Lanka Time (Asia/Colombo)');
    expect(nextScheduledRunLabel('23:00', 'Asia/Colombo', new Date('2026-12-03T10:00:00+05:30'))).toBe('Today 23:00');
    expect(nextScheduledRunLabel('23:00', 'Asia/Colombo', new Date('2026-12-03T23:30:00+05:30'))).toBe('Tomorrow 23:00');
    expect(nextScheduledRunLabel('bad', 'Asia/Colombo')).toBe('—');
  });

  it('formats relative times without inventing a future', () => {
    expect(relativeTime(iso(-30_000), NOW)).toBe('just now');
    expect(relativeTime(iso(-90 * 60_000), NOW)).toBe('2 hr ago');
    expect(relativeTime(null, NOW)).toBe('never');
  });
});
