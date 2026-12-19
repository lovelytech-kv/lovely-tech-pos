import { useEffect, useMemo, useState } from 'react';
import { api, apiBlob } from '../../api/client';
import { formatCurrency, formatQty } from '../../services/money';
import { formatDateLocal, formatDateTimeLocal, todayLocal } from '../../utils/date';
import { useModal } from '../../ui/modals';
import { filterForExtension, saveBlob } from '../../lib/saveFile';

type Props = { isAdmin: boolean; onError: (message: string) => void };

type ColumnDef = { key: string; label: string };

type SavedReport = {
  report_id: string;
  name: string;
  description?: string | null;
  report_type: string;
  columns: string[];
  filters: Record<string, any>;
  created_by?: string | null;
  created_by_name?: string | null;
  created_at: string;
};

type RunResult = {
  report_id: string;
  name: string;
  report_type: string;
  columns: ColumnDef[];
  filters: Record<string, any>;
  rows: Record<string, any>[];
  row_count: number;
  truncated: boolean;
  from: string;
  to: string;
};

type FilterDef = { key: string; label: string; options: { value: string; label: string }[] };

const REPORT_TYPES = [
  { value: 'SALES', label: 'Sales' },
  { value: 'PURCHASES', label: 'Purchases' },
  { value: 'REPAIRS', label: 'Repairs' },
  { value: 'ITEMS', label: 'Items' },
];

const COLUMNS: Record<string, ColumnDef[]> = {
  SALES: [
    { key: 'invoice_no', label: 'Invoice No' },
    { key: 'date', label: 'Date' },
    { key: 'customer_name', label: 'Customer' },
    { key: 'total_amount', label: 'Total Amount' },
    { key: 'payment_method', label: 'Payment Method' },
    { key: 'status', label: 'Status' },
    { key: 'cashier_name', label: 'Cashier' },
    { key: 'subtotal', label: 'Subtotal' },
    { key: 'discount_total', label: 'Discount' },
    { key: 'total_cost', label: 'Cost' },
    { key: 'document_type', label: 'Document Type' },
  ],
  PURCHASES: [
    { key: 'purchase_date', label: 'Purchase Date' },
    { key: 'reference_no', label: 'Reference' },
    { key: 'supplier_name', label: 'Supplier' },
    { key: 'item_code', label: 'Item Code' },
    { key: 'description', label: 'Description' },
    { key: 'quantity', label: 'Quantity' },
    { key: 'unit_cost', label: 'Unit Cost' },
    { key: 'line_total', label: 'Line Total' },
    { key: 'status', label: 'Status' },
    { key: 'notes', label: 'Notes' },
  ],
  REPAIRS: [
    { key: 'repair_no', label: 'Repair No' },
    { key: 'date_in', label: 'Date In' },
    { key: 'status', label: 'Status' },
    { key: 'customer_name', label: 'Customer' },
    { key: 'contact_no', label: 'Contact' },
    { key: 'device_brand', label: 'Device Brand' },
    { key: 'model', label: 'Model' },
    { key: 'reported_fault', label: 'Reported Fault' },
    { key: 'total_amount', label: 'Total Amount' },
    { key: 'labour_amount', label: 'Labour' },
    { key: 'final_amount', label: 'Final Amount' },
    { key: 'advance_payment', label: 'Advance' },
    { key: 'warranty_period', label: 'Warranty Period' },
    { key: 'authorized_by', label: 'Authorized By' },
  ],
  ITEMS: [
    { key: 'item_code', label: 'Item Code' },
    { key: 'description', label: 'Description' },
    { key: 'brand', label: 'Brand' },
    { key: 'model', label: 'Model' },
    { key: 'category_name', label: 'Category' },
    { key: 'sale_price', label: 'Sale Price' },
    { key: 'stock', label: 'Stock' },
    { key: 'low_stock_threshold', label: 'Low Stock Alert' },
    { key: 'is_active', label: 'Active' },
    { key: 'buy_cost', label: 'Buy Cost' },
  ],
};

