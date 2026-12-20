import { ReactNode, useState } from 'react';
import { AdminManualServerPanel } from '../../components/AdminManualServerPanel';
import { StartupSettings } from './StartupSettings';
import { ShopProfile } from './ShopProfile';
import { InvoiceTemplatesCard } from './InvoiceTemplatesCard';
import { MachineSettings } from './MachineSettings';
import { ServerControlsCard } from './ServerControlsCard';
import { AccentPicker } from './AccentPicker';
import { SessionTimeoutSettings } from './SessionTimeoutSettings';
import { RecoveryCodesPanel } from '../users/RecoveryCodesPanel';
import { AboutCard } from './AboutCard';
import { PreferencesCard } from './PreferencesCard';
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

export function SettingsPanel({
  isAdmin,
  permissions,
}: {
  isAdmin: boolean;
  permissions?: readonly string[];
}) {
  const canManageShop = isAdmin || (permissions ?? []).includes('ADMIN_PANEL');
  const { theme, density, setTheme, setDensity } = useTheme();
  const compact = density === 'compact';
  const [showManualConfig, setShowManualConfig] = useState(false);
  const [defaultDoc, setDefaultDoc] = useState<DocType>(() => getDefaultDocType());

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
        <p className="muted">
          {canManageShop
            ? 'Manage shop, device, security and personal workspace preferences.'
            : 'Customize your personal POS preferences and appearance.'}
        </p>
      </div>
      <span className="feature-badge">{canManageShop ? 'ADMIN + DEVICE' : 'USER'}</span>
    </div>

    <div className="settings-sections">
      {canManageShop && (
        <SettingsSection
          title="Shop Profile"
          description="Shop name, address, logos and contact details."
          icon="store"
          defaultOpen
        >
          <div className="settings-embedded-profile">
            <ShopProfile isAdmin={canManageShop} />
          </div>
        </SettingsSection>
      )}

      {canManageShop && (
        <SettingsSection
          title="Invoice Templates"
          description="Thermal receipt templates and default invoice type."
          icon="print"
        >
          <InvoiceTemplatesCard isAdmin={canManageShop} />
          <div className="settings-card">
            <div className="settings-card-title">
              <div>
                <h3>Default invoice type</h3>
                <p className="muted">Applied to every new sale. You can still change it per sale.</p>
              </div>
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
                ? 'Receipt dialog will open automatically after every sale (when auto-print is enabled).'
                : defaultDoc === 'MANUAL'
                ? 'You must enter a handwritten invoice number for every sale.'
                : 'No receipt will be printed.'}
            </p>
          </div>
        </SettingsSection>
      )}

      {canManageShop && (
        <SettingsSection
          title="Machine & Server"
          description="This machine's role, server discovery and Windows autostart."
          icon="monitor"
          defaultOpen
        >
          <MachineSettings isAdmin={canManageShop} onConfigureServer={() => setShowManualConfig(true)} />
          <StartupSettings isAdmin={canManageShop} />
          {isAdmin && <ServerControlsCard isAdmin={isAdmin} />}
        </SettingsSection>
      )}

      {canManageShop && (
        <SettingsSection
          title="Security"
          description="Session timeouts, recovery codes and account access."
          icon="shield-check"
        >
          <SessionTimeoutSettings isAdmin={canManageShop} />
          <RecoveryCodesPanel isAdmin={canManageShop} />
          <p className="muted" style={{ margin: 0, fontSize: 'var(--text-xs)' }}>
            Create users and manage role permissions from the <b>Users</b> page in the sidebar.
          </p>
        </SettingsSection>
      )}

      <SettingsSection
        title="Preferences"
        description="Your personal POS defaults for discount, auto-print and payment method."
        icon="sliders"
        defaultOpen={!canManageShop}
      >
        <PreferencesCard />
      </SettingsSection>

      <SettingsSection
        title="Appearance"
        description="Theme, accent color and workspace density."
        icon="sun-moon"
        defaultOpen={!canManageShop}
      >
        <div className="settings-card">
          <div className="settings-card-title">
            <div>
              <h3>Theme</h3>
              <p className="muted">Switch the workspace between light, dark, or system mode.</p>
            </div>
          </div>
          <div className="segmented-control" role="group" aria-label="Theme">
            {(['light', 'dark', 'system'] as Theme[]).map((x) => (
              <button
                key={x}
                type="button"
                className={theme === x ? 'selected' : ''}
                aria-pressed={theme === x}
                onClick={() => setTheme(x)}
              >
                {x === 'light' ? <><Icon name="sun" size={14} /> Light</> : x === 'dark' ? <><Icon name="moon" size={14} /> Dark</> : <><Icon name="sun-moon" size={14} /> System</>}
              </button>
            ))}
          </div>
        </div>
        <AccentPicker />
        <div className="settings-card">
          <div className="settings-card-title">
            <div>
              <h3>Workspace density</h3>
              <p className="muted">Use compact spacing when the POS screen needs more information.</p>
            </div>
          </div>
          <label className="toggle-row">
            <span>
              <b>Compact mode</b>
              <small>
                {compact
                  ? 'Compact mode is ON — denser spacing across cards, tables, forms and controls'
                  : 'Turn on for denser spacing across cards, tables, forms and controls'}
              </small>
            </span>
            <input
              type="checkbox"
              checked={compact}
              onChange={(e) => setDensity(e.target.checked ? 'compact' : 'comfortable')}
            />
            <i />
          </label>
        </div>
      </SettingsSection>

      <SettingsSection
        title="About"
        description="Software version, installation ID and update status."
        icon="info-circle"
      >
        <AboutCard isAdmin={canManageShop} />
      </SettingsSection>
    </div>
  </section>;
}
