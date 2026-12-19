import { useEffect, useState } from 'react';
import { BrandsPanel } from './BrandsPanel';
import { DashboardPanel } from './DashboardPanel';
import { ReloadHistoryPanel } from './ReloadHistoryPanel';
import { SimHistoryPanel } from './SimHistoryPanel';

type SectionKey = 'Dashboard' | 'Reload History' | 'SIM History' | 'Brands';

type Props = {
  isAdmin: boolean;
  canAdd?: boolean;
  canEdit: boolean;
  canManageBrands: boolean;
  onError: (message: string) => void;
};

export function ReloadSimWorkspace({
  isAdmin,
  canAdd = true,
  canEdit,
  canManageBrands,
  onError,
}: Props) {
  const [section, setSection] = useState<SectionKey>('Dashboard');

  useEffect(() => {
    if (!canManageBrands && section === 'Brands') setSection('Dashboard');
  }, [canManageBrands, section]);

  const sections: Array<{ key: SectionKey; label: string }> = [
    { key: 'Dashboard', label: 'Dashboard' },
    { key: 'Reload History', label: 'Reload History' },
    { key: 'SIM History', label: 'SIM History' },
    ...(canManageBrands ? [{ key: 'Brands' as const, label: 'Brands' }] : []),
  ];

  const canViewProfit = isAdmin || canEdit;

  return (
    <section className="reload-sim-workspace" style={{ display: 'grid', gap: 'var(--space-4)' }}>
      <div className="glass panel">
        <div className="section-head">
          <div>
            <span className="eyebrow">RELOAD &amp; SIM</span>
            <h2>Reload &amp; SIM</h2>
            <p className="muted">
              Quick-add entries from the Dashboard, browse Reload &amp; SIM history, and manage brands.
            </p>
          </div>
        </div>
        <div className="segmented-control" role="tablist" aria-label="Reload & SIM sections">
          {sections.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={section === item.key}
              className={section === item.key ? 'selected' : ''}
              onClick={() => setSection(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {section === 'Dashboard' && (
        <DashboardPanel canViewProfit={canViewProfit} canAdd={canAdd} onError={onError} />
      )}
      {section === 'Reload History' && (
        <ReloadHistoryPanel canEdit={canEdit} onError={onError} />
      )}
      {section === 'SIM History' && (
        <SimHistoryPanel canEdit={canEdit} onError={onError} />
      )}
      {section === 'Brands' && canManageBrands && (
        <BrandsPanel canManage={canManageBrands} onError={onError} />
      )}
    </section>
  );
}

export default ReloadSimWorkspace;
