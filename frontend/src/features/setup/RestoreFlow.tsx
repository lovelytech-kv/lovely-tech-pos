import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { toast } from '../../ui/toast';
import { Icon } from '../../components/Icon';

type Props = {
  onComplete: () => void;
  onCancel: () => void;
};

type Step = 'R1' | 'R2' | 'R3' | 'R4';

type InspectResult = {
  valid: boolean;
  format?: string;
  backup_date?: string | null;
  sha256?: string;
  outer_sha256?: string | null;
  size_bytes?: number;
  shop_uuid?: string | null;
  shop_name?: string | null;
  schema_version?: number | null;
  user_count?: number | null;
  branch_count?: number | null;
  source?: string | null;
  backup_point_id?: string | null;
  legacy?: boolean;
  needs_ack?: boolean;
};

type RestoreResult = {
  success: boolean;
  shop_uuid?: string;
  shop_name?: string | null;
  user_count?: number;
  branch_count?: number;
  requires_relogin?: boolean;
  safety_backup?: string;
  legacy?: boolean;
};

type CurrentStatus = {
  is_initialized: boolean;
  shop_uuid: string | null;
  shop_name: string | null;
  user_count: number;
};

const MAX_FILE_BYTES = 500 * 1024 * 1024;
const ALLOWED_EXT = '.ltbak';

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function validateFile(f: File | null): string | null {
  if (!f) return 'Please select a .ltbak file';
  if (!f.name.toLowerCase().endsWith(ALLOWED_EXT)) return 'Only .ltbak files are allowed';
  if (f.size <= 0) return 'File is empty';
  if (f.size > MAX_FILE_BYTES) return `File too large (${formatBytes(f.size)}). Max 500 MB`;
  return null;
}

