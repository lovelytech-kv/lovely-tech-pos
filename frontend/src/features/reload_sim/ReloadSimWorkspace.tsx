import { useEffect, useState } from 'react';
import { BrandsPanel } from './BrandsPanel';
import { DashboardPanel } from './DashboardPanel';
import { ReloadCustomerSalesPanel } from './ReloadCustomerSalesPanel';
import { ReloadTopupsPanel } from './ReloadTopupsPanel';
import { SimBuysPanel } from './SimBuysPanel';
import { SimSalesPanel } from './SimSalesPanel';

type SectionKey = 'Dashboard' | 'Reload' | 'SIM' | 'Brands';

type Props = {
  isAdmin: boolean;
  canEdit: boolean;
  canManageBrands: boolean;
  onError: (message: string) => void;
};

export function ReloadSimWorkspace({ isAdmin, canEdit, canManageBrands, onError }: Props) {
  const [section, setSection] = useState<SectionKey>('Dashboard');

  useEffect(() => {
    if (!canManageBrands && section === 'Brands') setSection('Dashboard');
  }, [canManageBrands, section]);

  const sections: Array<{ key: SectionKey; label: string }> = [
    { key: 'Dashboard', label: 'Dashboard' },
    { key: 'Reload', label: 'Reload' },
    { key: 'SIM', label: 'SIM' },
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
              Reload wallet top-ups, reload customer sales, SIM stock buys/sales and separate Reload &amp; SIM dashboards.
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
        <DashboardPanel canViewProfit={canViewProfit} onError={onError} />
      )}
      {section === 'Reload' && (
        <>
          <ReloadTopupsPanel canEdit={canEdit} onError={onError} />
          <ReloadCustomerSalesPanel canEdit={canEdit} onError={onError} />
        </>
      )}
      {section === 'SIM' && (
        <>
          <SimBuysPanel canEdit={canEdit} onError={onError} />
          <SimSalesPanel canEdit={canEdit} onError={onError} />
        </>
      )}
      {section === 'Brands' && canManageBrands && (
        <BrandsPanel canManage={canManageBrands} onError={onError} />
      )}
    </section>
  );
}

export default ReloadSimWorkspace;
