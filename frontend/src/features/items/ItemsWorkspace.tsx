import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { api } from '../../api/client';
import { formatQty, money } from '../../services/money';
import { moneyInputProps } from '../../utils/numberInput';
import { toast } from '../../ui/toast';
import { useModal } from '../../ui/modals';
import { Modal } from '../../ui/Modal';
import { Icon } from '../../components/Icon';
import { CategoryTypeManager } from './CategoryTypeManager';
import { BrandModelManagerModal } from './BrandModelManagerModal';
import { ItemCostReviewPanel } from './ItemCostReviewPanel';
import { ItemUnitsDrawer } from './ItemUnitsDrawer';
import { useMyPermissions } from '../../hooks/useMyPermissions';

type ItemKind = 'POS' | 'REPAIR' | 'CONSUMABLE';
type TrackingMethod = 'QUANTITY_FIFO' | 'INDIVIDUAL_UNIT' | 'IMEI';
type CompatibilityMode = 'MODEL_SPECIFIC' | 'MULTIPLE_MODELS' | 'PART_CONNECTOR_BASED' | 'UNIVERSAL';
type CompatibilityPair = { brand_id: string; model_id: string; is_primary?: boolean };
type Brand = { id: string; name: string; is_active: boolean };
type PhoneModel = { id: string; brand_id: string; brand_name?: string | null; name: string; is_active: boolean };
type Category = { id: string; name: string; parent_id: string | null; category_kind?: ItemKind | null; category_kind_explicit?: boolean };
type ItemType = { id: string; code: string; name: string; is_serialized: boolean; category_id: string | null };
type Masters = { categories: Category[]; item_types: ItemType[] };
type WarrantyDefault = { warranty_type: string; duration_value: number | null; custom_rule: string | null };
type ItemCompatibilityRow = { brand_id: string; brand_name: string | null; model_id: string; model_name: string | null; is_primary?: boolean };
type ItemRow = {
  item_id: string;
  item_code: string;
  description: string;
  quality_description?: string | null;
  brand: string | null;
  model: string | null;
  compatible_models: string | null;
  category_id: string;
  item_type_id: string | null;
  item_kind: ItemKind;
  tracking_method?: TrackingMethod | string | null;
  has_stock_movements?: boolean;
  compatibility_mode: CompatibilityMode | null;
  brand_id: string | null;
  brand_name: string | null;
  model_id: string | null;
  model_name: string | null;
  item_compatibility: ItemCompatibilityRow[];
  master_sale_price: string | number | null;
  low_stock_threshold: number;
  version: number;
  is_active: boolean;
  barcodes: string[];
  warranty_default: WarrantyDefault | null;
};
type VariantRow = { variant_id: string; name: string; value: string };
type StockRow = { item_id: string; stock: string | number };

type StockFilter = 'ALL' | 'IN' | 'LOW' | 'OUT';
type ViewMode = 'grid' | 'list';

const DEFAULT_LOW_STOCK = 5;
const PAGE_SIZE = 200;
const TILE_HUES = [6, 28, 45, 88, 148, 192, 216, 262, 312];
const EMPTY_MASTERS: Masters = { categories: [], item_types: [] };

// Chunk 13b-2 / 16j — strict category separation by item kind.
// Explicit categories strictly match their kind only.
// Legacy implicit POS categories (category_kind_explicit === false) stay
// conservatively compatible with REPAIR/CONSUMABLE items so historical data
// keeps working until Admin explicitly assigns a kind.
function categoryKindCompatible(category: Category | undefined, kind: ItemKind): boolean {
  if (!category) return true;
  if (!category.category_kind) return true;
  const catKind = category.category_kind;
  if (catKind === kind) return true;
  if (category.category_kind_explicit === false && catKind === 'POS' && kind !== 'POS') {
    return true;
  }
  return false;
}

function tileHue(categoryId: string): number {
  let hash = 0;
  for (let i = 0; i < categoryId.length; i += 1) {
    hash = (hash * 31 + categoryId.charCodeAt(i)) % 100000;
  }
  return TILE_HUES[hash % TILE_HUES.length];
}

function initialOf(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toUpperCase() : '?';
}