export function RestoreFlow({ onComplete, onCancel }: Props) {
  const [step, setStep] = useState<Step>('R1');
  const [file, setFile] = useState<File | null>(null);
  const [emergencyKey, setEmergencyKey] = useState('');
  const [showEmergency, setShowEmergency] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [metadata, setMetadata] = useState<InspectResult | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [acknowledgedLegacy, setAcknowledgedLegacy] = useState(false);
  const [currentStatus, setCurrentStatus] = useState<CurrentStatus | null>(null);
  const [replaceText, setReplaceText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [successData, setSuccessData] = useState<RestoreResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!restoring) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [restoring]);

  const fileError = validateFile(file);
  const canInspect = !fileError && !inspecting && !restoring;

  // Chunk 14b polish — wrong-shop detection
  const currentUuid = currentStatus?.shop_uuid || null;
  const backupUuid = metadata?.shop_uuid || null;
  const isInitialized = currentStatus?.is_initialized === true;
  const isDifferentShop = Boolean(isInitialized && currentUuid && backupUuid && currentUuid !== backupUuid);
  const isSameShop = Boolean(isInitialized && currentUuid && backupUuid && currentUuid === backupUuid);
  const isUnknownShop = Boolean(isInitialized && (!currentUuid || !backupUuid));
  const requiresTypeReplace = isDifferentShop;
  const requiresLegacyAck = Boolean(metadata?.legacy);
  const canConfirmRestore =
    confirmed
    && (!requiresTypeReplace || replaceText === 'REPLACE')
    && (!requiresLegacyAck || acknowledgedLegacy);

  async function handleInspect() {
    if (!canInspect || !file) return;
    setError(null);
    setInspecting(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const result = await api<InspectResult>('/setup/inspect-backup', {
        method: 'POST',
        body: form,
        timeoutMs: 60000,
      });
      setMetadata(result);
      try {
        const status = await api<CurrentStatus>('/setup/status');
        setCurrentStatus(status);
      } catch {
        setCurrentStatus(null);
      }
      setStep('R3');
    } catch (e) {
      setError((e as Error).message || 'Failed to inspect backup');
    } finally {
      setInspecting(false);
    }
  }

  async function handleRestore() {
    if (!file || !canConfirmRestore || restoring) return;
    setError(null);
    setRestoring(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('confirm_replace', 'true');
      form.append('emergency_key', emergencyKey || '');
      form.append('acknowledge_legacy', acknowledgedLegacy ? 'true' : 'false');
      const result = await api<RestoreResult>('/setup/restore-from-file', {
        method: 'POST',
        body: form,
        timeoutMs: 300000,
      });
      setSuccessData(result);
      setStep('R4');
      toast.success('Restore complete');
    } catch (e) {
      setError((e as Error).message || 'Restore failed');
    } finally {
      setRestoring(false);
    }
  }

  function handleCancelClick() {
    if (inspecting || restoring) return;
    if (file && step === 'R2') {
      if (!window.confirm('Discard selected file and go back?')) return;
    }
    onCancel();
  }

  function handleBackToR1() {
    if (inspecting || restoring) return;
    setFile(null);
    setError(null);
    setStep('R1');
  }

  function handleBackToR2() {
    if (restoring) return;
    setStep('R2');
    setConfirmed(false);
    setAcknowledgedLegacy(false);
    setError(null);
  }

  if (step === 'R1') {
    return (
      <div className="restore-flow">
        <div className="restore-step">
          <h2 style={{ fontSize: 'var(--text-xl)', margin: '0 0 0.5rem' }}>Restore from backup</h2>
          <p className="muted" style={{ fontSize: 'var(--text-sm)', margin: 0 }}>Choose where your backup file is stored.</p>
          <div className="restore-source-cards">
            <button type="button" className="restore-source-card" onClick={() => setStep('R2')}>
              <div className="restore-source-icon"><Icon name="folder" size={22} /></div>
              <div style={{ textAlign: 'left' }}>
                <b>Upload from file</b>
                <p className="muted" style={{ margin: '0.2rem 0 0', fontSize: 'var(--text-xs)' }}>Select a .ltbak file from USB or local disk</p>
              </div>
            </button>
            <button type="button" className="restore-source-card" disabled>
              <div className="restore-source-icon"><Icon name="cloud" size={22} /></div>
              <div style={{ textAlign: 'left' }}>
                <b>Google Drive</b>
                <p className="muted" style={{ margin: '0.2rem 0 0', fontSize: 'var(--text-xs)' }}>Available in Chunk 14c</p>
              </div>
            </button>
          </div>
        </div>
        <div className="setup-actions">
          <button type="button" className="btn-ghost btn-md" onClick={handleCancelClick}>Cancel</button>
        </div>
      </div>
    );
  }

  if (step === 'R2') {
    return (
      <div className="restore-flow">
        <div className="restore-step">
          <h2 style={{ fontSize: 'var(--text-xl)', margin: '0 0 0.5rem' }}>Select backup file</h2>
          <p className="muted" style={{ fontSize: 'var(--text-sm)', margin: 0 }}>Choose a .ltbak file. Max size: 500 MB.</p>

          <div
            className={`restore-file-drop ${file ? 'has-file' : ''}`}
            onClick={() => !inspecting && fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInputRef.current?.click(); } }}
            style={{ cursor: inspecting ? 'not-allowed' : 'pointer' }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".ltbak"
              style={{ display: 'none' }}
              disabled={inspecting}
              onChange={(e) => {
                const f = e.target.files?.[0] || null;
                setFile(f);
                setError(null);
              }}
            />
            {file ? (
              <div className="restore-file-info">
                <b>{file.name}</b>
                <span>{formatBytes(file.size)}</span>
              </div>
            ) : (
              <div>
                <div style={{ fontSize: 'var(--text-3xl)' }}><Icon name="folder" size={32} /></div>
                <b>Click to select file</b>
                <p className="muted" style={{ margin: 0 }}>or drag and drop</p>
              </div>
            )}
          </div>

          {fileError && file && <span className="setup-error">{fileError}</span>}

          <div className="setup-form-row">
            <label>Emergency key (optional)</label>
            <div className="pwd-wrapper">
              <input
                type={showEmergency ? 'text' : 'password'}
                value={emergencyKey}
                onChange={(e) => setEmergencyKey(e.target.value)}
                placeholder="Only needed if setup is already complete"
                maxLength={255}
                disabled={inspecting}
                autoComplete="off"
              />
              <button
                type="button"
                className="pwd-toggle-btn"
                onClick={() => setShowEmergency((v) => !v)}
                aria-label={showEmergency ? 'Hide' : 'Show'}
                tabIndex={-1}
              >
                {showEmergency ? <Icon name="eye-off" size={16} /> : <Icon name="eye" size={16} />}
              </button>
            </div>
            <small className="muted" style={{ fontSize: 'var(--text-xs)' }}>{emergencyKey.length}/255</small>
          </div>

          {error && <div className="modal-error-banner">{error}</div>}
        </div>
        <div className="setup-actions">
          <button type="button" className="btn-secondary" onClick={handleBackToR1} disabled={inspecting}><Icon name="arrow-left" size={16} /> Back</button>
          <button type="button" className="btn-primary" onClick={handleInspect} disabled={!canInspect}>
            {inspecting ? 'Inspecting…' : <>Continue <Icon name="arrow-right" size={16} /></>}
          </button>
        </div>
      </div>
    );
  }

  if (step === 'R3') {
    return (
      <div className="restore-flow">
        <div className="restore-step">
          <h2 style={{ fontSize: 'var(--text-xl)', margin: '0 0 0.5rem' }}>Confirm restore</h2>
          <p className="muted" style={{ fontSize: 'var(--text-sm)', margin: 0 }}>Review the backup details before restoring.</p>

          <div className="restore-metadata">
            <div><small>Backup date</small><b>{metadata?.backup_date ? new Date(metadata.backup_date).toLocaleString() : 'Not available'}</b></div>
            <div><small>File size</small><b>{metadata?.size_bytes ? formatBytes(metadata.size_bytes) : '—'}</b></div>
            <div><small>Shop name</small><b>{metadata?.shop_name || 'Not available'}</b></div>
            <div><small>Users in backup</small><b>{metadata?.user_count ?? 'Not available'}</b></div>
            <div><small>Branches in backup</small><b>{metadata?.branch_count ?? 'Not available'}</b></div>
            <div><small>Shop UUID</small><b title={metadata?.shop_uuid || ''}>{metadata?.shop_uuid ? metadata.shop_uuid.slice(0, 8) + '…' : 'Not available'}</b></div>
          </div>

          {isSameShop && (
            <div className="restore-info-ok">
              <b><Icon name="success-check" size={16} /> Same shop detected</b>
              <p style={{ margin: '0.3rem 0 0' }}>This backup is from the same shop{currentStatus?.shop_name ? ` (${currentStatus.shop_name})` : ''}. Safe to restore.</p>
            </div>
          )}

          {isDifferentShop && (
            <div className="restore-warning" style={{ borderWidth: 3 }}>
              <b><Icon name="warning-triangle" size={16} /> DIFFERENT SHOP DETECTED</b>
              <p style={{ margin: '0.3rem 0 0' }}>This backup is from a DIFFERENT shop{metadata?.shop_name ? ` (${metadata.shop_name})` : ''}. The current shop's data will be completely replaced with another shop's data. This is IRREVERSIBLE.</p>
            </div>
          )}

          {isUnknownShop && (
            <div className="restore-warning" style={{ background: 'rgba(234, 179, 8, 0.1)', borderColor: 'rgba(234, 179, 8, 0.5)', color: '#a16207' }}>
              <b><Icon name="warning-triangle" size={16} /> Cannot verify backup identity</b>
              <p style={{ margin: '0.3rem 0 0' }}>{!backupUuid ? 'This backup was created before Chunk 14b — no shop UUID in metadata.' : 'Current shop identity not available.'} Proceed with caution.</p>
            </div>
          )}

          {metadata?.legacy && (
            <div
              className="restore-warning"
              style={{
                background: 'rgba(234, 179, 8, 0.1)',
                borderColor: 'rgba(234, 179, 8, 0.5)',
                color: '#a16207',
              }}
            >
              <b><Icon name="warning-triangle" size={16} /> Legacy backup — integrity cannot be verified</b>
              <p style={{ margin: '0.3rem 0 0' }}>
                This backup was created before integrity checking (Chunk 15a). SHA-256 cannot be verified. Proceed only if you trust this file.
              </p>
            </div>
          )}

          <div className="restore-warning">
            <b><Icon name="warning-triangle" size={16} /> This will REPLACE the current database</b>
            <p style={{ margin: '0.3rem 0 0' }}>A safety backup is created automatically, but the current data on this machine will be replaced by the backup file.</p>
          </div>

          <label className="restore-confirm-check">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              disabled={restoring}
            />
            <span>I understand this will replace the current database</span>
          </label>

          {metadata?.legacy && (
            <label
              className="restore-confirm-check"
              style={{
                background: 'rgba(234, 179, 8, 0.05)',
                borderColor: 'rgba(234, 179, 8, 0.5)',
              }}
            >
              <input
                type="checkbox"
                checked={acknowledgedLegacy}
                onChange={(e) => setAcknowledgedLegacy(e.target.checked)}
                disabled={restoring}
              />
              <span>I acknowledge this legacy backup cannot be verified (SHA-256 missing)</span>
            </label>
          )}

          {requiresTypeReplace && (
            <div className="setup-form-row">
              <label>Type <b>REPLACE</b> to confirm (different shop)</label>
              <input
                type="text"
                value={replaceText}
                onChange={(e) => setReplaceText(e.target.value)}
                placeholder="Type REPLACE (all caps)"
                disabled={restoring}
                autoComplete="off"
              />
              <small className="muted" style={{ fontSize: 'var(--text-xs)' }}>{replaceText === 'REPLACE' ? <><Icon name="success-check" size={14} /> Matches — confirmation enabled</> : 'Must type exactly: REPLACE'}</small>
            </div>
          )}

          {error && <div className="modal-error-banner">{error}</div>}
        </div>
        <div className="setup-actions">
          <button type="button" className="btn-secondary" onClick={handleBackToR2} disabled={restoring}><Icon name="arrow-left" size={16} /> Back</button>
          <button type="button" className="btn-danger" onClick={handleRestore} disabled={!canConfirmRestore || restoring}>
            {restoring ? 'Restoring… do not close' : 'Restore Now'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="restore-flow">
      <div className="restore-step restore-success">
        <div style={{ width: 64, height: 64, borderRadius: '50%', background: 'rgba(22, 163, 74, 0.15)', color: '#16a34a', display: 'grid', placeItems: 'center', margin: '0 auto 1rem' }}><Icon name="success-check" size={36} /></div>
        <h2 style={{ fontSize: 'var(--text-2xl)', margin: '0 0 0.5rem' }}>Restore complete</h2>
        {successData?.shop_name ? <p className="muted" style={{ margin: '0 0 0.4rem' }}>Shop: <b style={{ color: 'var(--text)' }}>{successData.shop_name}</b></p> : null}
        <p className="muted" style={{ margin: '0 0 0.4rem' }}>Log in with your previous admin credentials.</p>
        {successData?.safety_backup ? <p className="muted" style={{ fontSize: 'var(--text-xs)', margin: '0.4rem 0 0', wordBreak: 'break-all' }}>Safety backup: {successData.safety_backup}</p> : null}
        <p className="muted" style={{ fontSize: 'var(--text-xs)', margin: '0.4rem 0 0' }}>Restore event logged in audit trail.</p>
      </div>
      <div className="setup-actions" style={{ justifyContent: 'center' }}>
        <button type="button" className="btn-primary" onClick={onComplete}>Go to Login <Icon name="arrow-right" size={16} /></button>
      </div>
    </div>
  );
}

export default RestoreFlow;
