import { useEffect, useState } from 'react';
import { api, apiBlob } from '../../api/client';
import { money } from '../../services/money';
import { todayLocal } from '../../utils/date';
import { filterForExtension, saveBlob } from '../../lib/saveFile';
import { printHtml } from '../../lib/printHtml';
import { unitLabelHTML } from './unitLabel';
import { DamageRestockPanel, StockAdjustPanel } from './StockControlPanels';
import { useMyPermissions } from '../../hooks/useMyPermissions';

type Props = { isAdmin?: boolean; onError: (message: string) => void };

type MovementRow = {
  movement_id: string;
  occurred_at: string;
  item_id: string;
  item_code: string;
  description: string;
  movement_type: string;
  movement_label: string;
  tone: 'in' | 'out' | 'adjust' | string;
  direction: 'IN' | 'OUT' | string;
  quantity_delta: string | number;
  reference: string;
  user?: string | null;
  reason?: string | null;
};

type MovementType = { value: string; label: string };

type MovementPage = {
  rows: MovementRow[];
  total: number;
  limit: number;
  offset: number;
  summary: { total_in: string | number; total_out: string | number; net: string | number };
  movement_types: MovementType[];
};

type SerialRow = {
  serialized_unit_id: string;
  serial_number: string;
  item_code: string;
  description: string;
  status?: string | null;
  tracking_method?: string | null;
};

function canPrintUnitLabel(row: SerialRow): boolean {
  if (!row.tracking_method) return true;
  const method = row.tracking_method.toUpperCase();
  return method === 'INDIVIDUAL_UNIT' || method === 'IMEI';
}

const PAGE_SIZE = 200;

function monthStart() {
  return todayLocal().slice(0, 7) + '-01';
}

