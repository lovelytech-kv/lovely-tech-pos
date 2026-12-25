import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api, apiBlob } from '../../api/client';
import { Icon } from '../../components/Icon';
import { formatQty, money } from '../../services/money';
import { formatDateTimeLocal, todayLocal } from '../../utils/date';
import { filterForExtension, saveBlob } from '../../lib/saveFile';
import { printHtml } from '../../lib/printHtml';
import { ItemUnitsDrawer } from '../items/ItemUnitsDrawer';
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
  unit_id?: string;
  serial_number: string;
  item_id?: string;
  item_code: string;
  description: string;
  status?: string | null;
  tracking_method?: string | null;
  purchase_date?: string | null;
  purchase_invoice_no?: string | null;
  buy_cost?: string | number | null;
  sold_date?: string | null;
  sale_invoice_no?: string | null;
  customer_name?: string | null;
  warranty_status?: string | null;
  warranty_expiry_date?: string | null;
  warranty_type?: string | null;
  repair_no?: string | null;
};

type StockOverviewItem = {
  item_id: string;
  item_code: string;
  description: string;
  category_name?: string | null;
  item_kind: string;
  tracking_method: string;
  is_serialized: boolean;
  stock: string | number;
  low_stock_threshold: number;
  unit_total: number;
  unit_in_stock: number;
  unit_sold: number;
  unit_other: number;
  matched_serials: string[];
};

function canPrintUnitLabel(row: SerialRow): boolean {
  if (!row.tracking_method) return true;
  const method = row.tracking_method.toUpperCase();
  return method === 'INDIVIDUAL_UNIT' || method === 'IMEI';
}

const UNIT_STATUS_TONE: Record<string, string> = {
  IN_STOCK: 'status-success',
  SOLD: 'status-info',
  ATTACHED_TO_REPAIR: 'status-warning',
  DAMAGED: 'status-danger',
  WRITTEN_OFF: 'status-danger',
  RETURNED: 'status-neutral',
};

