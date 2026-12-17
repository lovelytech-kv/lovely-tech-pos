import { ReactNode, useState } from 'react';
import { AdminManualServerPanel } from '../../components/AdminManualServerPanel';
import { StartupSettings } from './StartupSettings';
import { ShopProfile } from './ShopProfile';
import { InvoiceTemplatesCard } from './InvoiceTemplatesCard';
import { MachineSettings } from './MachineSettings';
import { AccentPicker } from './AccentPicker';
import { SessionTimeoutSettings } from './SessionTimeoutSettings';
import { RecoveryCodesPanel } from '../users/RecoveryCodesPanel';
import { BackupSettings } from '../backup/BackupSettings';
import { AboutCard } from './AboutCard';
import { CategoryTypeManager } from '../items/CategoryTypeManager';
import { BrandManager, PhoneModelManager } from '../items/BrandModelManager';
import { toast } from '../../ui/toast';
import { useTheme, type Theme } from '../../theme/ThemeProvider';
import { Icon, type IconName } from '../../components/Icon';

const DEFAULT_DOC_KEY = 'ltpos_default_doc_type';
type DocType = 'SYSTEM_PRINTED' | 'MANUAL' | 'NO_PRINT';

function getDefaultDocType(): DocType {
  try {
    const v = localStorage.getItem(DEFAULT_DOC_KEY);
    if (v === 'SYSTEM_PRINTED' || v === 'MANUAL' || v === 'NO_PRINT') return v;
  } catch { /* ignore */ }
  return 'SYSTEM_PRINTED';
}

/** Chunk 41 — one clean, collapsible container per settings group. */
function SettingsSection({
  title,
  description,
  icon,
  defaultOpen = false,
  children,
}: {
  title: string;
  description: string;
  icon: IconName;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="glass-panel settings-section">
      <button
        type="button"
        className="settings-section-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="settings-symbol"><Icon name={icon} size={20} /></span>
        <span className="settings-section-text">
          <h3>{title}</h3>
          <p className="muted">{description}</p>
        </span>
        <span className="settings-section-chevron">
          <Icon name={open ? 'chevron-up' : 'chevron-down'} size={18} />
        </span>
      </button>
      <div className="settings-section-body" hidden={!open}>
        {children}
      </div>
    </section>
  );
}