function numericStock(value: string | number | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function lowStockThreshold(item: Pick<ItemRow, 'low_stock_threshold'>): number {
  const value = Number(item.low_stock_threshold);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_LOW_STOCK;
}

function stockTone(stock: number | null, threshold: number): 'ok' | 'low' | 'out' | 'unknown' {
  if (stock === null) return 'unknown';
  if (stock <= 0) return 'out';
  if (stock <= threshold) return 'low';
  return 'ok';
}

function stockLabel(stock: number | null, threshold: number): string {
  if (stock === null) return '—';
  if (stock <= 0) return 'Out';
  if (stock <= threshold) return `${stock} left`;
  return String(stock);
}

function stockFilterMatch(filter: StockFilter, stock: number | null, threshold: number): boolean {
  if (filter === 'ALL') return true;
  if (stock === null) return false;
  if (filter === 'OUT') return stock <= 0;
  if (filter === 'LOW') return stock > 0 && stock <= threshold;
  return stock > threshold;
}

export function ItemsWorkspace({ isAdmin, onError }: { isAdmin: boolean; onError: (message: string) => void }) {
  const modal = useModal();
  const permissions = useMyPermissions();
  const canAddItem = isAdmin || (permissions ?? []).includes('ITEM_ADD');
  const canEditItem = isAdmin || (permissions ?? []).includes('ITEM_EDIT');
  const canManageCategories = isAdmin || (permissions ?? []).includes('ITEM_CATEGORY_MANAGE');
  const canManageWarranty = isAdmin || (permissions ?? []).includes('ITEM_WARRANTY_MANAGE');
  const [posRows, setPosRows] = useState<ItemRow[]>([]);
  const [repairRows, setRepairRows] = useState<ItemRow[]>([]);
  const [consumableRows, setConsumableRows] = useState<ItemRow[]>([]);
  const [hasMore, setHasMore] = useState<Record<ItemKind, boolean>>({ POS: false, REPAIR: false, CONSUMABLE: false });
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchRows, setSearchRows] = useState<ItemRow[] | null>(null);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [masters, setMasters] = useState<Masters>(EMPTY_MASTERS);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [phoneModels, setPhoneModels] = useState<PhoneModel[]>([]);
  const [stockMap, setStockMap] = useState<Record<string, number> | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [itemKind, setItemKind] = useState<ItemKind>('POS');
  const [draftKind, setDraftKind] = useState<ItemKind>('POS');
  const [categoryId, setCategoryId] = useState('');
  const [stockFilter, setStockFilter] = useState<StockFilter>('ALL');
  const [view, setView] = useState<ViewMode>('grid');
  const [showInactive, setShowInactive] = useState(false);
  const [modalItem, setModalItem] = useState<ItemRow | 'new' | null>(null);
  const [masterManagerOpen, setMasterManagerOpen] = useState(false);
  const [brandManagerOpen, setBrandManagerOpen] = useState(false);
  const [costReviewOpen, setCostReviewOpen] = useState(false);
  const [unitsItem, setUnitsItem] = useState<ItemRow | null>(null);
  const [reactivatingId, setReactivatingId] = useState<string | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const masterManagerTriggerRef = useRef<HTMLElement | null>(null);

  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: ItemRow[] = [];
    for (const item of [...posRows, ...repairRows, ...consumableRows]) {
      if (seen.has(item.item_id)) continue;
      seen.add(item.item_id);
      out.push(item);
    }
    return out;
  }, [posRows, repairRows, consumableRows]);

  async function load() {
    setLoading(true);
    try {
      // Fetch the first page of each kind so a large POS catalogue never hides
      // repair parts; "Load more" pages further items from the server.
      const [posItems, repairItems, consumableItems, masterData, stockRows, brandData, modelData] = await Promise.all([
        api<ItemRow[]>(`/items/admin-list?kind=POS&limit=${PAGE_SIZE}&offset=0`),
        api<ItemRow[]>(`/items/admin-list?kind=REPAIR&limit=${PAGE_SIZE}&offset=0`),
        api<ItemRow[]>(`/items/admin-list?kind=CONSUMABLE&limit=${PAGE_SIZE}&offset=0`),
        api<Masters>('/items/masters'),
        api<StockRow[]>('/inventory/summary').catch(() => null),
        api<Brand[]>('/brands?include_inactive=true').catch(() => []),
        api<PhoneModel[]>('/phone-models?include_inactive=true').catch(() => []),
      ]);
      setPosRows(posItems);
      setRepairRows(repairItems);
      setConsumableRows(consumableItems);
      setHasMore({
        POS: posItems.length === PAGE_SIZE,
        REPAIR: repairItems.length === PAGE_SIZE,
        CONSUMABLE: consumableItems.length === PAGE_SIZE,
      });
      setMasters(masterData);
      setBrands(Array.isArray(brandData) ? brandData : []);
      setPhoneModels(Array.isArray(modelData) ? modelData : []);
      if (stockRows) {
        const next: Record<string, number> = {};
        stockRows.forEach((row) => { next[row.item_id] = numericStock(row.stock); });
        setStockMap(next);
      } else {
        setStockMap(null);
      }
      // Re-run an active server search after a save/refresh so newly added or
      // edited items appear without retyping the query.
      setCatalogVersion((value) => value + 1);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function loadMore(kind: ItemKind) {
    if (loadingMore || !hasMore[kind]) return;
    setLoadingMore(true);
    try {
      const current = kind === 'POS' ? posRows : kind === 'REPAIR' ? repairRows : consumableRows;
      const page = await api<ItemRow[]>(
        `/items/admin-list?kind=${kind}&limit=${PAGE_SIZE}&offset=${current.length}`,
      );
      const merge = (existing: ItemRow[]) => {
        const seen = new Set(existing.map((item) => item.item_id));
        return [...existing, ...page.filter((item) => !seen.has(item.item_id))];
      };
      if (kind === 'POS') setPosRows((prev) => merge(prev));
      else if (kind === 'REPAIR') setRepairRows((prev) => merge(prev));
      else setConsumableRows((prev) => merge(prev));
      setHasMore((prev) => ({ ...prev, [kind]: page.length === PAGE_SIZE }));
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }

  async function refreshMasters(): Promise<Masters> {
    const masterData = await api<Masters>('/items/masters');
    setMasters(masterData);
    return masterData;
  }

  async function refreshCatalog(): Promise<void> {
    const [brandData, modelData] = await Promise.all([
      api<Brand[]>('/brands?include_inactive=true'),
      api<PhoneModel[]>('/phone-models?include_inactive=true'),
    ]);
    setBrands(Array.isArray(brandData) ? brandData : []);
    setPhoneModels(Array.isArray(modelData) ? modelData : []);
  }

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedQuery(query), 300);
    return () => window.clearTimeout(id);
  }, [query]);

  // Search-first: when the user types, query the server so items beyond the
  // currently loaded pages (including barcode matches) are still found.
  useEffect(() => {
    const term = debouncedQuery.trim();
    if (!term) {
      setSearchRows(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const results = await api<ItemRow[]>(
          `/items/admin-list?kind=${itemKind}&q=${encodeURIComponent(term)}`,
        );
        if (!cancelled) setSearchRows(results);
      } catch (err) {
        if (!cancelled) onError((err as Error).message);
      }
    })();
    return () => { cancelled = true; };
  }, [debouncedQuery, itemKind, catalogVersion]);

  const categoryNames = useMemo(() => {
    const map = new Map<string, string>();
    masters.categories.forEach((category) => map.set(category.id, category.name));
    return map;
  }, [masters.categories]);

  const filterCategories = useMemo(
    () => masters.categories.filter((category) => categoryKindCompatible(category, itemKind)),
    [masters.categories, itemKind],
  );

  // Clear an incompatible category filter when switching between POS / Repair / Consumable tabs.
  useEffect(() => {
    if (!categoryId) return;
    const selected = masters.categories.find((category) => category.id === categoryId);
    if (selected && !categoryKindCompatible(selected, itemKind)) {
      setCategoryId('');
    }
  }, [itemKind, categoryId, masters.categories]);

  const filtered = useMemo(() => {
    const term = debouncedQuery.trim().toLowerCase();
    const source = term && searchRows !== null ? searchRows : rows;
    return source.filter((item) => {
      if ((item.item_kind || 'POS') !== itemKind) return false;
      if (!item.is_active && !(isAdmin && showInactive)) return false;
      if (categoryId && item.category_id !== categoryId) return false;
      const stock = stockMap && item.item_id in stockMap ? stockMap[item.item_id] : null;
      if (!stockFilterMatch(stockFilter, stock, lowStockThreshold(item))) return false;
      if (!term) return true;
      const compatHaystack = (item.item_compatibility ?? [])
        .map((c) => `${c.brand_name ?? ''} ${c.model_name ?? ''}`)
        .join(' ');
      const haystack = [
        item.description,
        item.quality_description ?? '',
        item.item_code,
        item.brand ?? '',
        item.model ?? '',
        item.brand_name ?? '',
        item.model_name ?? '',
        item.compatible_models ?? '',
        compatHaystack,
        item.barcodes.join(' '),
      ].join(' ').toLowerCase();
      const tokens = term.split(/\s+/).filter(Boolean);
      return haystack.includes(term) || (tokens.length > 1 && tokens.every((tok) => haystack.includes(tok)));
    });
  }, [rows, searchRows, debouncedQuery, categoryId, stockFilter, stockMap, isAdmin, showInactive, itemKind]);

  const hasFilters = !!query.trim() || !!categoryId || stockFilter !== 'ALL' || showInactive;

  function clearFilters() {
    setQuery('');
    setDebouncedQuery('');
    setCategoryId('');
    setStockFilter('ALL');
    setShowInactive(false);
  }

  function openItem(item: ItemRow) {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setModalItem(item);
  }

  function addItem(kind: ItemKind = itemKind) {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDraftKind(kind);
    setModalItem('new');
  }

  function closeModal() {
    setModalItem(null);
    window.setTimeout(() => triggerRef.current?.focus(), 0);
  }

  function openMasterManager() {
    masterManagerTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setMasterManagerOpen(true);
  }

  function closeMasterManager() {
    setMasterManagerOpen(false);
    window.setTimeout(() => masterManagerTriggerRef.current?.focus(), 0);
  }

  async function reactivateItem(item: ItemRow) {
    if (reactivatingId) return;
    const confirmed = await modal.confirm({
      title: 'Reactivate item?',
      message: `“${item.description}” will be active again in the item list and POS. Stock and history are unchanged.`,
      confirmText: 'Reactivate item',
      cancelText: 'Keep inactive',
    });
    if (!confirmed) return;
    setReactivatingId(item.item_id);
    try {
      await api(`/items/${item.item_id}/reactivate`, { method: 'POST' });
      await load();
      toast.success('Item reactivated');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setReactivatingId(null);
    }
  }

  return (
    <section className="items-page">
      <div className="glass panel page-intro rise-in">
        <span className="eyebrow">INVENTORY MASTER</span>
        <div className="section-head">
          <div>
            <h2>Items</h2>
            <p className="muted">
              {canAddItem || canEditItem
                ? 'Create or edit items, prices, barcodes, warranties and compatibility.'
                : 'Read-only item master. Ask an Admin to create or edit items.'}
            </p>
          </div>
          <div className="button-row">
            {canManageCategories && <button className="ghost btn-sm" onClick={openMasterManager}>Manage Categories &amp; Types</button>}
            {canManageCategories && <button className="ghost btn-sm" onClick={() => setBrandManagerOpen(true)}>Manage Brands &amp; Models</button>}
            {canAddItem && <button className="btn-primary btn-md" onClick={() => addItem()}><Icon name="plus" size={15} /> Add Item</button>}
            <span className="feature-badge">FIFO • IMEI • BARCODE</span>
          </div>
        </div>
      </div>

      <div className="glass panel item-kind-tabs" role="tablist" aria-label="Item kind">
        <button
          type="button"
          role="tab"
          aria-selected={itemKind === 'POS'}
          className={itemKind === 'POS' ? 'selected' : 'ghost'}
          onClick={() => setItemKind('POS')}
        >
          <Icon name="cart" size={16} /> POS Items
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={itemKind === 'REPAIR'}
          className={itemKind === 'REPAIR' ? 'selected' : 'ghost'}
          onClick={() => setItemKind('REPAIR')}
        >
          <Icon name="wrench" size={16} /> Repair Items
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={itemKind === 'CONSUMABLE'}
          className={itemKind === 'CONSUMABLE' ? 'selected' : 'ghost'}
          onClick={() => setItemKind('CONSUMABLE')}
        >
          <Icon name="package" size={16} /> Consumables
        </button>
        <span className="muted" style={{ fontSize: 'var(--text-xs)', marginLeft: 'auto' }}>
          {itemKind === 'POS'
            ? 'Products sold from the POS search.'
            : itemKind === 'REPAIR'
              ? 'Parts used in repair jobs.'
              : 'Shop supplies used during repairs (internal use, not sold).'}
        </span>
      </div>

      <div className="glass panel items-toolbar">
        <div className="items-search">
          <span className="items-search-icon" aria-hidden="true"><Icon name="search" size={18} /></span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search name, barcode or item code…"
            aria-label="Search items"
          />
          {query && (
            <button type="button" className="items-search-clear" onClick={() => setQuery('')} aria-label="Clear search"><Icon name="close-x" size={16} /></button>
          )}
        </div>

        <select
          className="items-filter-select"
          value={categoryId}
          onChange={(event) => setCategoryId(event.target.value)}
          aria-label="Filter by category"
        >
          <option value="">All categories</option>
          {filterCategories.map((category) => (
            <option key={category.id} value={category.id}>{category.name}</option>
          ))}
        </select>

        <select
          className="items-filter-select"
          value={stockFilter}
          onChange={(event) => setStockFilter(event.target.value as StockFilter)}
          aria-label="Filter by stock level"
          disabled={stockMap === null}
          title={stockMap === null ? 'Stock levels are unavailable for this account' : undefined}
        >
          <option value="ALL">All stock</option>
          <option value="IN">In stock</option>
          <option value="LOW">Low stock (at or below alert)</option>
          <option value="OUT">Out of stock</option>
        </select>

        <div className="items-view-toggle" role="group" aria-label="View mode">
          <button
            type="button"
            className={view === 'grid' ? 'selected' : ''}
            onClick={() => setView('grid')}
            aria-pressed={view === 'grid'}
          >
            <span aria-hidden="true"><Icon name="dashboard" size={15} /></span> Grid
          </button>
          <button
            type="button"
            className={view === 'list' ? 'selected' : ''}
            onClick={() => setView('list')}
            aria-pressed={view === 'list'}
          >
            <span aria-hidden="true"><Icon name="empty-list" size={15} /></span> List
          </button>
        </div>

        {unitsItem && (
        <ItemUnitsDrawer
          itemId={unitsItem.item_id}
          itemCode={unitsItem.item_code}
          description={unitsItem.description}
          isAdmin={isAdmin}
          onClose={() => setUnitsItem(null)}
          onError={onError}
        />
      )}

      {isAdmin && (
          <button
            type="button"
            className="ghost btn-sm"
            onClick={() => setShowInactive((value) => !value)}
            aria-pressed={showInactive}
            title="Include deactivated items for audit"
          >
            {showInactive ? 'Hide inactive' : 'Show inactive'}
          </button>
        )}

        <button type="button" className="btn-secondary btn-sm items-refresh" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing…' : <><Icon name="refresh" size={15} /> Refresh</>}
        </button>
      </div>

      <div className="items-result-bar">
        <span>{loading ? 'Loading items…' : `${filtered.length} of ${debouncedQuery.trim() && searchRows !== null ? searchRows.length : rows.length} item${rows.length === 1 ? '' : 's'}`}</span>
        {stockMap === null && !loading && <span className="items-result-note">Stock levels unavailable for this account</span>}
        {hasFilters && <button type="button" className="items-clear-link" onClick={clearFilters}>Clear filters</button>}
      </div>

      {loading && (
        <div className={view === 'grid' ? 'items-grid' : 'items-list'} aria-busy="true" aria-live="polite">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className={view === 'grid' ? 'inv-card inv-skeleton' : 'items-list-row inv-skeleton-row'}>
              <span className="skeleton-block" />
              <span className="skeleton-line" />
              <span className="skeleton-line short" />
            </div>
          ))}
        </div>
      )}

      {!loading && rows.length === 0 && (
        <div className="empty-state items-empty">
          <span className="items-empty-icon" aria-hidden="true"><Icon name="empty-box" size={40} /></span>
          <b>No items yet</b>
          <span>{canAddItem ? 'Add your first item to start selling, tracking stock and scanning barcodes.' : 'Ask an Admin to add items to the shop.'}</span>
          {canAddItem && <button className="btn-primary btn-md" onClick={() => addItem()}><Icon name="plus" size={15} /> Add First Item</button>}
        </div>
      )}

      {!loading && rows.length > 0 && filtered.length === 0 && (
        <div className="empty-state items-empty">
          <span className="items-empty-icon" aria-hidden="true"><Icon name="empty-search" size={40} /></span>
          <b>No items match</b>
          <span>Try a different name, barcode or item code, or clear the filters.</span>
          <button className="ghost btn-sm" onClick={clearFilters}>Clear filters</button>
        </div>
      )}

      {!loading && filtered.length > 0 && view === 'grid' && (
        <div className="items-grid">
          {filtered.map((item) => {
            const stock = stockMap && item.item_id in stockMap ? stockMap[item.item_id] : null;
            const threshold = lowStockThreshold(item);
            const tone = stockTone(stock, threshold);
            const stockTitle = stock === null
              ? 'Stock unavailable'
              : `${stock} unit${stock === 1 ? '' : 's'} in stock · low stock threshold: ${threshold}${stock > 0 && stock <= threshold ? ` · Low stock alert (≤${threshold})` : ''}`;
            const tileStyle = { '--tile-h': String(tileHue(item.category_id)) } as CSSProperties;
            const categoryName = categoryNames.get(item.category_id) ?? 'Uncategorized';
            const kindIcon = item.item_kind === 'REPAIR' ? 'wrench' : item.item_kind === 'CONSUMABLE' ? 'boxes' : 'package';
            return (
              <article key={item.item_id} className={`inv-card tone-${tone}${item.is_active ? '' : ' inv-card-inactive'}`}>
                <button type="button" className="inv-card-open" onClick={() => openItem(item)} aria-label={`Open ${item.description}`}>
                  <div className="inv-card-media" style={tileStyle}>
                    <span className="inv-card-initial" aria-hidden="true">
                      <Icon name={kindIcon} size={18} />
                    </span>
                    <span className="inv-card-code inv-card-code-top">{item.item_code}</span>
                    {!item.is_active && <span className="status-badge status-danger inv-inactive-badge">INACTIVE</span>}
                    <span className={`inv-stock-chip tone-${tone}`} aria-label={stockTitle}>
                      {stockLabel(stock, threshold)}
                      {stock !== null && (
                        <span className="chip-tooltip" role="tooltip">
                          <span className="chip-tooltip-line">
                            <span className="label">Stock</span>
                            <span className="value">{formatQty(stock)} unit{stock === 1 ? '' : 's'}</span>
                          </span>
                          <span className="chip-tooltip-line">
                            <span className="label">Alert at</span>
                            <span className="value">≤{threshold}</span>
                          </span>
                        </span>
                      )}
                    </span>
                    {tone === 'out' && <span className="inv-card-out">Out of stock</span>}
                  </div>
                  <div className="inv-card-body">
                    <b className="inv-card-name" title={item.description}>{item.description}</b>
                    <div className="inv-card-meta-row">
                      <span className="inv-card-category">{categoryName}</span>
                    </div>
                    <span className="inv-card-price">{item.master_sale_price == null ? 'No price' : `Rs. ${money(item.master_sale_price)}`}</span>
                  </div>
                </button>
                {(String(item.tracking_method || '').toUpperCase() === 'IMEI' || String(item.tracking_method || '').toUpperCase() === 'INDIVIDUAL_UNIT') && (
                  <button
                    type="button"
                    className="inv-card-edit"
                    onClick={() => setUnitsItem(item)}
                    aria-label={`View units for ${item.description}`}
                  >
                    <Icon name="package" size={14} /> Units
                  </button>
                )}
                {canEditItem && (
                  item.is_active ? (
                    <button type="button" className="inv-card-edit" onClick={() => openItem(item)} aria-label={`Edit ${item.description}`}>
                      <span aria-hidden="true"><Icon name="edit-pencil" size={15} /></span> Edit
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="inv-card-edit inv-card-reactivate"
                      onClick={() => void reactivateItem(item)}
                      disabled={reactivatingId !== null}
                      aria-label={`Reactivate ${item.description}`}
                    >
                      <span aria-hidden="true"><Icon name="refresh" size={15} /></span> {reactivatingId === item.item_id ? 'Reactivating…' : 'Reactivate'}
                    </button>
                  )
                )}
              </article>
            );
          })}
        </div>
      )}

      {!loading && filtered.length > 0 && view === 'list' && (
        <div className="glass panel items-list">
          {filtered.map((item) => {
            const stock = stockMap && item.item_id in stockMap ? stockMap[item.item_id] : null;
            const threshold = lowStockThreshold(item);
            const tone = stockTone(stock, threshold);
            const stockTitle = stock === null
              ? 'Stock unavailable'
              : `Stock: ${formatQty(stock)} unit${stock === 1 ? '' : 's'}\nAlert at ≤${threshold}`;
            return (
              <div key={item.item_id} className="items-list-row">
                <button type="button" className="items-list-main" onClick={() => openItem(item)}>
                  <span className="items-list-code">{item.item_code}</span>
                  <span className="items-list-name">{item.description}</span>
                  <span className="items-list-meta">
                    {[item.brand, item.model].filter(Boolean).join(' · ') || 'No brand / model'}
                    {item.barcodes.length > 0 ? ` · ${item.barcodes.join(', ')}` : ' · No barcode'}
                    {!item.is_active ? ' · INACTIVE' : ''}
                  </span>
                </button>
                <span className="items-list-category">{categoryNames.get(item.category_id) ?? 'Uncategorized'}</span>
                <span className={`items-list-stock tone-${tone}`} title={stockTitle}>{stock === null ? '—' : `${formatQty(stock)} in stock`}</span>
                <span className="items-list-price">{item.master_sale_price == null ? 'No price' : `Rs. ${money(item.master_sale_price)}`}</span>
                {(String(item.tracking_method || '').toUpperCase() === 'IMEI' || String(item.tracking_method || '').toUpperCase() === 'INDIVIDUAL_UNIT') && (
                  <button type="button" className="btn-secondary btn-sm" onClick={() => setUnitsItem(item)}>
                    Units
                  </button>
                )}
                {canEditItem && (
                  item.is_active ? (
                    <button type="button" className="ghost btn-sm" onClick={() => openItem(item)}>Edit</button>
                  ) : (
                    <button
                      type="button"
                      className="btn-primary items-reactivate-btn btn-sm"
                      onClick={() => void reactivateItem(item)}
                      disabled={reactivatingId !== null}
                    >
                      <span aria-hidden="true"><Icon name="refresh" size={15} /></span> {reactivatingId === item.item_id ? 'Reactivating…' : 'Reactivate'}
                    </button>
                  )
                )}
              </div>
            );
          })}
        </div>
      )}

      {!loading && !debouncedQuery.trim() && hasMore[itemKind] && (
        <div className="items-load-more">
          <button
            type="button"
            className="btn-secondary btn-md"
            onClick={() => void loadMore(itemKind)}
            disabled={loadingMore}
          >
            {loadingMore ? 'Loading more…' : `Load more ${itemKind === 'POS' ? 'POS' : itemKind === 'REPAIR' ? 'repair' : 'consumable'} items`}
          </button>
        </div>
      )}

      {modalItem !== null && (
        <ItemFormModal
          item={modalItem === 'new' ? null : modalItem}
          defaultKind={draftKind}
          masters={masters}
          brands={brands}
          phoneModels={phoneModels}
          readOnly={modalItem === 'new' ? !canAddItem : !canEditItem}
          canManageCategories={canManageCategories}
          canManageWarranty={canManageWarranty}
          onClose={closeModal}
          onSaved={load}
          onRefreshMasters={refreshMasters}
          onRefreshCatalog={refreshCatalog}
        />
      )}

      {masterManagerOpen && (
        <CategoryTypeManager
          onClose={closeMasterManager}
          onError={onError}
          onChanged={async () => { await refreshMasters(); }}
        />
      )}

      {brandManagerOpen && (
        <BrandModelManagerModal
          onClose={() => setBrandManagerOpen(false)}
          onChanged={async () => { await refreshCatalog(); }}
        />
      )}

      {unitsItem && (
        <ItemUnitsDrawer
          itemId={unitsItem.item_id}
          itemCode={unitsItem.item_code}
          description={unitsItem.description}
          isAdmin={isAdmin}
          onClose={() => setUnitsItem(null)}
          onError={onError}
        />
      )}

      {isAdmin && (
        <details
          className="glass panel"
          open={costReviewOpen}
          onToggle={(e) => setCostReviewOpen(e.currentTarget.open)}
        >
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Item Cost Review</summary>
          {costReviewOpen && (
            <div style={{ marginTop: 'var(--space-3)' }}>
              <ItemCostReviewPanel onError={onError} />
            </div>
          )}
        </details>
      )}
    </section>
  );
}