function formatStatusLabel(raw?: string | null): string {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return '—';
  return s.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function trackingLabel(method?: string | null): { label: string; tone: string } {
  const upper = String(method || 'QUANTITY_FIFO').trim().toUpperCase();
  if (upper === 'IMEI') return { label: 'IMEI', tone: 'status-info' };
  if (upper === 'INDIVIDUAL_UNIT') return { label: 'Unit Tracked', tone: 'status-warning' };
  return { label: 'FIFO Qty', tone: 'status-neutral' };
}

function stockTone(stock: number, threshold: number): string {
  if (stock <= 0) return 'status-danger';
  if (threshold > 0 && stock <= threshold) return 'status-warning';
  return 'status-success';
}

const PAGE_SIZE = 200;

function monthStart() {
  return todayLocal().slice(0, 7) + '-01';
}

function formatDateTime(value?: string | null) {
  return formatDateTimeLocal(value);
}

function signedQty(value: string | number) {
  const amount = Number(value);
  if (Number.isNaN(amount)) return String(value);
  return `${amount > 0 ? '+' : ''}${formatQty(amount)}`;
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
  const [tab, setTab] = useState<'movements' | 'overview' | 'serialized'>('movements');
  const [serial, setSerial] = useState('');
  const [serialStatusFilter, setSerialStatusFilter] = useState('ALL');
  const [serialRows, setSerialRows] = useState<SerialRow[]>([]);
  const [selectedSerials, setSelectedSerials] = useState<string[]>([]);
  const [serialLoading, setSerialLoading] = useState(false);
  const [overviewQuery, setOverviewQuery] = useState('');
  const [overviewTrackingFilter, setOverviewTrackingFilter] = useState<'ALL' | 'SERIALIZED' | 'FIFO'>('ALL');
  const [overviewRows, setOverviewRows] = useState<StockOverviewItem[]>([]);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [expandedUnits, setExpandedUnits] = useState<Record<string, SerialRow[]>>({});
  const [expandedLoading, setExpandedLoading] = useState<string | null>(null);
  const [drawerItem, setDrawerItem] = useState<{ item_id: string; item_code: string; description: string } | null>(null);
  const queryMountedRef = useRef(false);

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

  // Live 300ms debounced item search in Stock Movements
  useEffect(() => {
    if (!queryMountedRef.current) {
      queryMountedRef.current = true;
      return;
    }
    const id = window.setTimeout(() => {
      const nextQuery = query.trim();
      setAppliedQuery(nextQuery);
      void load(0, { appliedQuery: nextQuery });
    }, 300);
    return () => window.clearTimeout(id);
  }, [query]);

  // Live 300ms debounced Serial / IMEI lookup (auto-loads on open)
  useEffect(() => {
    if (tab !== 'serialized') return;
    const id = window.setTimeout(() => {
      void findSerial(serial.trim(), true, serialStatusFilter);
    }, serial.trim() ? 300 : 0);
    return () => window.clearTimeout(id);
  }, [tab, serial, serialStatusFilter]);

  // Live 300ms debounced Stock Overview with IMEI matching
  useEffect(() => {
    if (tab !== 'overview') return;
    const id = window.setTimeout(() => {
      void loadOverview(overviewQuery.trim());
    }, overviewQuery.trim() ? 300 : 0);
    return () => window.clearTimeout(id);
  }, [tab, overviewQuery]);

  async function loadOverview(q = '') {
    try {
      setOverviewLoading(true);
      const url = q
        ? `/inventory/stock-overview?q=${encodeURIComponent(q)}`
        : '/inventory/stock-overview';
      const data = await api<StockOverviewItem[]>(url);
      setOverviewRows(Array.isArray(data) ? data : []);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setOverviewLoading(false);
    }
  }

  async function toggleExpandItem(itemId: string) {
    if (expandedItemId === itemId) {
      setExpandedItemId(null);
      return;
    }
    setExpandedItemId(itemId);
    if (expandedUnits[itemId]) return;
    try {
      setExpandedLoading(itemId);
      const res = await api<{ units: SerialRow[] }>(`/inventory/items/${encodeURIComponent(itemId)}/units`);
      setExpandedUnits((prev) => ({ ...prev, [itemId]: res.units || [] }));
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setExpandedLoading(null);
    }
  }

  const visibleOverviewRows = useMemo(() => {
    if (overviewTrackingFilter === 'SERIALIZED') return overviewRows.filter((r) => r.is_serialized);
    if (overviewTrackingFilter === 'FIFO') return overviewRows.filter((r) => !r.is_serialized);
    return overviewRows;
  }, [overviewRows, overviewTrackingFilter]);

  const overviewStats = useMemo(() => {
    let serialized = 0;
    let inStockUnits = 0;
    let lowOrOut = 0;
    for (const r of overviewRows) {
      if (r.is_serialized) {
        serialized += 1;
        inStockUnits += Number(r.unit_in_stock || 0);
      }
      const stockNum = Number(r.stock || 0);
      if (stockNum <= 0 || (r.low_stock_threshold > 0 && stockNum <= r.low_stock_threshold)) {
        lowOrOut += 1;
      }
    }
    return { total: overviewRows.length, serialized, inStockUnits, lowOrOut };
  }, [overviewRows]);

  const serialStats = useMemo(() => {
    let inStock = 0;
    let sold = 0;
    let inRepair = 0;
    let damaged = 0;
    for (const r of serialRows) {
      const s = String(r.status || '').toUpperCase();
      if (s === 'IN_STOCK') inStock += 1;
      else if (s === 'SOLD') sold += 1;
      else if (s === 'ATTACHED_TO_REPAIR') inRepair += 1;
      else if (s === 'DAMAGED' || s === 'WRITTEN_OFF') damaged += 1;
    }
    return { total: serialRows.length, inStock, sold, inRepair, damaged };
  }, [serialRows]);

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

  async function findSerial(termOverride?: string, allowEmpty = false, statusOverride?: string) {
    const term = (termOverride !== undefined ? termOverride : serial).trim();
    const statusVal = statusOverride !== undefined ? statusOverride : serialStatusFilter;
    if (!term && !allowEmpty) {
      onError('Enter a serial number or IMEI.');
      return;
    }
    try {
      setSerialLoading(true);
      const params = new URLSearchParams({ q: term });
      if (statusVal && statusVal !== 'ALL') params.set('status', statusVal);
      const found = await api<SerialRow[]>(`/inventory/serialized/search?${params.toString()}`);
      setSerialRows(Array.isArray(found) ? found : []);
      setSelectedSerials([]);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setSerialLoading(false);
    }
  }

  async function printUnitLabels(targetRows: SerialRow[]) {
    const printable = targetRows.filter(canPrintUnitLabel);
    if (printable.length === 0) return;
    await printHtml(unitLabelHTML(printable), { onError });
  }

  function toggleSerial(row: SerialRow) {
    setSelectedSerials((current) => current.includes(row.serialized_unit_id)
      ? current.filter((id) => id !== row.serialized_unit_id)
      : [...current, row.serialized_unit_id]);
  }

  const printableSerialRows = useMemo(() => serialRows.filter(canPrintUnitLabel), [serialRows]);
  const allPrintableSelected = printableSerialRows.length > 0 && printableSerialRows.every((r) => selectedSerials.includes(r.serialized_unit_id));

  function toggleAllPrintable() {
    if (allPrintableSelected) {
      setSelectedSerials([]);
    } else {
      setSelectedSerials(printableSerialRows.map((r) => r.serialized_unit_id));
    }
  }

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + rows.length, total);

  return (
    <div className="stock-page">
      <div className="glass panel stock-page-header">
        <div className="section-head">
          <div>
            <span className="eyebrow">INVENTORY</span>
            <h2>Stock</h2>
            <p className="muted">Review movements, audit stock changes, and inspect unique serialized units and IMEIs.</p>
          </div>
          <div className="button-row">
            {tab === 'overview' && (
              <button type="button" className="btn-secondary btn-sm" disabled={overviewLoading} onClick={() => void loadOverview(overviewQuery.trim())}>
                <Icon name="refresh" size={14} /> {overviewLoading ? 'Refreshing…' : 'Refresh'}
              </button>
            )}
            {tab === 'serialized' && (
              <button type="button" className="btn-secondary btn-sm" disabled={serialLoading} onClick={() => void findSerial(serial.trim(), true, serialStatusFilter)}>
                <Icon name="refresh" size={14} /> {serialLoading ? 'Refreshing…' : 'Refresh'}
              </button>
            )}
          </div>
        </div>
        <div className="stock-subtabs" role="tablist" aria-label="Stock sections">
          <button type="button" role="tab" aria-selected={tab === 'movements'} className={`stock-subtab${tab === 'movements' ? ' active' : ''}`} onClick={() => setTab('movements')}>Stock Movements</button>
          <button type="button" role="tab" aria-selected={tab === 'overview'} className={`stock-subtab${tab === 'overview' ? ' active' : ''}`} onClick={() => setTab('overview')}>Stock by Item</button>
          <button type="button" role="tab" aria-selected={tab === 'serialized'} className={`stock-subtab${tab === 'serialized' ? ' active' : ''}`} onClick={() => setTab('serialized')}>Serialized Units</button>
        </div>
      </div>

      {tab === 'overview' && (
        <div className="glass panel stock-modern-panel">
          <div className="section-head">
            <div>
              <span className="eyebrow">CURRENT STOCK</span>
              <h3>Stock by item</h3>
              <p className="muted">Live search by item name, code, brand, model, or IMEI / serial. Expand rows or open unit details.</p>
            </div>
            <span className="rp-count-pill">{visibleOverviewRows.length} item{visibleOverviewRows.length === 1 ? '' : 's'}</span>
          </div>

          <div className="stock-kpi-strip">
            <div className="rp-kpi-tile"><span>Total Items</span><b>{overviewStats.total}</b></div>
            <div className="rp-kpi-tile"><span>Serialized SKUs</span><b>{overviewStats.serialized}</b></div>
            <div className="rp-kpi-tile is-clear"><span>In-Stock Units</span><b>{overviewStats.inStockUnits}</b></div>
            <div className={`rp-kpi-tile${overviewStats.lowOrOut > 0 ? ' is-due' : ''}`}><span>Low / Out of Stock</span><b>{overviewStats.lowOrOut}</b></div>
          </div>

          <div className="repairs-toolbar stock-toolbar">
            <div className="rp-search-wrap">
              <Icon name="search" size={16} className="rp-search-icon" />
              <input
                value={overviewQuery}
                onChange={(e) => setOverviewQuery(e.target.value)}
                placeholder="Search item name, code, or IMEI / serial…"
                aria-label="Search stock overview"
              />
            </div>
            <select
              value={overviewTrackingFilter}
              onChange={(e) => setOverviewTrackingFilter(e.target.value as 'ALL' | 'SERIALIZED' | 'FIFO')}
              aria-label="Filter tracking method"
            >
              <option value="ALL">All tracking types</option>
              <option value="SERIALIZED">Serialized (IMEI / Unit)</option>
              <option value="FIFO">FIFO quantity</option>
            </select>
            {(overviewQuery.trim() || overviewTrackingFilter !== 'ALL') && (
              <button type="button" className="btn-ghost btn-sm" onClick={() => { setOverviewQuery(''); setOverviewTrackingFilter('ALL'); }}>Clear</button>
            )}
          </div>

          {overviewLoading && overviewRows.length === 0 ? (
            <div className="empty-state"><b>Loading stock…</b></div>
          ) : visibleOverviewRows.length === 0 ? (
            <div className="rp-empty-card">
              <span className="rp-empty-icon" aria-hidden="true"><Icon name="empty-search" size={24} /></span>
              <b>No matching items found</b>
              <span className="muted">Try a different item code, name, or IMEI / serial number.</span>
            </div>
          ) : (
            <div className="data-table-wrap stock-modern-table-wrap">
              <table className="data-table data-table--interactive stock-overview-table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Category</th>
                    <th>Tracking</th>
                    <th className="num">On Hand</th>
                    <th>Units Breakdown</th>
                    <th className="actions">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleOverviewRows.map((it) => {
                    const isExp = expandedItemId === it.item_id;
                    const unitList = expandedUnits[it.item_id] || [];
                    const trk = trackingLabel(it.tracking_method);
                    const stockNum = Number(it.stock ?? 0);
                    return (
                      <Fragment key={it.item_id}>
                        <tr className={isExp ? 'is-selected glass-selected' : undefined}>
                          <td>
                            <div className="rh-cell-stack">
                              <span className="stock-item-title">
                                <b>{it.description}</b>
                                <span className="purchase-result-code">{it.item_code}</span>
                              </span>
                              {it.matched_serials.length > 0 && (
                                <span className="stock-matched-serials">
                                  {it.matched_serials.slice(0, 4).map((sn) => (
                                    <span key={sn} className="unit-code-chip">{sn}</span>
                                  ))}
                                  {it.matched_serials.length > 4 && (
                                    <small className="muted">+{it.matched_serials.length - 4} more</small>
                                  )}
                                </span>
                              )}
                            </div>
                          </td>
                          <td>{it.category_name || <span className="muted">—</span>}</td>
                          <td><span className={`status-badge ${trk.tone}`}>{trk.label}</span></td>
                          <td className="num">
                            <span className={`status-badge ${stockTone(stockNum, it.low_stock_threshold)} stock-qty-pill`}>
                              {formatQty(it.stock)}
                            </span>
                          </td>
                          <td>
                            {it.is_serialized ? (
                              <div className="stock-unit-summary">
                                <span className="status-badge status-success">{it.unit_in_stock} in stock</span>
                                {it.unit_sold > 0 && <span className="status-badge status-info">{it.unit_sold} sold</span>}
                                {it.unit_other > 0 && <span className="status-badge status-neutral">{it.unit_other} other</span>}
                              </div>
                            ) : (
                              <span className="muted">Quantity tracked</span>
                            )}
                          </td>
                          <td className="actions">
                            {it.is_serialized ? (
                              <div className="stock-row-actions">
                                <button type="button" className="btn-secondary btn-sm" onClick={() => void toggleExpandItem(it.item_id)}>
                                  <Icon name={isExp ? 'chevron-up' : 'chevron-down'} size={14} />
                                  {isExp ? 'Hide' : `Units (${it.unit_total})`}
                                </button>
                                <button
                                  type="button"
                                  className="btn-ghost btn-sm"
                                  onClick={() => setDrawerItem({ item_id: it.item_id, item_code: it.item_code, description: it.description })}
                                >
                                  Open Drawer
                                </button>
                              </div>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        </tr>
                        {isExp && (
                          <tr className="stock-expand-row">
                            <td colSpan={6}>
                              <div className="stock-units-nested">
                                {expandedLoading === it.item_id ? (
                                  <div className="muted stock-nested-msg">Loading serialized units…</div>
                                ) : unitList.length === 0 ? (
                                  <div className="muted stock-nested-msg">No serialized units recorded for this item.</div>
                                ) : (
                                  <table className="data-table data-table--compact stock-nested-table">
                                    <thead>
                                      <tr>
                                        <th>IMEI / Serial</th>
                                        <th>Status</th>
                                        <th>Purchase</th>
                                        {isAdmin && <th className="num">Buy Cost</th>}
                                        <th>Sale / Repair</th>
                                        <th>Warranty</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {unitList.map((u) => {
                                        const st = String(u.status || '').toUpperCase();
                                        return (
                                          <tr key={u.serialized_unit_id}>
                                            <td><b className="rp-mono">{u.serial_number}</b></td>
                                            <td>
                                              <span className={`status-badge ${UNIT_STATUS_TONE[st] ?? 'status-neutral'}`}>
                                                {formatStatusLabel(st)}
                                              </span>
                                            </td>
                                            <td>
                                              <div className="rh-cell-stack">
                                                <span>{u.purchase_date || '—'}</span>
                                                {u.purchase_invoice_no && <small className="muted">{u.purchase_invoice_no}</small>}
                                              </div>
                                            </td>
                                            {isAdmin && (
                                              <td className="num">{u.buy_cost != null ? `Rs. ${money(u.buy_cost)}` : '—'}</td>
                                            )}
                                            <td>
                                              {u.sale_invoice_no ? (
                                                <div className="rh-cell-stack">
                                                  <span>{u.customer_name || 'Walk-in'}</span>
                                                  <small className="muted">{u.sale_invoice_no}{u.sold_date ? ` · ${u.sold_date}` : ''}</small>
                                                </div>
                                              ) : u.repair_no ? (
                                                <span className="muted">Repair {u.repair_no}</span>
                                              ) : (
                                                <span className="muted">—</span>
                                              )}
                                            </td>
                                            <td>
                                              {u.warranty_status ? (
                                                <div className="rh-cell-stack">
                                                  <span className={`status-badge ${u.warranty_status === 'ACTIVE' ? 'status-success' : u.warranty_status === 'EXPIRED' ? 'status-danger' : 'status-neutral'}`}>
                                                    {formatStatusLabel(u.warranty_status)}
                                                  </span>
                                                  {u.warranty_expiry_date && <small className="muted">Exp {u.warranty_expiry_date}</small>}
                                                </div>
                                              ) : (
                                                <span className="muted">—</span>
                                              )}
                                            </td>
                                          </tr>
                                        );
                                      })}
                                    </tbody>
                                  </table>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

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
            <div className="metric metric-animated"><span>Stock In</span><b className="movement-qty-in">+{formatQty(summary.total_in)}</b></div>
            <div className="metric metric-animated"><span>Stock Out</span><b className="movement-qty-out">-{formatQty(summary.total_out)}</b></div>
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
        <div className="glass panel stock-modern-panel stock-serialized-panel">
          <div className="section-head">
            <div>
              <span className="eyebrow">SERIAL / IMEI</span>
              <h3>Serialized unit lookup</h3>
              <p className="muted">Live search unique IMEIs, serial numbers and auto-generated unit codes with full purchase, sale and warranty info.</p>
            </div>
            <span className="rp-count-pill">{serialRows.length} unit{serialRows.length === 1 ? '' : 's'}</span>
          </div>

          <div className="stock-kpi-strip">
            <div className="rp-kpi-tile"><span>Total Units</span><b>{serialStats.total}</b></div>
            <div className="rp-kpi-tile is-clear"><span>In Stock</span><b>{serialStats.inStock}</b></div>
            <div className="rp-kpi-tile"><span>Sold</span><b>{serialStats.sold}</b></div>
            <div className="rp-kpi-tile"><span>In Repair</span><b>{serialStats.inRepair}</b></div>
            <div className={`rp-kpi-tile${serialStats.damaged > 0 ? ' is-due' : ''}`}><span>Damaged</span><b>{serialStats.damaged}</b></div>
          </div>

          <div className="repairs-toolbar stock-toolbar">
            <div className="rp-search-wrap">
              <Icon name="search" size={16} className="rp-search-icon" />
              <input
                placeholder="Search IMEI / Serial / barcode"
                value={serial}
                onChange={(event) => setSerial(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter') void findSerial(serial.trim(), true, serialStatusFilter); }}
                aria-label="Search serialized units"
              />
            </div>
            <select
              value={serialStatusFilter}
              onChange={(event) => setSerialStatusFilter(event.target.value)}
              aria-label="Filter serialized unit status"
            >
              <option value="ALL">All statuses</option>
              <option value="IN_STOCK">In Stock</option>
              <option value="SOLD">Sold</option>
              <option value="ATTACHED_TO_REPAIR">In Repair</option>
              <option value="DAMAGED">Damaged</option>
              <option value="WRITTEN_OFF">Written Off</option>
              <option value="RETURNED">Returned</option>
            </select>
            <button
              type="button"
              className="btn-primary btn-md"
              disabled={serialLoading}
              onClick={() => void findSerial(serial.trim(), true, serialStatusFilter)}
            >
              {serialLoading ? 'Searching...' : 'Find Serial / IMEI'}
            </button>
          </div>

          {serialRows.length > 0 && (
            <div className="unit-print-toolbar stock-bulk-bar">
              <span className="muted">{selectedSerials.length} selected for label print</span>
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

          {serialRows.length > 0 ? (
            <div className="data-table-wrap stock-modern-table-wrap">
              <table className="data-table data-table--interactive stock-serial-table">
                <thead>
                  <tr>
                    <th className="stock-check-col">
                      <input
                        type="checkbox"
                        aria-label="Select all printable units"
                        checked={allPrintableSelected}
                        onChange={toggleAllPrintable}
                      />
                    </th>
                    <th>IMEI / Serial</th>
                    <th>Item</th>
                    <th>Status</th>
                    <th>Purchase</th>
                    {isAdmin && <th className="num">Buy Cost</th>}
                    <th>Sale / Repair</th>
                    <th>Warranty</th>
                    <th className="actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {serialRows.map((row) => {
                    const printable = canPrintUnitLabel(row);
                    const st = String(row.status || '').toUpperCase();
                    const isPicked = selectedSerials.includes(row.serialized_unit_id);
                    return (
                      <tr
                        className={`stock-row${isPicked ? ' is-selected glass-selected' : ''}`}
                        key={row.serialized_unit_id}
                        onClick={() => {
                          if (row.item_id) {
                            setDrawerItem({ item_id: row.item_id, item_code: row.item_code, description: row.description });
                          }
                        }}
                      >
                        <td className="stock-check-col" onClick={(e) => e.stopPropagation()}>
                          {printable && (
                            <input
                              type="checkbox"
                              aria-label={`Select ${row.serial_number}`}
                              checked={isPicked}
                              onChange={() => toggleSerial(row)}
                            />
                          )}
                        </td>
                        <td><b className="rp-mono">{row.serial_number}</b></td>
                        <td>
                          <div className="rh-cell-stack">
                            <b>{row.description}</b>
                            <small className="purchase-result-code">{row.item_code}</small>
                          </div>
                        </td>
                        <td>
                          <span className={`status-badge ${UNIT_STATUS_TONE[st] ?? 'status-neutral'}`}>
                            {formatStatusLabel(row.status || '-')}
                          </span>
                        </td>
                        <td>
                          <div className="rh-cell-stack">
                            <span>{row.purchase_date || '—'}</span>
                            {row.purchase_invoice_no && <small className="muted">{row.purchase_invoice_no}</small>}
                          </div>
                        </td>
                        {isAdmin && (
                          <td className="num">{row.buy_cost != null ? `Rs. ${money(row.buy_cost)}` : '—'}</td>
                        )}
                        <td>
                          {row.sale_invoice_no ? (
                            <div className="rh-cell-stack">
                              <span>{row.customer_name || 'Walk-in'}</span>
                              <small className="muted">{row.sale_invoice_no}{row.sold_date ? ` · ${row.sold_date}` : ''}</small>
                            </div>
                          ) : row.repair_no ? (
                            <span className="muted">Repair {row.repair_no}</span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td>
                          {row.warranty_status ? (
                            <div className="rh-cell-stack">
                              <span className={`status-badge ${row.warranty_status === 'ACTIVE' ? 'status-success' : row.warranty_status === 'EXPIRED' ? 'status-danger' : 'status-neutral'}`}>
                                {formatStatusLabel(row.warranty_status)}
                              </span>
                              {row.warranty_expiry_date && <small className="muted">Exp {row.warranty_expiry_date}</small>}
                            </div>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td className="actions" onClick={(e) => e.stopPropagation()}>
                          <div className="stock-row-actions">
                            {row.item_id && (
                              <button
                                type="button"
                                className="btn-ghost btn-sm"
                                onClick={() => setDrawerItem({ item_id: row.item_id!, item_code: row.item_code, description: row.description })}
                              >
                                Details
                              </button>
                            )}
                            {printable && (
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                onClick={() => void printUnitLabels([row])}
                              >
                                Print label
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            !serialLoading && (
              <div className="rp-empty-card">
                <span className="rp-empty-icon" aria-hidden="true"><Icon name="empty-search" size={24} /></span>
                <b>No serialized units found</b>
                <span className="muted">Try a different IMEI, serial number, item code, or status filter.</span>
              </div>
            )
          )}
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

      {drawerItem && (
        <ItemUnitsDrawer
          itemId={drawerItem.item_id}
          itemCode={drawerItem.item_code}
          description={drawerItem.description}
          isAdmin={isAdmin}
          onClose={() => setDrawerItem(null)}
          onError={onError}
        />
      )}
    </div>
  );
}
