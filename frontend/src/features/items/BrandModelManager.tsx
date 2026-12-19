import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { toast } from '../../ui/toast';
import { useModal } from '../../ui/modals';

export type BrandRow = { id: string; name: string; is_active: boolean };
export type PhoneModelRow = { id: string; brand_id: string; brand_name?: string | null; name: string; is_active: boolean };

export function BrandManager({ onChanged }: { onChanged?: () => Promise<void> | void }) {
  const modal = useModal();
  const [rows, setRows] = useState<BrandRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState('');
  const [search, setSearch] = useState('');
  const [newName, setNewName] = useState('');
  const [editId, setEditId] = useState('');
  const [editName, setEditName] = useState('');

  async function load() {
    setLoading(true);
    setLoadError('');
    try {
      const data = await api<BrandRow[]>('/brands?include_inactive=true');
      setRows(Array.isArray(data) ? data : []);
    } catch (err) {
      setLoadError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((row) => row.name.toLowerCase().includes(term));
  }, [rows, search]);

  async function notifyChanged() {
    if (!onChanged) return;
    try { await onChanged(); } catch { /* parent owns its error display */ }
  }

  async function addBrand() {
    const name = newName.trim();
    if (!name || busy) return;
    setBusy('add');
    try {
      await api('/brands', { method: 'POST', body: JSON.stringify({ name }) });
      setNewName('');
      await load();
      await notifyChanged();
      toast.success('Brand added');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function saveRename(row: BrandRow) {
    const name = editName.trim();
    if (!name || busy) return;
    setBusy(`edit-${row.id}`);
    try {
      await api(`/brands/${row.id}`, { method: 'PUT', body: JSON.stringify({ name }) });
      setEditId('');
      setEditName('');
      await load();
      await notifyChanged();
      toast.success('Brand updated');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function toggleActive(row: BrandRow) {
    if (busy) return;
    setBusy(`toggle-${row.id}`);
    try {
      await api(`/brands/${row.id}`, { method: 'PUT', body: JSON.stringify({ is_active: !row.is_active }) });
      await load();
      await notifyChanged();
      toast.success(row.is_active ? 'Brand deactivated' : 'Brand activated');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function removeBrand(row: BrandRow) {
    if (busy) return;
    const confirmed = await modal.confirm({
      title: 'Delete brand?',
      message: `Delete “${row.name}”? This is blocked if any item or phone model still uses it — deactivate instead.`,
      confirmText: 'Delete brand',
    });
    if (!confirmed) return;
    setBusy(`delete-${row.id}`);
    try {
      await api(`/brands/${row.id}`, { method: 'DELETE' });
      await load();
      await notifyChanged();
      toast.success('Brand deleted');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="category-manager-section" aria-labelledby="brand-manager-title">
      <div>
        <h4 id="brand-manager-title">Brands</h4>
        <p className="item-hint">Dynamic device/part brands. Deletion is blocked while any item or model uses the brand.</p>
      </div>
      {loadError && (
        <div className="modal-error-banner" role="alert">
          <div>{loadError}</div>
          <button type="button" className="ghost" onClick={() => void load()}>Retry</button>
        </div>
      )}
      <div className="category-manager-form brand-model-add-row">
        <input
          value={newName}
          maxLength={100}
          placeholder="New brand name"
          aria-label="New brand name"
          onChange={(event) => setNewName(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void addBrand(); } }}
        />
        <button type="button" className="btn-primary btn-sm" disabled={!!busy || !newName.trim()} onClick={() => void addBrand()}>
          {busy === 'add' ? 'Saving…' : 'Add Brand'}
        </button>
      </div>
      <div className="items-search" style={{ padding: '6px 10px' }}>
        <span className="items-search-icon" aria-hidden="true"><Icon name="search" size={15} /></span>
        <input
          value={search}
          placeholder="Search brands…"
          aria-label="Search brands"
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <div className="category-manager-list">
        {loading && <p className="muted">Loading brands…</p>}
        {!loading && filtered.length === 0 && <p className="muted">No brands found.</p>}
        {!loading && filtered.map((row) => editId === row.id ? (
          <div className="category-manager-row" key={row.id}>
            <input
              value={editName}
              maxLength={100}
              aria-label="Brand name"
              onChange={(event) => setEditName(event.target.value)}
            />
            <span className="category-manager-actions">
              <button type="button" className="btn-primary btn-sm" disabled={busy === `edit-${row.id}`} onClick={() => void saveRename(row)}>
                {busy === `edit-${row.id}` ? 'Saving…' : 'Save'}
              </button>
              <button type="button" className="btn-ghost btn-sm" disabled={!!busy} onClick={() => { setEditId(''); setEditName(''); }}>
                Cancel
              </button>
            </span>
          </div>
        ) : (
          <div className="category-manager-row" key={row.id}>
            <span className="category-manager-name">
              {row.name}
              {!row.is_active && <span className="category-manager-tag category-manager-tag--warning">Inactive</span>}
            </span>
            <span className="category-manager-actions">
              <button type="button" className="ghost btn-sm" disabled={!!busy} onClick={() => { setEditId(row.id); setEditName(row.name); }}>
                Rename
              </button>
              <button type="button" className="ghost btn-sm" disabled={!!busy} onClick={() => void toggleActive(row)}>
                {row.is_active ? 'Deactivate' : 'Activate'}
              </button>
              <button type="button" className="btn-danger btn-sm" disabled={!!busy} onClick={() => void removeBrand(row)}>
                {busy === `delete-${row.id}` ? 'Deleting…' : 'Delete'}
              </button>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function PhoneModelManager({ onChanged }: { onChanged?: () => Promise<void> | void }) {
  const modal = useModal();
  const [brands, setBrands] = useState<BrandRow[]>([]);
  const [rows, setRows] = useState<PhoneModelRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [search, setSearch] = useState('');
  const [newBrandId, setNewBrandId] = useState('');
  const [newName, setNewName] = useState('');
  const [editId, setEditId] = useState('');
  const [editName, setEditName] = useState('');

  async function load() {
    setLoading(true);
    setLoadError('');
    try {
      const [brandRows, modelRows] = await Promise.all([
        api<BrandRow[]>('/brands?include_inactive=true'),
        api<PhoneModelRow[]>('/phone-models?include_inactive=true'),
      ]);
      setBrands(Array.isArray(brandRows) ? brandRows : []);
      setRows(Array.isArray(modelRows) ? modelRows : []);
    } catch (err) {
      setLoadError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  const brandName = useMemo(() => {
    const map = new Map<string, string>();
    brands.forEach((brand) => map.set(brand.id, brand.name));
    return map;
  }, [brands]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (brandFilter && row.brand_id !== brandFilter) return false;
      if (term && !row.name.toLowerCase().includes(term)) return false;
      return true;
    });
  }, [rows, brandFilter, search]);

  async function notifyChanged() {
    if (!onChanged) return;
    try { await onChanged(); } catch { /* parent owns its error display */ }
  }

  async function addModel() {
    const name = newName.trim();
    if (!newBrandId || !name || busy) return;
    setBusy('add');
    try {
      await api('/phone-models', { method: 'POST', body: JSON.stringify({ brand_id: newBrandId, name }) });
      setNewName('');
      await load();
      await notifyChanged();
      toast.success('Phone model added');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function saveRename(row: PhoneModelRow) {
    const name = editName.trim();
    if (!name || busy) return;
    setBusy(`edit-${row.id}`);
    try {
      await api(`/phone-models/${row.id}`, { method: 'PUT', body: JSON.stringify({ name }) });
      setEditId('');
      setEditName('');
      await load();
      await notifyChanged();
      toast.success('Phone model updated');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function toggleActive(row: PhoneModelRow) {
    if (busy) return;
    setBusy(`toggle-${row.id}`);
    try {
      await api(`/phone-models/${row.id}`, { method: 'PUT', body: JSON.stringify({ is_active: !row.is_active }) });
      await load();
      await notifyChanged();
      toast.success(row.is_active ? 'Phone model deactivated' : 'Phone model activated');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function removeModel(row: PhoneModelRow) {
    if (busy) return;
    const confirmed = await modal.confirm({
      title: 'Delete phone model?',
      message: `Delete “${row.name}”? This is blocked if any item still uses it — deactivate instead.`,
      confirmText: 'Delete model',
    });
    if (!confirmed) return;
    setBusy(`delete-${row.id}`);
    try {
      await api(`/phone-models/${row.id}`, { method: 'DELETE' });
      await load();
      await notifyChanged();
      toast.success('Phone model deleted');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="category-manager-section" aria-labelledby="phone-model-manager-title">
      <div>
        <h4 id="phone-model-manager-title">Phone Models</h4>
        <p className="item-hint">Models belong to one brand. The same model name can exist under different brands.</p>
      </div>
      {loadError && (
        <div className="modal-error-banner" role="alert">
          <div>{loadError}</div>
          <button type="button" className="ghost" onClick={() => void load()}>Retry</button>
        </div>
      )}
      <div className="brand-model-form-stack">
        <select
          className="brand-model-select-full"
          value={newBrandId}
          aria-label="New phone model brand"
          onChange={(event) => setNewBrandId(event.target.value)}
        >
          <option value="">Select brand</option>
          {brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name}{!brand.is_active ? ' (inactive)' : ''}</option>)}
        </select>
        <div className="brand-model-add-row">
          <input
            value={newName}
            maxLength={100}
            placeholder="New model name"
            aria-label="New phone model name"
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void addModel(); } }}
          />
          <button type="button" className="btn-primary btn-sm" disabled={!!busy || !newBrandId || !newName.trim()} onClick={() => void addModel()}>
            {busy === 'add' ? 'Saving…' : 'Add Phone Model'}
          </button>
        </div>
      </div>
      <div className="brand-model-filter-row">
        <select
          value={brandFilter}
          aria-label="Filter phone models by brand"
          onChange={(event) => setBrandFilter(event.target.value)}
        >
          <option value="">All brands</option>
          {brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name}</option>)}
        </select>
        <div className="items-search brand-model-search">
          <span className="items-search-icon" aria-hidden="true"><Icon name="search" size={15} /></span>
          <input
            value={search}
            placeholder="Search models…"
            aria-label="Search phone models"
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      </div>
      <div className="category-manager-list">
        {loading && <p className="muted">Loading phone models…</p>}
        {!loading && filtered.length === 0 && <p className="muted">No phone models found.</p>}
        {!loading && filtered.map((row) => editId === row.id ? (
          <div className="category-manager-row" key={row.id}>
            <input
              value={editName}
              maxLength={100}
              aria-label="Phone model name"
              onChange={(event) => setEditName(event.target.value)}
            />
            <span className="category-manager-actions">
              <button type="button" className="btn-primary btn-sm" disabled={busy === `edit-${row.id}`} onClick={() => void saveRename(row)}>
                {busy === `edit-${row.id}` ? 'Saving…' : 'Save'}
              </button>
              <button type="button" className="btn-ghost btn-sm" disabled={!!busy} onClick={() => { setEditId(''); setEditName(''); }}>
                Cancel
              </button>
            </span>
          </div>
        ) : (
          <div className="category-manager-row" key={row.id}>
            <span className="category-manager-name">
              {row.name}
              <span className="category-manager-tag">{brandName.get(row.brand_id) ?? row.brand_name ?? 'Brand'}</span>
              {!row.is_active && <span className="category-manager-tag category-manager-tag--warning">Inactive</span>}
            </span>
            <span className="category-manager-actions">
              <button type="button" className="ghost btn-sm" disabled={!!busy} onClick={() => { setEditId(row.id); setEditName(row.name); }}>
                Rename
              </button>
              <button type="button" className="ghost btn-sm" disabled={!!busy} onClick={() => void toggleActive(row)}>
                {row.is_active ? 'Deactivate' : 'Activate'}
              </button>
              <button type="button" className="btn-danger btn-sm" disabled={!!busy} onClick={() => void removeModel(row)}>
                {busy === `delete-${row.id}` ? 'Deleting…' : 'Delete'}
              </button>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