const TRACKING_METHOD_HELP: Record<TrackingMethod, string> = {
  QUANTITY_FIFO: 'Counted stock; FIFO costing. No per-unit codes.',
  INDIVIDUAL_UNIT: 'Each physical unit gets an auto code (e.g., DSP00001).',
  IMEI: 'Each unit identified by IMEI / serial number.',
};

function normalizeTrackingMethod(value?: string | null): TrackingMethod {
  const method = String(value || '').trim().toUpperCase();
  if (method === 'INDIVIDUAL_UNIT' || method === 'IMEI' || method === 'QUANTITY_FIFO') return method;
  return 'QUANTITY_FIFO';
}

function trackingOptionsForKind(kind: ItemKind): TrackingMethod[] {
  if (kind === 'CONSUMABLE') return ['QUANTITY_FIFO'];
  return kind === 'REPAIR'
    ? ['QUANTITY_FIFO', 'INDIVIDUAL_UNIT']
    : ['QUANTITY_FIFO', 'IMEI', 'INDIVIDUAL_UNIT'];
}

type ItemFormState = {
  description: string;
  quality_description: string;
  category_id: string;
  item_type_id: string;
  item_kind: ItemKind;
  tracking_method: TrackingMethod;
  compatibility_mode: CompatibilityMode | '';
  compat_brand_id: string;
  compat_model_id: string;
  item_compatibility: CompatibilityPair[];
  brand: string;
  model: string;
  compatible_models: string;
  master_sale_price: string;
  low_stock_threshold: string;
  barcode: string;
  warranty_type: string;
  duration_value: string;
  custom_rule: string;
};

function buildInitialState(item: ItemRow | null, defaultKind: ItemKind = 'POS'): ItemFormState {
  const sortedCompat = [...(item?.item_compatibility ?? [])].sort(
    (a, b) => Number(Boolean(b.is_primary)) - Number(Boolean(a.is_primary)),
  );
  return {
    description: item?.description ?? '',
    quality_description: item?.quality_description ?? '',
    category_id: item?.category_id ?? '',
    item_type_id: item?.item_type_id ?? '',
    item_kind: item?.item_kind ?? defaultKind,
    tracking_method: (item?.item_kind ?? defaultKind) === 'CONSUMABLE'
      ? 'QUANTITY_FIFO'
      : normalizeTrackingMethod(item?.tracking_method),
    compatibility_mode: item?.compatibility_mode ?? '',
    compat_brand_id: item?.brand_id ?? '',
    compat_model_id: item?.model_id ?? '',
    item_compatibility: sortedCompat.map((row, idx) => ({
      brand_id: row.brand_id,
      model_id: row.model_id,
      is_primary: idx === 0 ? true : Boolean(row.is_primary),
    })),
    brand: item?.brand ?? '',
    model: item?.model ?? '',
    compatible_models: item?.compatible_models ?? '',
    master_sale_price: item?.master_sale_price == null ? '' : String(item.master_sale_price),
    low_stock_threshold: String(item?.low_stock_threshold ?? DEFAULT_LOW_STOCK),
    barcode: '',
    warranty_type: item?.warranty_default?.warranty_type ?? 'NONE',
    duration_value: item?.warranty_default?.duration_value == null ? '' : String(item.warranty_default.duration_value),
    custom_rule: item?.warranty_default?.custom_rule ?? '',
  };
}

function typeCodeFromName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50);
}

function InlineBrandSelect({
  value,
  onChange,
  brands,
  disabled,
  canCreate = true,
  label,
  onRefreshCatalog,
}: {
  value: string;
  onChange: (value: string) => void;
  brands: Brand[];
  disabled?: boolean;
  canCreate?: boolean;
  label: string;
  onRefreshCatalog: () => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const options = useMemo(() => {
    const out = brands.slice();
    if (value && !out.some((brand) => brand.id === value)) {
      out.push({ id: value, name: 'Selected brand', is_active: true });
    }
    return out;
  }, [brands, value]);

  async function createBrand() {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const created = await api<Brand>('/brands', { method: 'POST', body: JSON.stringify({ name: trimmed }) });
      await onRefreshCatalog();
      onChange(created.id);
      setName('');
      setAdding(false);
      toast.success('Brand added');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="item-inline-picker">
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          if (event.target.value === '__add_brand__') {
            setAdding(true);
            return;
          }
          onChange(event.target.value);
        }}
      >
        <option value="">Select brand</option>
        {options.map((brand) => (
          <option key={brand.id} value={brand.id}>{brand.name}{!brand.is_active ? ' (inactive)' : ''}</option>
        ))}
        {!disabled && canCreate && <option value="__add_brand__">+ Add new brand</option>}
      </select>
      {adding && (
        <div className="item-inline-prompt" role="group" aria-label="Add new brand inline">
          <input
            value={name}
            maxLength={100}
            aria-label="Inline new brand name"
            placeholder="New brand name"
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void createBrand(); } }}
          />
          <button type="button" className="ghost btn-sm" disabled={busy || !name.trim()} onClick={() => void createBrand()}>
            {busy ? 'Adding…' : 'Add'}
          </button>
          <button type="button" className="ghost btn-sm" disabled={busy} onClick={() => { setAdding(false); setName(''); }}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