const FILTERS: Record<string, FilterDef[]> = {
  SALES: [
    { key: 'status', label: 'Status', options: [{ value: 'COMPLETED', label: 'Completed' }, { value: 'VOID', label: 'Void' }] },
    { key: 'payment_method', label: 'Payment Method', options: [{ value: 'CASH', label: 'Cash' }, { value: 'CARD', label: 'Card' }, { value: 'ONLINE', label: 'Online' }] },
  ],
  PURCHASES: [
    { key: 'status', label: 'Status', options: [{ value: 'PENDING_COST', label: 'Pending Cost' }, { value: 'COMPLETED', label: 'Completed' }] },
  ],
  REPAIRS: [
    {
      key: 'status',
      label: 'Status',
      options: [
        { value: 'RECEIVED', label: 'Received' },
        { value: 'CHECKING', label: 'Checking' },
        { value: 'REPAIRING', label: 'Repairing' },
        { value: 'WAITING FOR PART', label: 'Waiting for Part' },
        { value: 'READY', label: 'Ready' },
        { value: 'DELIVERED', label: 'Delivered' },
        { value: 'CANCELLED', label: 'Cancelled' },
      ],
    },
  ],
  ITEMS: [
    { key: 'active', label: 'Active', options: [{ value: 'true', label: 'Active only' }, { value: 'false', label: 'Inactive only' }] },
  ],
};

const DEFAULT_COLUMNS: Record<string, string[]> = {
  SALES: ['invoice_no', 'date', 'customer_name', 'total_amount', 'payment_method'],
  PURCHASES: ['purchase_date', 'reference_no', 'supplier_name', 'item_code', 'quantity', 'unit_cost'],
  REPAIRS: ['repair_no', 'date_in', 'status', 'customer_name', 'device_brand', 'total_amount'],
  ITEMS: ['item_code', 'description', 'brand', 'model', 'stock', 'sale_price'],
};

function monthStart() {
  return todayLocal().slice(0, 7) + '-01';
}

function typeLabel(value: string) {
  return REPORT_TYPES.find((item) => item.value === value)?.label ?? value;
}

function formatCell(key: string, value: unknown) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (/amount|total|price|cost|subtotal|discount/i.test(key) && !Number.isNaN(Number(value))) {
    return formatCurrency(value as string | number);
  }
  if (/^(quantity|stock|low_stock_threshold)$/i.test(key) && !Number.isNaN(Number(value))) {
    return formatQty(value as string | number);
  }
  if (/date|_at/i.test(key) && typeof value === 'string') {
    return /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? formatDateLocal(value) : formatDateTimeLocal(value);
  }
  return String(value);
}

function formatDate(value?: string | null) {
  return formatDateLocal(value);
}