function formatDateTime(value?: string | null) {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function signedQty(value: string | number) {
  const amount = Number(value);
  if (Number.isNaN(amount)) return String(value);
  return `${amount > 0 ? '+' : ''}${money(amount)}`;
}

export function StockMovements({ isAdmin = false, onError }: Props) {
  const permissions = useMyPermissions();
  const canAdjustStock = isAdmin || (permissions ?? []).includes('STOCK_ADJUST');
  const [rows, setRows] = useState<MovementRow[]>([]);
  const [movementTypes, setMovementTypes] = useState<MovementType[]>([]);
  const [summary, setSummary] = useState<MovementPage['summary']>({ total_in: 0, total_out: 0, net: 0 });
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(todayLocal);
  const [movementType, setMovementType] = useState('');
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState('');
  const [serial, setSerial] = useState('');
  const [serialRows, setSerialRows] = useState<SerialRow[]>([]);
  const [selectedSerials, setSelectedSerials] = useState<string[]>([]);
  const [serialLoading, setSerialLoading] = useState(false);

  const rangeError = !from || !to ? 'Choose both dates' : to < from ? 'End date cannot be before start date' : '';

  type LoadOverrides = { from?: string; to?: string; movementType?: string; appliedQuery?: string };

  async function load(nextOffset = offset, overrides: LoadOverrides = {}) {
    const activeFrom = overrides.from ?? from;
    const activeTo = overrides.to ?? to;
    const activeType = overrides.movementType ?? movementType;
    const activeQuery = overrides.appliedQuery ?? appliedQuery;
    if (!activeFrom || !activeTo) {
      onError('Choose both dates');
      return;
    }
    if (activeTo < activeFrom) {
      onError('End date cannot be before start date');
      return;
    }
    try {
      setLoading(true);
      const params = new URLSearchParams({
        from: activeFrom,
        to: activeTo,
        limit: String(PAGE_SIZE),
        offset: String(nextOffset),
      });
      if (activeType) params.set('movement_type', activeType);
      if (activeQuery) params.set('q', activeQuery);
      const result = await api<MovementPage>(`/inventory/movements?${params.toString()}`);
      setRows(result.rows);
      setTotal(result.total);
      setOffset(nextOffset);
      setSummary(result.summary);
      if (result.movement_types.length > 0) setMovementTypes(result.movement_types);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(0);
  }, []);

  function applyFilters() {
    const nextQuery = query.trim();
    setAppliedQuery(nextQuery);
    void load(0, { appliedQuery: nextQuery });
  }

  function clearFilters() {
    const nextFrom = monthStart();
    const nextTo = todayLocal();
    setFrom(nextFrom);
    setTo(nextTo);
    setMovementType('');
    setQuery('');
    setAppliedQuery('');
    void load(0, { from: nextFrom, to: nextTo, movementType: '', appliedQuery: '' });
  }

  async function exportMovements(format: 'xlsx' | 'pdf') {
    if (rangeError) {
      onError(rangeError);
      return;
    }
    try {
      setExporting(format);
      const params = new URLSearchParams({ from, to });
      if (movementType) params.set('movement_type', movementType);
      if (appliedQuery) params.set('q', appliedQuery);
      const blob = await apiBlob(`/inventory/movements/export/${format}?${params.toString()}`);
      await saveBlob(
        `lovely-tech-stock-movements-${from}-to-${to}.${format}`,
        blob,
        filterForExtension(format),
      );
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setExporting('');
    }
  }

  async function findSerial() {
    if (!serial.trim()) {
      onError('Enter a serial number or IMEI.');
      return;
    }
    try {
      setSerialLoading(true);
      const rows = await api<SerialRow[]>(`/inventory/serialized/search?q=${encodeURIComponent(serial.trim())}`);
      setSerialRows(rows);
      setSelectedSerials([]);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setSerialLoading(false);
    }
  }

  async function printUnitLabels(rows: SerialRow[]) {
    const printable = rows.filter(canPrintUnitLabel);
    if (printable.length === 0) return;
    await printHtml(unitLabelHTML(printable), { onError });
  }

  function toggleSerial(row: SerialRow) {
    setSelectedSerials((current) => current.includes(row.serialized_unit_id)
      ? current.filter((id) => id !== row.serialized_unit_id)
      : [...current, row.serialized_unit_id]);
  }

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + rows.length, total);

  const [tab, setTab] = useState<'movements' | 'serialized'>('movements');

  return (
    <div className="stock-page">
      <div className="glass panel stock-page-header">
        <div className="section-head">
          <div>
            <span className="eyebrow">STOCK</span>
            <h2>Stock</h2>
            <p className="muted">Review movements, audit stock changes, and look up serialized units.</p>
          </div>
        </div>
        <div className="stock-subtabs" role="tablist" aria-label="Stock sections">
          <button type="button" role="tab" aria-selected={tab === 'movements'} className={`stock-subtab${tab === 'movements' ? ' active' : ''}`} onClick={() => setTab('movements')}>Stock Movements</button>
          <button type="button" role="tab" aria-selected={tab === 'serialized'} className={`stock-subtab${tab === 'serialized' ? ' active' : ''}`} onClick={() => setTab('serialized')}>Serialized Units</button>
        </div>
      </div>

      {tab === 'movements' && (
      <div className="glass panel stock-movement-panel">
        <div className="section-head stock-movement-head">
          <div>
            <span className="eyebrow">STOCK MOVEMENTS &amp; AUDIT</span>
            <h3>Movement history</h3>
            <p className="muted">Every quantity change with its reference, user and reason - so a stock count can always be explained.</p>
          </div>
          <div className="button-row">
            <button type="button" className="btn-secondary btn-sm" disabled={loading} onClick={() => void load(offset)}>{loading ? 'Refreshing...' : 'Refresh'}</button>
            <button className="btn-secondary btn-md" disabled={!!exporting || !!rangeError} onClick={() => void exportMovements('xlsx')}>{exporting === 'xlsx' ? 'Exporting...' : 'Export Excel'}</button>
            <button className="btn-secondary btn-md" disabled={!!exporting || !!rangeError} onClick={() => void exportMovements('pdf')}>{exporting === 'pdf' ? 'Exporting...' : 'Export PDF'}</button>
          </div>
        </div>

        <div className="report-grid stock-movement-summary">
          <div className="metric metric-animated"><span>Stock In</span><b className="movement-qty-in">+{money(summary.total_in)}</b></div>
          <div className="metric metric-animated"><span>Stock Out</span><b className="movement-qty-out">-{money(summary.total_out)}</b></div>
          <div className="metric metric-animated"><span>Net Change</span><b>{signedQty(summary.net)}</b></div>
          <div className="metric metric-animated"><span>Movements</span><b>{total}</b></div>
        </div>

        <div className="stock-movement-filters">
          <label>
            <span>From</span>
            <input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} />
          </label>
          <label>
            <span>To</span>
            <input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />
          </label>
          <label>
            <span>Movement Type</span>
            <select value={movementType} onChange={(event) => setMovementType(event.target.value)}>
              <option value="">All movements</option>
              {movementTypes.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
            </select>
          </label>
          <label className="stock-movement-search">
            <span>Item Search</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') applyFilters(); }}
              placeholder="Code or name"
            />
          </label>
          <div className="stock-movement-filter-actions">
            <button className="btn-primary btn-md" disabled={loading || !!rangeError} onClick={applyFilters}>{loading ? 'Loading...' : 'Apply'}</button>
            <button className="btn-ghost btn-md" disabled={loading} onClick={clearFilters}>Reset</button>
          </div>
        </div>
        {rangeError && <p className="field-error">{rangeError}</p>}

        {loading && rows.length === 0 && (
          <div className="empty-state"><b>Loading stock movements...</b><span>Reading the audit trail for the selected range.</span></div>
        )}

        {!loading && rows.length === 0 && (
          <div className="empty-state">
            <b>No stock movements in this range</b>
            <span>Change the dates or movement type. Purchases, sales, returns, repair parts and adjustments all appear here.</span>
          </div>
        )}

        {rows.length > 0 && (
          <div className="stock-movement-table-wrap">
            <table className="report-table stock-movement-table">
              <thead>
                <tr>
                  <th>Date / Time</th>
                  <th>Item</th>
                  <th>Movement Type</th>
                  <th className="num">Qty Change</th>
                  <th>Reference</th>
                  <th>User</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const amount = Number(row.quantity_delta);
                  const inMove = amount > 0;
                  return (
                    <tr key={row.movement_id}>
                      <td className="movement-time">{formatDateTime(row.occurred_at)}</td>
                      <td className="movement-item">
                        <b>{row.item_code}</b>
                        <small>{row.description}</small>
                      </td>
                      <td><span className={`movement-badge movement-${row.tone} movement-type-${String(row.movement_type || '').toLowerCase()}`}>{row.movement_label}</span></td>
                      <td className={`num movement-qty ${inMove ? 'movement-qty-in' : 'movement-qty-out'}`}>{signedQty(row.quantity_delta)}</td>
                      <td className="movement-ref">{row.reference || '-'}</td>
                      <td>{row.user || '-'}</td>
                      <td className="movement-reason">{row.reason || '-'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {total > 0 && (
          <div className="stock-movement-pager">
            <span className="muted">Showing {pageStart}-{pageEnd} of {total}</span>
            <div className="button-row">
              <button className="btn-secondary btn-sm" disabled={loading || offset === 0} onClick={() => void load(Math.max(0, offset - PAGE_SIZE))}>Newer</button>
              <button className="btn-secondary btn-sm" disabled={loading || offset + PAGE_SIZE >= total} onClick={() => void load(offset + PAGE_SIZE)}>Older</button>
            </div>
          </div>
        )}
      </div>
      )}

      {tab === 'serialized' && (
      <div className="glass panel stock-serialized-panel">
        <div className="section-head">
          <div>
            <span className="eyebrow">SERIAL / IMEI</span>
            <h3>Serialized unit lookup</h3>
            <p className="muted">Check the current status of a serialized unit without leaving the audit trail.</p>
          </div>
        </div>
        <div className="search-row">
          <input placeholder="Search IMEI / Serial / barcode" value={serial} onChange={(event) => setSerial(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void findSerial(); }} />
          <button className="btn-primary btn-md" disabled={serialLoading} onClick={() => void findSerial()}>{serialLoading ? 'Searching...' : 'Find Serial / IMEI'}</button>
        </div>
        {serialRows.length > 0 && (
          <div className="unit-print-toolbar">
            <span className="muted">{selectedSerials.length} selected</span>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={selectedSerials.length === 0}
              onClick={() => void printUnitLabels(serialRows.filter((row) => selectedSerials.includes(row.serialized_unit_id)))}
            >
              Print labels
            </button>
          </div>
        )}
        {serialRows.length > 0 && (
          <div className="list-stack">
            {serialRows.map((row) => {
              const printable = canPrintUnitLabel(row);
              return (
              <div className="stock-row unit-row" key={row.serialized_unit_id}>
                <span className="unit-row-main">
                  {printable && (
                    <input
                      type="checkbox"
                      aria-label={`Select ${row.serial_number}`}
                      checked={selectedSerials.includes(row.serialized_unit_id)}
                      onChange={() => toggleSerial(row)}
                    />
                  )}
                  <span>{row.serial_number} | {row.item_code} | {row.description}</span>
                </span>
                <span className="unit-row-actions">
                  <b>{row.status || '-'}</b>
                  {printable && (
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => void printUnitLabels([row])}
                    >
                      Print label
                    </button>
                  )}
                </span>
              </div>
              );
            })}
          </div>
        )}
        {!serialLoading && serialRows.length === 0 && <p className="muted">No serial search yet.</p>}
      </div>
      )}

      {canAdjustStock && (
        <>
          <details className="glass panel stock-admin-panel">
            <summary className="stock-admin-summary">Stock Adjustment</summary>
            <div style={{ marginTop: 'var(--space-3)' }}>
              <StockAdjustPanel onError={onError} />
            </div>
          </details>

          <details className="glass panel stock-admin-panel">
            <summary className="stock-admin-summary">Damage / Loss Records</summary>
            <div style={{ marginTop: 'var(--space-3)' }}>
              <DamageRestockPanel onError={onError} />
            </div>
          </details>
        </>
      )}
    </div>
  );
}