function InlineModelSelect({
  value,
  onChange,
  models,
  brandId,
  disabled,
  canCreate = true,
  label,
  onRefreshCatalog,
}: {
  value: string;
  onChange: (value: string) => void;
  models: PhoneModel[];
  brandId: string;
  disabled?: boolean;
  canCreate?: boolean;
  label: string;
  onRefreshCatalog: () => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const options = useMemo(() => {
    const out = models.filter((model) => model.brand_id === brandId || model.id === value);
    if (value && !out.some((model) => model.id === value)) {
      out.push({ id: value, brand_id: brandId, name: 'Selected model', is_active: true });
    }
    return out;
  }, [models, brandId, value]);

  async function createModel() {
    const trimmed = name.trim();
    if (!brandId || !trimmed || busy) return;
    setBusy(true);
    try {
      const created = await api<PhoneModel>('/phone-models', {
        method: 'POST',
        body: JSON.stringify({ brand_id: brandId, name: trimmed }),
      });
      await onRefreshCatalog();
      onChange(created.id);
      setName('');
      setAdding(false);
      toast.success('Phone model added');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const selectDisabled = disabled || !brandId;
  return (
    <div className="item-inline-picker">
      <select
        aria-label={label}
        value={value}
        disabled={selectDisabled}
        onChange={(event) => {
          if (event.target.value === '__add_model__') {
            setAdding(true);
            return;
          }
          onChange(event.target.value);
        }}
      >
        <option value="">{brandId ? 'Select model' : 'Select brand first'}</option>
        {options.map((model) => (
          <option key={model.id} value={model.id}>{model.name}{!model.is_active ? ' (inactive)' : ''}</option>
        ))}
        {!selectDisabled && canCreate && <option value="__add_model__">+ Add new model</option>}
      </select>
      {adding && (
        <div className="item-inline-prompt" role="group" aria-label="Add new model inline">
          <input
            value={name}
            maxLength={100}
            aria-label="Inline new model name"
            placeholder="New model name"
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void createModel(); } }}
          />
          <button type="button" className="ghost btn-sm" disabled={busy || !name.trim()} onClick={() => void createModel()}>
            {busy ? 'Adding…' : 'Add'}
          </button>
          <button type="button" className="ghost btn-sm" disabled={busy} onClick={() => { setAdding(false); setName(''); }}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

function ItemFormModal({
  item,
  defaultKind,
  masters,
  brands,
  phoneModels,
  readOnly,
  canManageCategories = false,
  canManageWarranty = false,
  onClose,
  onSaved,
  onRefreshMasters,
  onRefreshCatalog,
}: {
  item: ItemRow | null;
  defaultKind: ItemKind;
  masters: Masters;
  brands: Brand[];
  phoneModels: PhoneModel[];
  readOnly: boolean;
  canManageCategories?: boolean;
  canManageWarranty?: boolean;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  onRefreshMasters: () => Promise<Masters>;
  onRefreshCatalog: () => Promise<void>;
}) {
  const modal = useModal();
  const [form, setForm] = useState<ItemFormState>(() => buildInitialState(item, defaultKind));
  const [initial] = useState<ItemFormState>(() => buildInitialState(item, defaultKind));
  const [autoNameManual, setAutoNameManual] = useState<boolean>(() => !!(item && item.item_kind === 'REPAIR' && item.description));
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [serverError, setServerError] = useState('');
  const [deactivating, setDeactivating] = useState(false);
  const [reactivating, setReactivating] = useState(false);
  const [nameCheck, setNameCheck] = useState<{ value: string; exists: boolean; checking: boolean }>({ value: '', exists: false, checking: false });
  const nameCheckSeq = useRef(0);
  const [busy, setBusy] = useState(false);
  const [variants, setVariants] = useState<VariantRow[]>([]);
  const [variantsLoading, setVariantsLoading] = useState(false);
  const [variantName, setVariantName] = useState('');
  const [variantValue, setVariantValue] = useState('');
  const [variantBusy, setVariantBusy] = useState(false);
  const [masterModal, setMasterModal] = useState<'category' | 'type' | null>(null);
  const [masterError, setMasterError] = useState('');
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryKind, setNewCategoryKind] = useState<ItemKind>('POS');
  const [newTypeCode, setNewTypeCode] = useState('');
  const [newTypeCodeTouched, setNewTypeCodeTouched] = useState(false);
  const [newTypeAdvancedOpen, setNewTypeAdvancedOpen] = useState(false);
  const [newTypeName, setNewTypeName] = useState('');
  const [newTypeCategoryId, setNewTypeCategoryId] = useState('');
  const [newTypeSerialized, setNewTypeSerialized] = useState(false);
  const [masterBusy, setMasterBusy] = useState(false);
  const masterConfirmRef = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const barcodeRef = useRef<HTMLInputElement>(null);
  const confirmOpenRef = useRef(false);

  const dirty = JSON.stringify(form) !== JSON.stringify(initial) || variantName.trim() !== '' || variantValue.trim() !== '';
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    if (!readOnly) nameRef.current?.focus();
  }, [readOnly]);

  useEffect(() => {
    if (!item) return;
    let live = true;
    setVariantsLoading(true);
    api<VariantRow[]>(`/items/${item.item_id}/variants`)
      .then((rows) => { if (live) setVariants(rows); })
      .catch(() => { if (live) setVariants([]); })
      .finally(() => { if (live) setVariantsLoading(false); });
    return () => { live = false; };
  }, [item]);

  // Debounced duplicate-name probe (also runs on blur). Server 422 remains the final guard.
  useEffect(() => {
    if (readOnly) return;
    const value = form.description.trim();
    if (!value) {
      setNameCheck({ value: '', exists: false, checking: false });
      return;
    }
    if (item && value.toLowerCase() === item.description.trim().toLowerCase()) {
      setNameCheck({ value, exists: false, checking: false });
      return;
    }
    const id = window.setTimeout(() => { void checkName(value); }, 500);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.description, readOnly, item?.item_id]);

  async function checkName(raw: string) {
    const value = raw.trim();
    if (!value || (item && value.toLowerCase() === item.description.trim().toLowerCase())) {
      setNameCheck({ value, exists: false, checking: false });
      return;
    }
    const seq = ++nameCheckSeq.current;
    setNameCheck({ value, exists: false, checking: true });
    try {
      const params = new URLSearchParams({ name: value });
      if (item) params.set('exclude_id', item.item_id);
      const result = await api<{ exists: boolean }>(`/items/check-name?${params.toString()}`);
      if (seq !== nameCheckSeq.current) return;
      setNameCheck({ value, exists: !!result.exists, checking: false });
    } catch {
      if (seq === nameCheckSeq.current) setNameCheck({ value, exists: false, checking: false });
    }
  }

  async function requestClose() {
    if (busyRef.current || confirmOpenRef.current) return;
    if (dirtyRef.current) {
      confirmOpenRef.current = true;
      try {
        const discard = await modal.confirm({
          title: 'Discard changes?',
          message: 'You have unsaved changes. Close this form and lose them?',
          confirmText: 'Discard',
          cancelText: 'Keep editing',
        });
        if (!discard) return;
      } finally {
        confirmOpenRef.current = false;
      }
    }
    onClose();
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (masterModal) { void requestCloseMaster(); return; }
      void requestClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // G3 — warn before the whole app window is closed with unsaved edits.
  useEffect(() => {
    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (!dirtyRef.current || busyRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // Keep the page behind the modal from scrolling (mobile / small laptops).
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);

  function patch<K extends keyof ItemFormState>(key: K, value: ItemFormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function incompatibleKindFields(kind: ItemKind, prev: ItemFormState): string[] {
    const data: string[] = [];
    if (kind !== 'POS') {
      if (kind === 'CONSUMABLE' && prev.master_sale_price.trim()) data.push('sale price');
      if (prev.brand.trim()) data.push('brand');
      if (prev.model.trim()) data.push('model');
      if (prev.compatible_models.trim()) data.push('compatible models');
      if (prev.barcode.trim()) data.push('barcode');
      if (prev.low_stock_threshold.trim() && prev.low_stock_threshold !== String(DEFAULT_LOW_STOCK)) {
        data.push('low stock alert');
      }
    }
    if (kind !== 'REPAIR') {
      if (prev.compatibility_mode) data.push('compatibility mode');
      if (prev.compat_brand_id || prev.compat_model_id) data.push('brand/model compatibility');
      if (prev.item_compatibility.length) data.push('compatibility rows');
    }
    const selectedCategory = masters.categories.find((category) => category.id === prev.category_id);
    if (prev.category_id && !categoryKindCompatible(selectedCategory, kind)) {
      data.push('category');
    }
    return data;
  }

  function applyItemKind(kind: ItemKind): void {
    setForm((prev) => {
      const selectedCategory = masters.categories.find((category) => category.id === prev.category_id);
      const keepCategory = categoryKindCompatible(selectedCategory, kind);
      const next: ItemFormState = {
        ...prev,
        item_kind: kind,
        category_id: keepCategory ? prev.category_id : '',
        item_type_id: keepCategory ? prev.item_type_id : '',
        tracking_method: kind === 'CONSUMABLE'
          ? 'QUANTITY_FIFO'
          : kind === 'REPAIR' && prev.tracking_method === 'IMEI'
            ? 'QUANTITY_FIFO'
            : kind === 'POS' && prev.tracking_method === 'QUANTITY_FIFO'
              ? prev.tracking_method
              : prev.tracking_method,
      };
      if (kind !== 'POS') {
        if (kind === 'CONSUMABLE') next.master_sale_price = '';
        next.brand = '';
        next.model = '';
        next.compatible_models = '';
        next.barcode = '';
      }
      if (kind !== 'REPAIR') {
        next.compatibility_mode = '';
        next.compat_brand_id = '';
        next.compat_model_id = '';
        next.item_compatibility = [];
      }
      if (kind === 'REPAIR' && prev.item_kind !== 'REPAIR' && !next.compatibility_mode) {
        next.item_compatibility = [];
      }
      return next;
    });
  }

  async function changeItemKind(kind: ItemKind) {
    if (kind === form.item_kind) return;
    if (incompatibleKindFields(kind, form).length > 0) {
      const confirmed = await modal.confirm({
        title: 'Switch item kind?',
        message: 'Switching item kind will clear incompatible fields. Continue?',
        confirmText: 'Continue',
        cancelText: 'Cancel',
      });
      if (!confirmed) return;
    }
    applyItemKind(kind);
  }

  const itemHasMovements = !!item?.has_stock_movements;
  const trackingChanged = !!item && form.tracking_method !== normalizeTrackingMethod(item.tracking_method);
  const trackingOptions = trackingOptionsForKind(form.item_kind);

  function markTouched(field: string) {
    setTouched((prev) => ({ ...prev, [field]: true }));
  }

  const priceValue = form.master_sale_price.trim();
  const priceNumber = Number(priceValue);
  const compatibilityRequired = form.item_kind === 'REPAIR'
    && (item === null || item.compatibility_mode !== null || form.compatibility_mode !== '');
  const compatibilityError = (() => {
    if (!compatibilityRequired) return null;
    if (!form.compatibility_mode) return 'Compatibility mode is required';
    if (form.compatibility_mode === 'MODEL_SPECIFIC') {
      if (!form.compat_brand_id) return 'Brand is required for Model Specific';
      if (!form.compat_model_id) return 'Model is required for Model Specific';
    }
    if (form.compatibility_mode === 'MULTIPLE_MODELS') {
      if (form.item_compatibility.length === 0
        || form.item_compatibility.some((pair) => !pair.brand_id || !pair.model_id)) {
        return 'Add at least one complete brand and model compatibility pair';
      }
    }
    return null;
  })();
  const errors = {
    description: !(form.item_kind === 'REPAIR' ? (form.description.trim() || form.quality_description.trim()) : form.description.trim())
      ? (form.item_kind === 'REPAIR' ? 'Item name or Description / Quality is required' : 'Item name is required')
      : form.description.trim().length > 255
        ? 'Maximum 255 characters'
        : null,
    category_id: form.category_id ? null : 'Category is required',
    master_sale_price: form.item_kind === 'CONSUMABLE'
      ? null
      : form.item_kind === 'REPAIR'
        ? (!priceValue
          ? null
          : !Number.isFinite(priceNumber)
            ? 'Enter a valid amount'
            : priceNumber < 0
              ? 'Price cannot be negative'
              : priceNumber > 999999999.99
                ? 'Amount is too large'
                : null)
        : !priceValue
          ? 'Sale price is required'
          : !Number.isFinite(priceNumber)
            ? 'Enter a valid amount'
            : priceNumber < 0
              ? 'Price cannot be negative'
              : priceNumber > 999999999.99
                ? 'Amount is too large'
                : null,
    barcode: form.item_kind === 'POS' && form.barcode.trim().length > 100 ? 'Maximum 100 characters' : null,
    low_stock_threshold: form.item_kind !== 'POS'
      ? null
      : !form.low_stock_threshold.trim()
        ? 'Low stock alert is required'
        : !/^\d+$/.test(form.low_stock_threshold.trim())
          ? 'Enter a whole number'
          : Number(form.low_stock_threshold) > 1000000
            ? 'Threshold is too large'
            : null,
    warranty:
      (form.warranty_type === 'DAYS' || form.warranty_type === 'MONTHS') && !form.duration_value.trim()
        ? 'Warranty duration is required'
        : (form.warranty_type === 'DAYS' || form.warranty_type === 'MONTHS') && Number(form.duration_value) < 1
          ? 'Duration must be at least 1'
          : form.warranty_type === 'CUSTOM' && !form.custom_rule.trim()
            ? 'Custom warranty rule is required'
            : null,
    compatibility: compatibilityError,
  };
  const nameExists = nameCheck.exists && nameCheck.value === form.description.trim();
  const canSave = !readOnly && !nameExists && Object.values(errors).every((value) => !value) && !busy;
  const showError = (field: keyof typeof errors) => !!errors[field] && (touched[field] || submitAttempted);
  const serverDuplicateError = serverError && /name already exists/i.test(serverError) ? 'Item with this name already exists' : '';
  const duplicateNameError = nameExists ? 'Item with this name already exists' : serverDuplicateError;
  const categoryOptions = useMemo(() => {
    const options = masters.categories.filter((category) => categoryKindCompatible(category, form.item_kind));
    if (form.category_id && !options.some((category) => category.id === form.category_id)) {
      const selected = masters.categories.find((category) => category.id === form.category_id);
      options.push(selected
        ? { ...selected, name: `${selected.name} (${selected.category_kind ?? 'legacy'} category)` }
        : { id: form.category_id, name: 'Inactive category', parent_id: null });
    }
    return options;
  }, [masters.categories, form.category_id, form.item_kind]);
  const itemTypeOptions = useMemo(() => {
    const options = masters.item_types.filter((type) =>
      !type.category_id
      || type.category_id === form.category_id
      || type.id === form.item_type_id,
    );
    if (form.item_type_id && !options.some((type) => type.id === form.item_type_id)) {
      options.push({ id: form.item_type_id, code: 'INACTIVE', name: 'Inactive item type', is_serialized: false, category_id: null });
    }
    return options;
  }, [masters.item_types, form.item_type_id, form.category_id]);
  const categoryName = categoryOptions.find((category) => category.id === form.category_id)?.name ?? 'No category';
  const itemTypeName = itemTypeOptions.find((type) => type.id === form.item_type_id)?.name ?? 'No item type';

  // Chunk 13b-2 / 16i — auto-generate canonical UPPERCASE name for REPAIR items.
  const repairAutoName = useMemo(() => {
    if (form.item_kind !== 'REPAIR') return '';
    const rawCategoryName = masters.categories.find((category) => category.id === form.category_id)?.name ?? '';
    const quality = form.quality_description.trim();
    const parts: string[] = [];
    if (form.compatibility_mode === 'MODEL_SPECIFIC') {
      const brandName = brands.find((brand) => brand.id === form.compat_brand_id)?.name ?? '';
      const modelName = phoneModels.find((model) => model.id === form.compat_model_id)?.name ?? '';
      parts.push(brandName, modelName, rawCategoryName, quality);
    } else if (form.compatibility_mode === 'MULTIPLE_MODELS') {
      const primary = form.item_compatibility[0];
      const brandName = primary ? (brands.find((brand) => brand.id === primary.brand_id)?.name ?? '') : '';
      const modelName = primary ? (phoneModels.find((model) => model.id === primary.model_id)?.name ?? '') : '';
      parts.push(brandName, modelName, rawCategoryName, quality);
    } else if (form.compatibility_mode === 'PART_CONNECTOR_BASED' || form.compatibility_mode === 'UNIVERSAL') {
      parts.push(rawCategoryName, quality);
    } else {
      parts.push(rawCategoryName, quality);
    }
    return parts.filter((part) => part.trim() !== '').join(' ').replace(/\s+/g, ' ').trim().toUpperCase();
  }, [
    form.item_kind,
    form.category_id,
    form.quality_description,
    form.compatibility_mode,
    form.compat_brand_id,
    form.compat_model_id,
    form.item_compatibility,
    masters.categories,
    brands,
    phoneModels,
  ]);
  const repairNamePreview = repairAutoName;

  useEffect(() => {
    if (form.item_kind !== 'REPAIR' || autoNameManual || readOnly) return;
    setForm((prev) => (prev.description === repairAutoName ? prev : { ...prev, description: repairAutoName }));
  }, [form.item_kind, autoNameManual, readOnly, repairAutoName]);

  const descriptionLabel = form.item_kind === 'REPAIR'
    ? 'Item Name *'
    : form.item_kind === 'CONSUMABLE'
      ? 'Item name / Description *'
      : 'Item name *';
  const descriptionPlaceholder = form.item_kind === 'REPAIR'
    ? 'Auto-generated from brand, model, category & quality'
    : form.item_kind === 'CONSUMABLE'
      ? 'e.g. Soldering flux'
      : 'e.g. iPhone 13 128GB — Midnight';

  function patchCategory(value: string) {
    setForm((prev) => {
      const stillValid = !prev.item_type_id || masters.item_types.some((type) =>
        type.id === prev.item_type_id && (!type.category_id || type.category_id === value),
      );
      return { ...prev, category_id: value, item_type_id: stillValid ? prev.item_type_id : '' };
    });
  }

  function patchCompatibilityMode(value: CompatibilityMode | '') {
    setForm((prev) => ({
      ...prev,
      compatibility_mode: value,
      compat_brand_id: value === 'MODEL_SPECIFIC' ? prev.compat_brand_id : '',
      compat_model_id: value === 'MODEL_SPECIFIC' ? prev.compat_model_id : '',
      item_compatibility: value === 'MULTIPLE_MODELS'
        ? (prev.compatibility_mode === 'MULTIPLE_MODELS' && prev.item_compatibility.length
          ? prev.item_compatibility
          : [{ brand_id: '', model_id: '' }])
        : [],
    }));
  }

  function updateCompatibilityPair(index: number, next: Partial<CompatibilityPair>) {
    setForm((prev) => ({
      ...prev,
      item_compatibility: prev.item_compatibility.map((pair, pairIndex) => (
        pairIndex === index ? { ...pair, ...next } : pair
      )),
    }));
  }

  async function save() {
    setSubmitAttempted(true);
    setTouched({
      description: true, category_id: true,
      master_sale_price: true, barcode: true, warranty: true, low_stock_threshold: true,
      compatibility: true,
    });
    if (!canSave) {
      toast.error('Please fix the highlighted fields');
      return;
    }

    const compatibilityPayload = form.item_kind === 'REPAIR'
      ? {
          compatibility_mode: form.compatibility_mode || null,
          brand_id: form.compatibility_mode === 'MODEL_SPECIFIC' ? (form.compat_brand_id || null) : null,
          model_id: form.compatibility_mode === 'MODEL_SPECIFIC' ? (form.compat_model_id || null) : null,
          item_compatibility: form.compatibility_mode === 'MULTIPLE_MODELS'
            ? form.item_compatibility.map((pair, idx) => ({
                brand_id: pair.brand_id,
                model_id: pair.model_id,
                is_primary: idx === 0,
              }))
            : [],
        }
      : { compatibility_mode: null, brand_id: null, model_id: null, item_compatibility: [] };

    let adminOverride: { admin_override?: boolean; override_reason?: string } = {};
    if (item && trackingChanged && itemHasMovements) {
      const reason = await modal.prompt({
        title: 'Change tracking method?',
        message: 'This item already has stock movements. Enter the reason for changing its tracking method.',
        placeholder: 'Override reason',
        confirmText: 'Continue',
      });
      if (!reason || !reason.trim()) {
        toast.error('An override reason is required');
        return;
      }
      const password = await modal.prompt({
        title: 'Admin re-authentication',
        message: 'Enter your admin password to confirm the tracking method change',
        placeholder: 'Password',
        type: 'password',
        confirmText: 'Confirm',
      });
      if (!password) return;
      adminOverride = { admin_override: true, override_reason: reason.trim() };
    }

    const effectiveDescription = form.item_kind === 'REPAIR'
      ? (form.description.trim() || repairAutoName || form.quality_description.trim())
      : form.description.trim();
    const payload = {
      description: effectiveDescription,
      quality_description: form.item_kind === 'REPAIR' ? (form.quality_description.trim() || null) : null,
      category_id: form.category_id,
      item_type_id: form.item_kind === 'REPAIR' ? null : (form.item_type_id || null),
      item_kind: form.item_kind,
      tracking_method: form.tracking_method,
      ...adminOverride,
      brand: form.item_kind === 'POS' ? form.brand.trim() || null : null,
      model: form.item_kind === 'POS' ? form.model.trim() || null : null,
      compatible_models: form.item_kind === 'POS' ? form.compatible_models.trim() || null : null,
      ...compatibilityPayload,
      master_sale_price: form.item_kind === 'CONSUMABLE'
        ? null
        : priceValue === ''
          ? null
          : (priceValue.endsWith('.') ? priceValue.slice(0, -1) : priceValue),
      low_stock_threshold: Number(form.low_stock_threshold),
      version: item?.version,
    };

    setBusy(true);
    setServerError('');
    let itemId = item?.item_id ?? '';
    let saved = false;
    try {
      if (item) {
        await api(`/items/${item.item_id}`, { method: 'PUT', body: JSON.stringify(payload) });
        itemId = item.item_id;
      } else {
        const created = await api<{ item_id: string; item_code: string }>('/items', {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            version: undefined,
            barcode: form.item_kind === 'POS' ? (form.barcode.trim() || null) : null,
          }),
        });
        itemId = created.item_id;
      }
      saved = true;

      if (canManageWarranty) {
        try {
          await api(`/items/${itemId}/warranty-default`, {
            method: 'PUT',
            body: JSON.stringify({
              warranty_type: form.warranty_type,
              duration_value: form.duration_value.trim() ? Number(form.duration_value) : null,
              custom_rule: form.custom_rule.trim() || null,
            }),
          });
        } catch (warrantyErr) {
          toast.error(`Item saved, but the warranty default failed: ${(warrantyErr as Error).message}`);
          await onSaved();
          onClose();
          return;
        }
      }

      if (item && form.barcode.trim()) {
        await api(`/items/${itemId}/barcodes`, {
          method: 'POST',
          body: JSON.stringify({ barcode: form.barcode.trim(), is_primary: item.barcodes.length === 0 }),
        });
      }

      toast.success(item ? 'Item updated' : 'Item created');
      await onSaved();
      onClose();
    } catch (err) {
      if (saved) {
        toast.error(`Item saved, but a follow-up step failed: ${(err as Error).message}`);
        await onSaved();
        onClose();
        return;
      }
      setServerError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function deactivate() {
    if (!item || deactivating || busy) return;
    const confirmed = await modal.confirm({
      title: 'Deactivate item?',
      message: 'The item will be hidden from POS and the item list. Sales, purchases and repair history are preserved.',
      confirmText: 'Deactivate item',
      cancelText: 'Keep item',
    });
    if (!confirmed) return;
    setDeactivating(true);
    try {
      await api(`/items/${item.item_id}`, { method: 'DELETE' });
      toast.success('Item deactivated');
      await onSaved();
      onClose();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setDeactivating(false);
    }
  }

  async function reactivate() {
    if (!item || reactivating || busy) return;
    const confirmed = await modal.confirm({
      title: 'Reactivate item?',
      message: 'The item will return to the item list and POS. Stock and sales history are unchanged.',
      confirmText: 'Reactivate item',
      cancelText: 'Keep inactive',
    });
    if (!confirmed) return;
    setReactivating(true);
    try {
      await api(`/items/${item.item_id}/reactivate`, { method: 'POST' });
      toast.success('Item reactivated');
      await onSaved();
      onClose();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setReactivating(false);
    }
  }

  async function addVariant() {    if (!item || !variantName.trim() || !variantValue.trim() || variantBusy) return;
    setVariantBusy(true);
    try {
      const created = await api<VariantRow>(`/items/${item.item_id}/variants`, {
        method: 'POST',
        body: JSON.stringify({ name: variantName.trim(), value: variantValue.trim() }),
      });
      setVariants((prev) => prev.concat(created));
      setVariantName('');
      setVariantValue('');
      toast.success('Variant added');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setVariantBusy(false);
    }
  }

  function openMaster(kind: 'category' | 'type') {
    setMasterModal(kind);
    setMasterError('');
    if (kind === 'category') {
      setNewCategoryName('');
      setNewCategoryKind(form.item_kind);
    } else {
      setNewTypeCode('');
      setNewTypeCodeTouched(false);
      setNewTypeAdvancedOpen(false);
      setNewTypeName('');
      setNewTypeCategoryId(form.category_id || '');
      setNewTypeSerialized(false);
    }
  }

  function closeMaster() {
    if (masterBusy) return;
    setMasterModal(null);
    setMasterError('');
    setNewCategoryName('');
    setNewCategoryKind('POS');
    setNewTypeCode('');
    setNewTypeCodeTouched(false);
    setNewTypeAdvancedOpen(false);
    setNewTypeName('');
    setNewTypeCategoryId('');
    setNewTypeSerialized(false);
  }

  async function requestCloseMaster() {
    if (masterBusy || masterConfirmRef.current) return;
    const hasInput = masterModal === 'category'
      ? newCategoryName.trim() !== ''
      : newTypeName.trim() !== '' || newTypeCode.trim() !== '';
    if (hasInput) {
      masterConfirmRef.current = true;
      try {
        const discard = await modal.confirm({
          title: 'Discard this entry?',
          message: 'The new category/type text will be lost.',
          confirmText: 'Discard',
          cancelText: 'Keep editing',
        });
        if (!discard) return;
      } finally {
        masterConfirmRef.current = false;
      }
    }
    closeMaster();
  }

  async function createCategoryInline() {
    const name = newCategoryName.trim();
    if (!name) { setMasterError('Category name is required.'); return; }
    if (masterBusy) return;
    setMasterBusy(true);
    setMasterError('');
    try {
      const created = await api<{ id: string; name: string }>('/items/categories', {
        method: 'POST',
        body: JSON.stringify({ name, category_kind: newCategoryKind }),
      });
      await onRefreshMasters();
      patch('category_id', created.id);
      setNewCategoryName('');
      setMasterModal(null);
      toast.success('Category added');
    } catch (err) {
      setMasterError((err as Error).message);
    } finally {
      setMasterBusy(false);
    }
  }

  async function createTypeInline() {
    const name = newTypeName.trim();
    const typedCode = newTypeCode.trim().replace(/\s+/g, '_');
    const code = (typedCode || typeCodeFromName(name)).slice(0, 50);
    if (!name) { setMasterError('Item type name is required.'); return; }
    if (!code) { setMasterError('Enter an item type code or a name that can generate one.'); return; }
    if (!newTypeCategoryId) { setMasterError('Category is required for an item type.'); return; }
    if (masterBusy) return;
    setMasterBusy(true);
    setMasterError('');
    try {
      const created = await api<{ id: string }>('/items/item-types', {
        method: 'POST',
        body: JSON.stringify({ code, name, is_serialized: newTypeSerialized, category_id: newTypeCategoryId }),
      });
      await onRefreshMasters();
      patch('item_type_id', created.id);
      setNewTypeCode('');
      setNewTypeCodeTouched(false);
      setNewTypeAdvancedOpen(false);
      setNewTypeName('');
      setNewTypeCategoryId('');
      setNewTypeSerialized(false);
      setMasterModal(null);
      toast.success('Item type added');
    } catch (err) {
      setMasterError((err as Error).message);
    } finally {
      setMasterBusy(false);
    }
  }

  return (
    <>
    <Modal
      role="presentation"
      ariaModal={false}
      onBackdropClick={() => { void requestClose(); }}
    >
      <div className="modal-card item-modal" role="dialog" aria-modal="true" aria-labelledby="item-modal-title" onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <h3 id="item-modal-title">
            {readOnly ? `Item: ${item?.description ?? ''}` : item ? `Edit Item: ${item.description}` : <><Icon name="plus" size={16} /> Add New Item</>}
          </h3>
          <button type="button" className="modal-close" onClick={() => void requestClose()} aria-label="Close" disabled={busy}><Icon name="close-x" size={18} /></button>
        </div>

        <div className="modal-body item-modal-body">
          {serverError && !serverDuplicateError && (
            <div className="modal-error-banner" role="alert">
              <div className="modal-error-banner-title"><Icon name="warning-triangle" size={16} /> Could not save item</div>
              <div>{serverError}</div>
              <button type="button" className="ghost item-error-retry" onClick={() => void save()} disabled={busy}>
                Retry save
              </button>
            </div>
          )}

          <div className="item-form-grid">
            <div className="item-form-col">
              <div className="item-field">
                <label>Item kind</label>
                <div className="button-row" role="group" aria-label="Item kind">
                  <button
                    type="button"
                    className={form.item_kind === 'POS' ? '' : 'ghost'}
                    aria-pressed={form.item_kind === 'POS'}
                    disabled={readOnly}
                    onClick={() => void changeItemKind('POS')}
                  >POS Item</button>
                  <button
                    type="button"
                    className={form.item_kind === 'REPAIR' ? '' : 'ghost'}
                    aria-pressed={form.item_kind === 'REPAIR'}
                    disabled={readOnly}
                    onClick={() => void changeItemKind('REPAIR')}
                  >Repair Item</button>
                  <button
                    type="button"
                    className={form.item_kind === 'CONSUMABLE' ? '' : 'ghost'}
                    aria-pressed={form.item_kind === 'CONSUMABLE'}
                    disabled={readOnly}
                    onClick={() => void changeItemKind('CONSUMABLE')}
                  >Consumable</button>
                </div>
                <small className="item-hint">POS items appear in the sales search; Repair items appear when adding repair parts; Consumables are shop supplies used during repairs and are not sold.</small>
              </div>

              <div className="item-field">
                <div className="item-label-row">
                  <label htmlFor="item-name">{descriptionLabel} {form.description.trim() && !errors.description && !showError('description') && !duplicateNameError && <span className="field-ok"><Icon name="check" size={14} /></span>}</label>
                  {form.item_kind === 'REPAIR' && !readOnly && (
                    <button
                      type="button"
                      className="ghost btn-sm"
                      onClick={() => {
                        setAutoNameManual(false);
                        patch('description', repairAutoName);
                      }}
                    >
                      Auto regenerate
                    </button>
                  )}
                </div>
                <input
                  id="item-name"
                  ref={nameRef}
                  value={form.description}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (form.item_kind === 'REPAIR') setAutoNameManual(true);
                    patch('description', value);
                    if (serverError) setServerError('');
                    if (nameCheck.exists || nameCheck.checking) {
                      nameCheckSeq.current += 1;
                      setNameCheck({ value: value.trim(), exists: false, checking: false });
                    }
                  }}
                  onBlur={() => { markTouched('description'); void checkName(form.description); }}
                  maxLength={255}
                  disabled={readOnly}
                  placeholder={descriptionPlaceholder}
                  className={showError('description') || duplicateNameError ? 'input-error' : ''}
                  aria-invalid={showError('description') || !!duplicateNameError || undefined}
                  aria-describedby={showError('description') || duplicateNameError ? 'item-name-error' : undefined}
                />
                {form.description.length >= 204 && <small className="item-counter">{form.description.length}/255</small>}
                {form.item_kind === 'REPAIR' && (
                  <small className="item-hint" data-testid="repair-name-preview">
                    {autoNameManual ? 'Custom name (auto suggestion: ' : 'Auto name preview: '}
                    <b>{repairNamePreview || 'Select category / brand / model & enter quality'}</b>
                    {autoNameManual ? ')' : ''}
                  </small>
                )}
                {showError('description') && <span className="item-field-error" id="item-name-error">{errors.description}</span>}
                {!showError('description') && duplicateNameError && <span className="item-field-error" id="item-name-error">{duplicateNameError}</span>}
              </div>

              <div className={form.item_kind === 'REPAIR' ? '' : 'item-form-row'}>
                <div className="item-field">
                  <div className="item-label-row">
                    <label htmlFor="item-category">Category *</label>
                    {!readOnly && canManageCategories && <button type="button" className="ghost" onClick={() => openMaster('category')}>+ New</button>}
                  </div>
                  <select
                    id="item-category"
                    value={form.category_id}
                    onChange={(event) => patchCategory(event.target.value)}
                    onBlur={() => markTouched('category_id')}
                    disabled={readOnly}
                    className={showError('category_id') ? 'input-error' : ''}
                    aria-invalid={showError('category_id') || undefined}
                    aria-describedby={showError('category_id') ? 'item-category-error' : undefined}
                  >
                    <option value="">Select category</option>
                    {categoryOptions.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                  </select>
                  <small className="item-hint">
                    {form.item_kind === 'POS'
                      ? 'POS categories only.'
                      : form.item_kind === 'REPAIR'
                        ? 'Repair & legacy categories. Add or reassign kinds in Manage Categories & Types.'
                        : 'Consumable & legacy categories. Add or reassign kinds in Manage Categories & Types.'}
                  </small>
                  {showError('category_id') && <span className="item-field-error" id="item-category-error">{errors.category_id}</span>}
                </div>

                {form.item_kind !== 'REPAIR' && (
                  <div className="item-field">
                    <div className="item-label-row">
                      <label htmlFor="item-type">Item type <span className="muted">(optional)</span></label>
                      {!readOnly && canManageCategories && <button type="button" className="ghost" onClick={() => openMaster('type')}>+ New</button>}
                    </div>
                    <select
                      id="item-type"
                      value={form.item_type_id}
                      onChange={(event) => patch('item_type_id', event.target.value)}
                      onBlur={() => markTouched('item_type_id')}
                      disabled={readOnly}
                    >
                      <option value="">No item type</option>
                      {itemTypeOptions.map((type) => (
                        <option key={type.id} value={type.id}>
                          {type.name}
                          {!type.category_id ? ' · Legacy (Uncategorized)' : ''}
                          {type.is_serialized ? ' · IMEI' : ''}
                        </option>
                      ))}
                    </select>
                    <small className="item-hint">Filtered by the selected category. Legacy uncategorized types stay available. Leave blank if no type applies.</small>
                  </div>
                )}
              </div>

              {form.item_kind === 'REPAIR' && (
                <>
                  <div className="item-field">
                    <label htmlFor="item-compat-mode">
                      Compatibility Mode {compatibilityRequired ? '*' : <span className="muted">(legacy — optional)</span>}
                    </label>
                    <select
                      id="item-compat-mode"
                      value={form.compatibility_mode}
                      onChange={(event) => patchCompatibilityMode(event.target.value as CompatibilityMode | '')}
                      onBlur={() => markTouched('compatibility')}
                      disabled={readOnly}
                      aria-invalid={showError('compatibility') || undefined}
                    >
                      <option value="">{item && item.compatibility_mode === null ? 'Legacy (not set)' : 'Select compatibility mode'}</option>
                      <option value="MODEL_SPECIFIC">Model Specific (one brand + model)</option>
                      <option value="MULTIPLE_MODELS">Multiple Models (compatible list)</option>
                      <option value="PART_CONNECTOR_BASED">Part / Connector Based</option>
                      <option value="UNIVERSAL">Universal</option>
                    </select>

                    {form.compatibility_mode === 'MODEL_SPECIFIC' && (
                      <div className="item-form-row">
                        <div className="item-field">
                          <label>Brand *</label>
                          <InlineBrandSelect
                            label="Compatibility brand"
                            value={form.compat_brand_id}
                            brands={brands}
                            disabled={readOnly}
                            canCreate={canManageCategories}
                            onRefreshCatalog={onRefreshCatalog}
                            onChange={(value) => setForm((prev) => ({ ...prev, compat_brand_id: value, compat_model_id: '' }))}
                          />
                        </div>
                        <div className="item-field">
                          <label>Model *</label>
                          <InlineModelSelect
                            label="Compatible model"
                            value={form.compat_model_id}
                            models={phoneModels}
                            brandId={form.compat_brand_id}
                            disabled={readOnly}
                            canCreate={canManageCategories}
                            onRefreshCatalog={onRefreshCatalog}
                            onChange={(value) => patch('compat_model_id', value)}
                          />
                        </div>
                      </div>
                    )}

                    {form.compatibility_mode === 'MULTIPLE_MODELS' && (
                      <>
                        {form.item_compatibility.map((pair, index) => (
                          <div className="item-form-row" key={index} style={{ alignItems: 'flex-end' }}>
                            <div className="item-field">
                              <label>
                                Brand *{' '}
                                {index === 0 && (
                                  <span className="status-badge status-info" data-testid="primary-compat-badge">Primary</span>
                                )}
                              </label>
                              <InlineBrandSelect
                                label={`Compatibility brand ${index + 1}`}
                                value={pair.brand_id}
                                brands={brands}
                                disabled={readOnly}
                                canCreate={canManageCategories}
                                onRefreshCatalog={onRefreshCatalog}
                                onChange={(value) => updateCompatibilityPair(index, { brand_id: value, model_id: '' })}
                              />
                            </div>
                            <div className="item-field">
                              <label>Model *</label>
                              <InlineModelSelect
                                label={`Compatible model ${index + 1}`}
                                value={pair.model_id}
                                models={phoneModels}
                                brandId={pair.brand_id}
                                disabled={readOnly}
                                canCreate={canManageCategories}
                                onRefreshCatalog={onRefreshCatalog}
                                onChange={(value) => updateCompatibilityPair(index, { model_id: value })}
                              />
                            </div>
                            {!readOnly && (
                              <button
                                type="button"
                                className="ghost btn-sm"
                                onClick={() => setForm((prev) => ({
                                  ...prev,
                                  item_compatibility: prev.item_compatibility
                                    .filter((_, pairIndex) => pairIndex !== index)
                                    .map((p, idx) => ({ ...p, is_primary: idx === 0 })),
                                }))}
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        ))}
                        {!readOnly && (
                          <button
                            type="button"
                            className="ghost btn-sm"
                            onClick={() => setForm((prev) => ({
                              ...prev,
                              item_compatibility: prev.item_compatibility.concat({
                                brand_id: '',
                                model_id: '',
                                is_primary: prev.item_compatibility.length === 0,
                              }),
                            }))}
                          >
                            + Add pair
                          </button>
                        )}
                        <small className="item-hint">First pair is marked Primary and is used in the auto-generated Item Name. Removing the primary pair promotes the next one.</small>
                      </>
                    )}

                    {(form.compatibility_mode === 'PART_CONNECTOR_BASED' || form.compatibility_mode === 'UNIVERSAL') && (
                      <small className="item-hint">
                        {form.compatibility_mode === 'PART_CONNECTOR_BASED'
                          ? 'Part identifier goes in Description / Quality. '
                          : 'Universal — works with any compatible phone. '}
                        No brand or model is needed. Item Name is generated from Category + Description / Quality (for example &quot;CHARGING PIN X088 OPEN MOUTH&quot;).
                      </small>
                    )}
                    {showError('compatibility') && <span className="item-field-error" id="item-compat-error">{errors.compatibility}</span>}
                  </div>

                  <div className="item-field">
                    <label htmlFor="item-quality-desc">Description / Quality</label>
                    <input
                      id="item-quality-desc"
                      value={form.quality_description}
                      onChange={(event) => {
                        patch('quality_description', event.target.value);
                        if (serverError) setServerError('');
                      }}
                      maxLength={255}
                      disabled={readOnly}
                      placeholder="e.g. COTEL, Sunlong, or X088 Open Mouth"
                    />
                    <small className="item-hint">Feeds the auto-generated uppercase Item Name above.</small>
                  </div>
                </>
              )}

              <div className="item-field">
                <label htmlFor="item-tracking-method">Tracking Method</label>
                <select
                  id="item-tracking-method"
                  value={form.tracking_method}
                  onChange={(event) => patch('tracking_method', event.target.value as TrackingMethod)}
                  disabled={readOnly || form.item_kind === 'CONSUMABLE'}
                  aria-describedby="item-tracking-method-hint"
                >
                  {trackingOptions.map((method) => (
                    <option key={method} value={method}>
                      {method === 'QUANTITY_FIFO'
                        ? 'Quantity / FIFO'
                        : method === 'INDIVIDUAL_UNIT'
                          ? 'Individual Unit'
                          : 'IMEI / Serial'}
                    </option>
                  ))}
                </select>
                <small className="item-hint" id="item-tracking-method-hint">
                  {form.item_kind === 'CONSUMABLE'
                    ? 'Consumables are always tracked by Quantity / FIFO only (no per-unit codes or IMEI).'
                    : TRACKING_METHOD_HELP[form.tracking_method]}
                </small>
                {itemHasMovements && readOnly && (
                  <small className="item-hint">Cannot change tracking method after stock exists</small>
                )}
                {itemHasMovements && !readOnly && trackingChanged && (
                  <small className="item-hint">Changing tracking method on an item with stock requires admin override confirmation on save.</small>
                )}
              </div>

              {form.item_kind === 'POS' && (
                <>
              <div className="item-form-row">
                <div className="item-field">
                  <label htmlFor="item-price">Sale price (Rs.) *</label>
                  <div className={`item-input-prefix${showError('master_sale_price') ? ' input-error' : ''}`}>
                    <span>Rs.</span>
                    <input
                      id="item-price"
                      {...moneyInputProps(form.master_sale_price, (value) => patch('master_sale_price', value))}
                      onBlur={() => markTouched('master_sale_price')}
                      disabled={readOnly}
                      placeholder="0.00"
                      aria-invalid={showError('master_sale_price') || undefined}
                      aria-describedby={showError('master_sale_price') ? 'item-price-error' : undefined}
                    />
                  </div>
                  {showError('master_sale_price') && <span className="item-field-error" id="item-price-error">{errors.master_sale_price}</span>}
                </div>

                <div className="item-field">
                  <label htmlFor="item-barcode">Barcode {item ? '(add another)' : ''}</label>
                  <div className="item-barcode-row">
                    <input
                      id="item-barcode"
                      ref={barcodeRef}
                      value={form.barcode}
                      onChange={(event) => patch('barcode', event.target.value)}
                      onBlur={() => markTouched('barcode')}
                      maxLength={100}
                      disabled={readOnly}
                      placeholder="Scan or type barcode"
                      className={showError('barcode') ? 'input-error' : ''}
                      aria-invalid={showError('barcode') || undefined}
                      aria-describedby={showError('barcode') ? 'item-barcode-error' : undefined}
                    />
                    <button
                      type="button"
                      className="ghost item-scan-btn"
                      onClick={() => barcodeRef.current?.focus()}
                      disabled={readOnly}
                      title="USB barcode scanners type into this field. Dedicated scanner support arrives in Chunk 23."
                    >
                      Scan
                    </button>
                  </div>
                  {showError('barcode') && <span className="item-field-error" id="item-barcode-error">{errors.barcode}</span>}
                  {item && item.barcodes.length > 0 && (
                    <small className="item-hint">On file: {item.barcodes.join(', ')}</small>
                  )}
                </div>
              </div>

              <div className="item-form-row">
                <div className="item-field">
                  <label htmlFor="item-low-stock">Low stock alert (units)</label>
                  <input
                    id="item-low-stock"
                    type="text"
                    inputMode="numeric"
                    value={form.low_stock_threshold}
                    onChange={(event) => { if (/^\d*$/.test(event.target.value)) patch('low_stock_threshold', event.target.value); }}
                    onBlur={() => markTouched('low_stock_threshold')}
                    maxLength={7}
                    disabled={readOnly}
                    placeholder="5"
                    className={showError('low_stock_threshold') ? 'input-error' : ''}
                    aria-invalid={showError('low_stock_threshold') || undefined}
                    aria-describedby={showError('low_stock_threshold') ? 'item-low-stock-error' : 'item-low-stock-hint'}
                  />
                  {showError('low_stock_threshold')
                    ? <span className="item-field-error" id="item-low-stock-error">{errors.low_stock_threshold}</span>
                    : <small className="item-hint" id="item-low-stock-hint">Stock at or below this number shows a low-stock warning in the grid. Use 0 to disable.</small>}
                </div>
              </div>
                </>
              )}

              {form.item_kind === 'POS' && (
                <>
                  <div className="item-form-row">
                    <div className="item-field">
                      <label htmlFor="item-brand">Brand</label>
                      <input
                        id="item-brand"
                        value={form.brand}
                        onChange={(event) => patch('brand', event.target.value)}
                        maxLength={100}
                        disabled={readOnly}
                        placeholder="e.g. Apple"
                      />
                    </div>
                    <div className="item-field">
                      <label htmlFor="item-model">Model</label>
                      <input
                        id="item-model"
                        value={form.model}
                        onChange={(event) => patch('model', event.target.value)}
                        maxLength={100}
                        disabled={readOnly}
                        placeholder="e.g. iPhone 13"
                      />
                    </div>
                  </div>

                  <div className="item-field">
                    <label htmlFor="item-notes">Compatible models / notes</label>
                    <textarea
                      id="item-notes"
                      value={form.compatible_models}
                      onChange={(event) => patch('compatible_models', event.target.value)}
                      maxLength={1000}
                      rows={2}
                      disabled={readOnly}
                      placeholder="Other models this part fits, or a short note"
                    />
                    {form.compatible_models.length >= 800 && <small className="item-counter">{form.compatible_models.length}/1000</small>}
                  </div>
                </>
              )}

              {canManageWarranty && (
                <div className="item-field">
                  <label>Warranty default</label>
                  <div className="item-warranty-row">
                    <select
                      value={form.warranty_type}
                      onChange={(event) => patch('warranty_type', event.target.value)}
                      disabled={readOnly}
                      aria-label="Warranty type"
                    >
                      <option value="NONE">None</option>
                      <option value="DAYS">Days</option>
                      <option value="MONTHS">Months</option>
                      <option value="CHECKING ONLY">Checking only</option>
                      <option value="CUSTOM">Custom</option>
                    </select>
                    {(form.warranty_type === 'DAYS' || form.warranty_type === 'MONTHS') && (
                      <input
                        type="text"
                        inputMode="numeric"
                        value={form.duration_value}
                        onChange={(event) => { if (/^\d*$/.test(event.target.value)) patch('duration_value', event.target.value); }}
                        placeholder="Duration"
                        aria-label="Warranty duration"
                        disabled={readOnly}
                      />
                    )}
                    {form.warranty_type === 'CUSTOM' && (
                      <input
                        value={form.custom_rule}
                        onChange={(event) => patch('custom_rule', event.target.value)}
                        placeholder="Custom warranty rule"
                        aria-label="Custom warranty rule"
                        disabled={readOnly}
                      />
                    )}
                  </div>
                  {showError('warranty') && <span className="item-field-error" id="item-warranty-error">{errors.warranty}</span>}
                </div>
              )}

              {form.item_kind === 'REPAIR' && (
                <div className="item-field">
                  <label htmlFor="item-repair-price">Sale price (Rs.) <span className="muted">(optional)</span></label>
                  <div className={`item-input-prefix${showError('master_sale_price') ? ' input-error' : ''}`}>
                    <span>Rs.</span>
                    <input
                      id="item-repair-price"
                      {...moneyInputProps(form.master_sale_price, (value) => patch('master_sale_price', value))}
                      onBlur={() => markTouched('master_sale_price')}
                      disabled={readOnly}
                      placeholder="Optional — leave blank if not set"
                      aria-invalid={showError('master_sale_price') || undefined}
                      aria-describedby={showError('master_sale_price') ? 'item-repair-price-error' : undefined}
                    />
                  </div>
                  <small className="item-hint">Optional default customer charge when this part is used in a repair. Leave empty for no default sale price.</small>
                  {showError('master_sale_price') && <span className="item-field-error" id="item-repair-price-error">{errors.master_sale_price}</span>}
                </div>
              )}
            </div>

            <aside className="item-form-col item-preview-col">
              <div className="item-preview-card">
                <div className="item-preview-media">
                  <Icon name="package" size={28} />
                  <span>No image</span>
                </div>
                <b>{form.description.trim() || 'New item'}</b>
                <span className="item-preview-meta">{categoryName} · {itemTypeName}</span>
                <span className="item-preview-price">{priceValue && Number.isFinite(priceNumber) ? `Rs. ${money(priceNumber)}` : 'No price yet'}</span>
                <span className="item-preview-code">{item ? item.item_code : 'Item code is generated on save'}</span>
              </div>

              <div className="item-variants-box">
                <div className="item-variants-head">
                  <b>Variants</b>
                  {variantsLoading && <span className="muted">Loading…</span>}
                </div>
                <p className="item-hint">Colour, storage or other options. Variants are labels only — price and stock stay on the item.</p>
                {variants.length > 0 ? (
                  <div className="item-variant-list">
                    {variants.map((variant) => (
                      <span key={variant.variant_id} className="item-variant-chip">{variant.name}: {variant.value}</span>
                    ))}
                  </div>
                ) : (
                  <p className="muted item-variant-empty">{item ? 'No variants yet.' : 'Save the item first, then reopen it to add variants.'}</p>
                )}
                {item && !readOnly && (
                  <div className="item-variant-form">
                    <input value={variantName} onChange={(event) => setVariantName(event.target.value)} maxLength={120} placeholder="Name (e.g. Colour)" aria-label="Variant name" />
                    <input value={variantValue} onChange={(event) => setVariantValue(event.target.value)} maxLength={120} placeholder="Value (e.g. Black)" aria-label="Variant value" />
                    <button type="button" className="ghost" onClick={() => void addVariant()} disabled={variantBusy || !variantName.trim() || !variantValue.trim()}>
                      {variantBusy ? 'Adding…' : 'Add'}
                    </button>
                  </div>
                )}
              </div>

              <div className="item-media-note">
                <b>Photos</b>
                <span>Item images arrive in a later update. Cards use a category colour tile for now.</span>
              </div>
            </aside>
          </div>
        </div>

        <div className="modal-actions">
          {item && !readOnly && item.is_active && (
            <button type="button" className="btn-danger btn-md" onClick={() => void deactivate()} disabled={busy || deactivating}>
              {deactivating ? 'Deactivating…' : 'Deactivate item'}
            </button>
          )}
          {item && !readOnly && !item.is_active && (
            <button type="button" className="btn-primary inv-card-reactivate" onClick={() => void reactivate()} disabled={busy || reactivating}>
              {reactivating ? 'Reactivating…' : 'Reactivate item'}
            </button>
          )}
          <button type="button" className="btn-ghost btn-md" onClick={() => void requestClose()} disabled={busy}>
            {readOnly ? 'Close' : 'Cancel'}
          </button>
          {!readOnly && (
            <button type="button" className="btn-primary btn-lg" onClick={() => void save()} disabled={!canSave}>
              {busy ? <><span className="spinner" aria-hidden="true" /> Saving…</> : item ? 'Save Item' : 'Create Item'}
            </button>
          )}
        </div>
      </div>
    </Modal>

    {masterModal && (
      <Modal
        role="presentation"
        ariaModal={false}
        zIndex={10050}
        onBackdropClick={() => { void requestCloseMaster(); }}
      >
        <div
          className="modal-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="item-master-title"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="modal-header">
            <h3 id="item-master-title">{masterModal === 'category' ? 'New category' : 'New item type'}</h3>
            <button type="button" className="modal-close" onClick={() => void requestCloseMaster()} aria-label="Close" disabled={masterBusy}><Icon name="close-x" size={18} /></button>
          </div>
          <div className="modal-body">
            {masterError && (
              <div className="modal-error-banner" role="alert">
                <div className="modal-error-banner-title"><Icon name="warning-triangle" size={16} /> Could not save</div>
                <div>{masterError}</div>
              </div>
            )}

            {masterModal === 'category' ? (
              <>
                <label className="wide-field">Category name *
                  <input
                    value={newCategoryName}
                    onChange={(event) => { setNewCategoryName(event.target.value); if (masterError) setMasterError(''); }}
                    maxLength={120}
                    placeholder="e.g. Phone Accessories"
                    aria-label="New category name"
                    autoFocus
                  />
                </label>
                <label className="wide-field">Category kind
                  <select
                    value={newCategoryKind}
                    onChange={(event) => { setNewCategoryKind(event.target.value as ItemKind); if (masterError) setMasterError(''); }}
                    aria-label="New category kind"
                  >
                    <option value="POS">POS</option>
                    <option value="REPAIR">REPAIR</option>
                    <option value="CONSUMABLE">CONSUMABLE</option>
                  </select>
                </label>
              </>
            ) : (
              <>
                <label className="wide-field">Item type name *
                  <input
                    value={newTypeName}
                    onChange={(event) => {
                      const value = event.target.value;
                      setNewTypeName(value);
                      if (!newTypeCodeTouched) setNewTypeCode(typeCodeFromName(value));
                      if (masterError) setMasterError('');
                    }}
                    maxLength={120}
                    placeholder="e.g. Mobile Phone"
                    aria-label="New item type name"
                    autoFocus
                  />
                </label>
                <div className="item-label-row" style={{ marginTop: 'var(--space-2)' }}>
                  <button
                    type="button"
                    className="ghost category-manager-advanced-toggle"
                    aria-expanded={newTypeAdvancedOpen}
                    onClick={() => setNewTypeAdvancedOpen((value) => !value)}
                  >{newTypeAdvancedOpen ? 'Hide code' : 'Advanced: edit code'}</button>
                </div>
                {newTypeAdvancedOpen && (
                  <label className="wide-field">Code (auto from name)
                    <input
                      value={newTypeCode}
                      onChange={(event) => { setNewTypeCode(event.target.value); setNewTypeCodeTouched(true); }}
                      maxLength={50}
                      placeholder="Auto-generated from name"
                      aria-label="New item type code"
                    />
                  </label>
                )}
                <label className="wide-field">Category *
                  <select
                    value={newTypeCategoryId}
                    onChange={(event) => { setNewTypeCategoryId(event.target.value); if (masterError) setMasterError(''); }}
                    aria-label="New item type category"
                  >
                    <option value="">Select category</option>
                    {masters.categories
                      .filter((category) => categoryKindCompatible(category, form.item_kind) || category.id === newTypeCategoryId)
                      .map((category) => (
                        <option key={category.id} value={category.id}>{category.name}</option>
                      ))}
                  </select>
                </label>
                <label className="check">
                  <input type="checkbox" checked={newTypeSerialized} onChange={(event) => setNewTypeSerialized(event.target.checked)} />
                  Serialized / IMEI (one unique serial per unit)
                </label>
                <p className="muted" style={{ margin: 0, fontSize: 'var(--text-xs)' }}>The code is generated from the name. Open Advanced only when you need a specific code.</p>
              </>
            )}

            <div className="modal-actions">
              <button type="button" className="btn-ghost btn-md" onClick={() => void requestCloseMaster()} disabled={masterBusy}>Cancel</button>
              <button
                type="button"
                className="btn-primary"
                disabled={masterBusy || (masterModal === 'category' ? !newCategoryName.trim() : (!newTypeName.trim() || !newTypeCategoryId))}
                onClick={() => void (masterModal === 'category' ? createCategoryInline() : createTypeInline())}
              >
                {masterBusy ? <><span className="spinner" aria-hidden="true" /> Saving…</> : 'Save'}
              </button>
            </div>
          </div>
        </div>
      </Modal>
    )}
    </>
  );
}