export function CustomReports({ isAdmin, onError }: Props) {
  const [templates, setTemplates] = useState<SavedReport[]>([]);
  const [loading, setLoading] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [reportType, setReportType] = useState('SALES');
  const [selectedColumns, setSelectedColumns] = useState<string[]>(DEFAULT_COLUMNS.SALES);
  const [filterValues, setFilterValues] = useState<Record<string, string>>({});
  const [searchFilter, setSearchFilter] = useState('');
  const [saving, setSaving] = useState(false);
  const [runTarget, setRunTarget] = useState<SavedReport | null>(null);
  const [runFrom, setRunFrom] = useState(monthStart);
  const [runTo, setRunTo] = useState(todayLocal);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<RunResult | null>(null);
  const [exporting, setExporting] = useState('');
  const modal = useModal();

  async function loadTemplates() {
    try {
      setLoading(true);
      setTemplates(await api<SavedReport[]>('/reports/custom'));
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!isAdmin) return;
    void loadTemplates();
  }, [isAdmin]);

  const columns = COLUMNS[reportType] ?? [];
  const filters = FILTERS[reportType] ?? [];

  const filterPreview = useMemo(() => {
    const preview = { ...filterValues };
    if (searchFilter.trim()) preview.search = searchFilter.trim();
    return Object.fromEntries(Object.entries(preview).filter(([, value]) => value !== '' && value !== undefined));
  }, [filterValues, searchFilter]);

  function openBuilder() {
    setName('');
    setDescription('');
    setReportType('SALES');
    setSelectedColumns(DEFAULT_COLUMNS.SALES);
    setFilterValues({});
    setSearchFilter('');
    setBuilderOpen(true);
  }

  function changeReportType(value: string) {
    setReportType(value);
    setSelectedColumns(DEFAULT_COLUMNS[value] ?? []);
    setFilterValues({});
  }

  function toggleColumn(key: string) {
    setSelectedColumns((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
  }

  async function saveTemplate() {
    if (!name.trim()) {
      onError('Give the report a name.');
      return;
    }
    if (selectedColumns.length === 0) {
      onError('Choose at least one column.');
      return;
    }
    try {
      setSaving(true);
      await api('/reports/custom', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
          report_type: reportType,
          columns: selectedColumns,
          filters: filterPreview,
        }),
      });
      setBuilderOpen(false);
      await loadTemplates();
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function deleteTemplate(template: SavedReport) {
    const confirmed = await modal.confirm({
      title: 'Delete saved report',
      message: `Delete "${template.name}"? This cannot be undone.`,
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    try {
      await api(`/reports/custom/${encodeURIComponent(template.report_id)}`, { method: 'DELETE' });
      if (result?.report_id === template.report_id) setResult(null);
      await loadTemplates();
    } catch (error) {
      onError((error as Error).message);
    }
  }

  function openRun(template: SavedReport) {
    setRunTarget(template);
    setRunFrom(monthStart());
    setRunTo(todayLocal());
  }

  async function runReport() {
    if (!runTarget) return;
    if (!runFrom || !runTo) {
      onError('Choose both dates.');
      return;
    }
    if (runTo < runFrom) {
      onError('End date cannot be before the start date.');
      return;
    }
    try {
      setRunning(true);
      const params = new URLSearchParams({ report_id: runTarget.report_id, from: runFrom, to: runTo });
      const response = await api<RunResult>(`/reports/custom/run?${params.toString()}`);
      setResult(response);
      setRunTarget(null);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setRunning(false);
    }
  }

  async function exportResult(format: 'xlsx' | 'pdf') {
    if (!result) return;
    try {
      setExporting(format);
      const params = new URLSearchParams({ from: result.from, to: result.to });
      const blob = await apiBlob(`/reports/custom/${encodeURIComponent(result.report_id)}/export/${format}?${params.toString()}`);
      await saveBlob(
        `lovely-tech-custom-${result.name.replace(/[^a-z0-9_-]+/gi, '-')}-${result.from}-to-${result.to}.${format}`,
        blob,
        filterForExtension(format),
      );
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setExporting('');
    }
  }

  if (!isAdmin) {
    return (
      <div className="glass panel">
        <div className="empty-state">
          <b>Admin only</b>
          <span>Custom report templates are available to the shop owner / Admin account.</span>
        </div>
      </div>
    );
  }

  return (
    <section className="custom-reports">
      <div className="glass panel">
        <div className="section-head">
          <div>
            <span className="eyebrow">CUSTOM REPORTS</span>
            <h2>Saved report templates</h2>
            <p className="muted">
              Build a report from a fixed, safe column list, save it by name, then run it against live data at any time.
            </p>
          </div>
          <div className="button-row">
            <button type="button" className="btn-secondary btn-sm" disabled={loading} onClick={() => void loadTemplates()}>{loading ? 'Refreshing…' : 'Refresh'}</button>
            <button className="btn-primary btn-md" onClick={openBuilder}>New Report</button>
          </div>
        </div>

        {loading && templates.length === 0 && (
          <div className="empty-state"><b>Loading saved reports…</b><span>Reading report templates.</span></div>
        )}

        {!loading && templates.length === 0 && (
          <div className="empty-state">
            <b>No saved reports yet</b>
            <span>Choose “New Report”, pick a type and columns, then save it for one-click reuse.</span>
          </div>
        )}

        <div className="saved-report-list">
          {templates.map((template) => (
            <article className="saved-report-row" key={template.report_id}>
              <div className="saved-report-main">
                <span className="saved-report-top">
                  <b>{template.name}</b>
                  <span className={`report-type-badge report-type-${template.report_type.toLowerCase()}`}>{typeLabel(template.report_type)}</span>
                </span>
                {template.description && <small>{template.description}</small>}
                <span className="saved-report-meta">
                  <span>{template.columns.length} columns</span>
                  <span>Saved by {template.created_by_name || 'Admin'}</span>
                  <span>{formatDate(template.created_at)}</span>
                </span>
              </div>
              <div className="saved-report-actions">
                <button className="btn-ghost btn-sm" onClick={() => openRun(template)}>Run</button>
                <button className="btn-danger btn-md" onClick={() => void deleteTemplate(template)}>Delete</button>
              </div>
            </article>
          ))}
        </div>
      </div>

      {result && (
        <div className="glass panel">
          <div className="section-head">
            <div>
              <span className="eyebrow">{typeLabel(result.report_type)} REPORT</span>
              <h3>{result.name}</h3>
              <p className="muted">
                {result.from} → {result.to} · {result.row_count} rows
                {result.truncated ? ' · showing the first 5,000 rows' : ''}
              </p>
            </div>
            <div className="button-row">
              <button className="btn-ghost" disabled={!!exporting} onClick={() => void exportResult('xlsx')}>{exporting === 'xlsx' ? 'Exporting…' : 'Excel'}</button>
              <button className="btn-ghost" disabled={!!exporting} onClick={() => void exportResult('pdf')}>{exporting === 'pdf' ? 'Exporting…' : 'PDF'}</button>
              <button className="btn-ghost" onClick={() => setResult(null)}>Close</button>
            </div>
          </div>
          {result.rows.length === 0 ? (
            <div className="empty-state"><b>No rows for this range</b><span>Change the date range and run the report again.</span></div>
          ) : (
            <div className="report-table-wrap">
              <table className="report-table custom-report-table">
                <thead>
                  <tr>{result.columns.map((column) => <th key={column.key}>{column.label}</th>)}</tr>
                </thead>
                <tbody>
                  {result.rows.map((row, index) => (
                    <tr key={index}>
                      {result.columns.map((column) => <td key={column.key}>{formatCell(column.key, row[column.key])}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {builderOpen && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="New custom report" onClick={() => !saving && setBuilderOpen(false)}>
          <div className="modal-card custom-report-builder" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <span className="eyebrow">NEW REPORT</span>
                <h3>Build a custom report</h3>
              </div>
              <button type="button" className="modal-close" aria-label="Close report builder" onClick={() => !saving && setBuilderOpen(false)}>×</button>
            </div>
            <div className="modal-body">
              <div className="form-grid compact">
                <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Report name" aria-label="Report name" />
                <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Description (optional)" aria-label="Report description" />
                <select value={reportType} onChange={(event) => changeReportType(event.target.value)} aria-label="Report type">
                  {REPORT_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
                </select>
              </div>

              <div className="builder-section">
                <div className="builder-section-head">
                  <b>Columns</b>
                  <span className="muted">{selectedColumns.length} of {columns.length} selected</span>
                </div>
                <div className="builder-columns">
                  {columns.map((column) => (
                    <label className="builder-checkbox" key={column.key}>
                      <input
                        type="checkbox"
                        checked={selectedColumns.includes(column.key)}
                        onChange={() => toggleColumn(column.key)}
                      />
                      <span>{column.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="builder-section">
                <div className="builder-section-head">
                  <b>Filters</b>
                  <span className="muted">Optional — fixed values are saved with the report</span>
                </div>
                <div className="form-grid compact">
                  {filters.map((filter) => (
                    <label className="builder-filter" key={filter.key}>
                      <span>{filter.label}</span>
                      <select
                        value={filterValues[filter.key] ?? ''}
                        onChange={(event) => setFilterValues((current) => ({ ...current, [filter.key]: event.target.value }))}
                      >
                        <option value="">Any</option>
                        {filter.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      </select>
                    </label>
                  ))}
                  <label className="builder-filter builder-search-filter">
                    <span>Text search</span>
                    <input value={searchFilter} onChange={(event) => setSearchFilter(event.target.value)} placeholder="Invoice, customer, item…" />
                  </label>
                </div>
              </div>

              <div className="modal-actions">
                <button className="btn-ghost btn-md" disabled={saving} onClick={() => setBuilderOpen(false)}>Cancel</button>
                <button className="btn-primary btn-lg" disabled={saving || selectedColumns.length === 0} onClick={() => void saveTemplate()}>{saving ? 'Saving…' : 'Save Report'}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {runTarget && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={`Run ${runTarget.name}`} onClick={() => !running && setRunTarget(null)}>
          <div className="modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <span className="eyebrow">RUN REPORT</span>
                <h3>{runTarget.name}</h3>
              </div>
              <button type="button" className="modal-close" aria-label="Close run report" onClick={() => !running && setRunTarget(null)}>×</button>
            </div>
            <div className="modal-body">
              <p className="muted">{typeLabel(runTarget.report_type)} · {runTarget.columns.length} columns{runTarget.report_type === 'ITEMS' ? ' · current stock snapshot' : ''}</p>
              <div className="date-row">
                <input type="date" value={runFrom} max={runTo || undefined} onChange={(event) => setRunFrom(event.target.value)} aria-label="Report start date" />
                <span className="date-sep">to</span>
                <input type="date" value={runTo} min={runFrom || undefined} onChange={(event) => setRunTo(event.target.value)} aria-label="Report end date" />
              </div>
              <div className="modal-actions">
                <button className="btn-ghost btn-md" disabled={running} onClick={() => setRunTarget(null)}>Cancel</button>
                <button className="btn-primary" disabled={running} onClick={() => void runReport()}>{running ? 'Running…' : 'Run Report'}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