export function SettingsPanel({ isAdmin, adminTools }: { isAdmin: boolean; adminTools?: ReactNode }) {
  const { theme, density, setTheme, setDensity } = useTheme();
  const compact = density === 'compact';
  const [showManualConfig, setShowManualConfig] = useState(false);
  const [defaultDoc, setDefaultDoc] = useState<DocType>(() => getDefaultDocType());
  const [masterManagerOpen, setMasterManagerOpen] = useState(false);

  if (showManualConfig) {
    return <AdminManualServerPanel
      onConfigured={() => setShowManualConfig(false)}
      onBack={() => setShowManualConfig(false)}
      onRetry={async () => {}}
    />;
  }

  return <section className="settings-page">
    <div className="glass-panel settings-hero">
      <div>
        <span className="eyebrow">PREFERENCES</span>
        <h2>Settings &amp; appearance</h2>
        <p className="muted">Customize the POS workspace on this computer. These preferences stay local to this device.</p>
      </div>
      <span className="feature-badge">{isAdmin ? 'ADMIN + DEVICE' : 'DEVICE'}</span>
    </div>

    <div className="settings-sections">
      <SettingsSection
        title="Shop Profile"
        description="Shop name, address, logos and receipt appearance."
        icon="store"
        defaultOpen
      >
        <div className="settings-embedded-profile">
          <ShopProfile isAdmin={isAdmin} />
        </div>
        {isAdmin && <InvoiceTemplatesCard isAdmin={isAdmin} />}
        <div className="settings-card">
          <div className="settings-card-title">
            <div>
              <h3>Default invoice type</h3>
              <p className="muted">Applied to every new sale. You can still change it per sale.</p>
            </div>
            <span className="settings-symbol"><Icon name="print" size={20} /></span>
          </div>
          <div className="segmented-control" role="group" aria-label="Default invoice type">
            {(['SYSTEM_PRINTED', 'MANUAL', 'NO_PRINT'] as DocType[]).map((x) => (
              <button
                key={x}
                type="button"
                className={defaultDoc === x ? 'selected' : ''}
                onClick={() => {
                  setDefaultDoc(x);
                  try { localStorage.setItem(DEFAULT_DOC_KEY, x); } catch { /* ignore */ }
                }}
              >
                {x === 'SYSTEM_PRINTED' ? <><Icon name="print" size={14} /> Thermal</> : x === 'MANUAL' ? <><Icon name="edit-pencil" size={14} /> Manual</> : <><Icon name="close-x" size={14} /> None</>}
              </button>
            ))}
          </div>
          <p className="muted" style={{ marginTop: '0.5rem', fontSize: 'var(--text-xs)' }}>
            {defaultDoc === 'SYSTEM_PRINTED'
              ? 'Receipt dialog will open automatically after every sale.'
              : defaultDoc === 'MANUAL'
              ? 'You must enter a handwritten invoice number for every sale.'
              : 'No receipt will be printed.'}
          </p>
        </div>
      </SettingsSection>

      <SettingsSection
        title="Machine & Server"
        description="This machine's role, server discovery and Windows autostart."
        icon="monitor"
        defaultOpen
      >
        <MachineSettings isAdmin={isAdmin} onConfigureServer={() => setShowManualConfig(true)} />
        <StartupSettings isAdmin={isAdmin} />
      </SettingsSection>

      <SettingsSection
        title="Security & Users"
        description="Session timeouts, recovery codes and account access."
        icon="shield-check"
      >
        <SessionTimeoutSettings isAdmin={isAdmin} />
        {isAdmin && <RecoveryCodesPanel isAdmin={isAdmin} />}
        <p className="muted" style={{ margin: 0, fontSize: 'var(--text-xs)' }}>
          Create users and manage role permissions from the <b>Users</b> page in the sidebar.
        </p>
      </SettingsSection>

      {isAdmin && (
        <SettingsSection
          title="Categories & Item Types"
          description="Item categories, item types, dynamic brands and phone models used by the item master."
          icon="boxes"
          defaultOpen
        >
          <div className="button-row" style={{ marginBottom: 'var(--space-3)' }}>
            <button type="button" className="ghost btn-sm" onClick={() => setMasterManagerOpen(true)}>
              Manage Categories &amp; Item Types
            </button>
          </div>
          <div className="category-manager-grid">
            <BrandManager />
            <PhoneModelManager />
          </div>
          {masterManagerOpen && (
            <CategoryTypeManager
              onClose={() => setMasterManagerOpen(false)}
              onError={(message) => toast.error(message)}
            />
          )}
        </SettingsSection>
      )}

      {isAdmin && adminTools && (
        <SettingsSection
          title="Administration & Controls"
          description="Suppliers, approvals, stock corrections, void sales and audit history."
          icon="shield-check"
        >
          <div className="settings-admin-tools">{adminTools}</div>
        </SettingsSection>
      )}

      <SettingsSection
        title="Backup & Integrations"
        description="Google Drive, backup schedule, update checker and software information."
        icon="database-upload"
      >
        {isAdmin && <BackupSettings />}
        <AboutCard isAdmin={isAdmin} />
      </SettingsSection>

      <SettingsSection
        title="Appearance"
        description="Theme, accent color and workspace density."
        icon="sliders"
      >
        <AccentPicker />
        <div className="settings-card">
          <div className="settings-card-title">
            <div><h3>Theme</h3><p className="muted">Switch the workspace between light and dark.</p></div>
            <span className="settings-symbol"><Icon name="sun-moon" size={20} /></span>
          </div>
          <div className="segmented-control" role="group" aria-label="Theme">
            {(['light', 'dark', 'system'] as Theme[]).map((x) => (
              <button key={x} className={theme === x ? 'selected' : ''} onClick={() => setTheme(x)}>
                {x === 'light' ? <><Icon name="sun" size={14} /> Light</> : x === 'dark' ? <><Icon name="moon" size={14} /> Dark</> : <><Icon name="sun-moon" size={14} /> System</>}
              </button>
            ))}
          </div>
        </div>
        <div className="settings-card">
          <div className="settings-card-title">
            <div><h3>Workspace density</h3><p className="muted">Use compact spacing when the POS screen needs more information.</p></div>
            <span className="settings-symbol"><Icon name="dashboard" size={20} /></span>
          </div>
          <label className="toggle-row">
            <span><b>{compact ? 'Compact' : 'Comfortable'}</b><small>Card and control spacing</small></span>
            <input type="checkbox" checked={compact} onChange={(e) => setDensity(e.target.checked ? 'compact' : 'comfortable')} />
            <i />
          </label>
        </div>
      </SettingsSection>
    </div>
  </section>;
}
