import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { toast } from '../../ui/toast';
import { useModal } from '../../ui/modals';
import { Modal } from '../../ui/Modal';

type CategoryKind = 'POS' | 'REPAIR' | 'CONSUMABLE';
type CategoryRow = {
  id: string;
  name: string;
  parent_id: string | null;
  code_prefix?: string | null;
  unit_prefix?: string | null;
  category_kind?: CategoryKind | null;
  category_kind_explicit?: boolean;
  item_count?: number;
};
type ItemTypeRow = { id: string; code: string; name: string; is_serialized: boolean; category_id: string | null };
type MastersResponse = { categories?: CategoryRow[]; item_types?: ItemTypeRow[] };
type CategoryDraft = {
  id: string;
  name: string;
  parent_id: string | null;
  code_prefix: string;
  unit_prefix: string;
  category_kind: CategoryKind;
  item_count: number;
};
type TypeDraft = { id: string; code: string; name: string; is_serialized: boolean; category_id: string | null; original_serialized: boolean };

export function slugifyTypeCode(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50);
}

export function CategoryTypeManager({
  onClose,
  onError,
  onChanged,
}: {
  onClose: () => void;
  onError: (message: string) => void;
  onChanged?: () => Promise<void> | void;
}) {
  const modal = useModal();
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [types, setTypes] = useState<ItemTypeRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState('');
  const [categoryName, setCategoryName] = useState('');
  const [categoryKind, setCategoryKind] = useState<CategoryKind>('POS');
  const [typeName, setTypeName] = useState('');
  const [typeCode, setTypeCode] = useState('');
  const [typeCodeTouched, setTypeCodeTouched] = useState(false);
  const [typeCodeOpen, setTypeCodeOpen] = useState(false);
  const [typeCategory, setTypeCategory] = useState('');
  const [serialized, setSerialized] = useState(false);
  const [typeModalOpen, setTypeModalOpen] = useState(false);
  const [selectedCategoryId, setSelectedCategoryId] = useState('all');
  const [categoryKindFilter, setCategoryKindFilter] = useState<'ALL' | CategoryKind>('ALL');
  const [categorySearch, setCategorySearch] = useState('');
  const [typeSearch, setTypeSearch] = useState('');
  const [editCat, setEditCat] = useState<CategoryDraft | null>(null);
  const [editType, setEditType] = useState<TypeDraft | null>(null);
  const [editTypeCodeOpen, setEditTypeCodeOpen] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const dirtyRef = useRef(false);
  const closeRef = useRef<() => void>(() => undefined);
  const confirmOpenRef = useRef(false);

  const effectiveTypeCode = typeCodeTouched ? typeCode : slugifyTypeCode(typeName);
  const dirty = categoryName.trim() !== ''
    || typeName.trim() !== ''
    || effectiveTypeCode.trim() !== ''
    || editCat !== null
    || editType !== null;
  busyRef.current = !!busy;
  dirtyRef.current = dirty;

  async function load() {
    setLoading(true);
    setLoadError('');
    try {
      const masters = await api<MastersResponse>('/items/masters');
      setCategories(masters.categories ?? []);
      setTypes(masters.item_types ?? []);
    } catch (err) {
      setLoadError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);

  useEffect(() => {
    if (!loading) firstFieldRef.current?.focus();
  }, [loading]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && typeModalOpen) {
        event.preventDefault();
        setTypeModalOpen(false);
        return;
      }
      if (event.key === 'Escape' && editCat) {
        event.preventDefault();
        setEditCat(null);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (typeModalOpen || editCat) return;
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [typeModalOpen, editCat]);

  async function requestClose() {
    if (busyRef.current || confirmOpenRef.current) return;
    if (dirtyRef.current) {
      confirmOpenRef.current = true;
      try {
        const discard = await modal.confirm({
          title: 'Discard changes?',
          message: 'Unsaved category or item type text will be lost.',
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
  closeRef.current = () => { void requestClose(); };

  async function notifyChanged() {
    if (!onChanged) return;
    try {
      await onChanged();
    } catch (err) {
      onError((err as Error).message);
    }
  }

  async function addCategory() {
    const name = categoryName.trim();
    if (!name || busyRef.current) return;
    setBusy('add-category');
    try {
      await api('/items/categories', {
        method: 'POST',
        body: JSON.stringify({ name, category_kind: categoryKind }),
      });
      setCategoryName('');
      setCategoryKind('POS');
      await load();
      await notifyChanged();
      toast.success('Category added');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  function prefixError(value: string, field: 'code_prefix' | 'unit_prefix', currentId: string): string | null {
    const prefix = value.trim();
    if (!prefix) return null;
    if (prefix.length > 10 || !/^[A-Za-z0-9]+$/.test(prefix)) {
      return field === 'code_prefix'
        ? 'Item Code Prefix must be 1-10 alphanumeric characters'
        : 'Unit Code Prefix must be 1-10 alphanumeric characters';
    }
    const upper = prefix.toUpperCase();
    const duplicate = categories.some((category) => category.id !== currentId
      && String((field === 'code_prefix' ? category.code_prefix : category.unit_prefix) || '').toUpperCase() === upper);
    if (duplicate) {
      return field === 'code_prefix'
        ? 'Item Code Prefix is already used by another category'
        : 'Unit Code Prefix is already used by another category';
    }
    return null;
  }

  async function saveCategory() {
    if (!editCat || busyRef.current) return;
    const name = editCat.name.trim();
    if (!name) { toast.error('Category name is required'); return; }
    const codeError = prefixError(editCat.code_prefix, 'code_prefix', editCat.id);
    const unitError = prefixError(editCat.unit_prefix, 'unit_prefix', editCat.id);
    if (codeError || unitError) {
      toast.error((codeError || unitError) as string);
      return;
    }
    setBusy('edit-category');
    try {
      const result = await api<{ warning?: string | null }>(`/items/categories/${editCat.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name,
          parent_id: editCat.parent_id || null,
          code_prefix: editCat.code_prefix.trim().toUpperCase() || null,
          unit_prefix: editCat.unit_prefix.trim().toUpperCase() || null,
          category_kind: editCat.category_kind,
        }),
      });
      setEditCat(null);
      if (selectedCategoryId === editCat.id && categoryKindFilter !== 'ALL' && categoryKindFilter !== editCat.category_kind) {
        setCategoryKindFilter('ALL');
      }
      await load();
      await notifyChanged();
      toast.success('Category updated');
      if (result?.warning) toast.error(result.warning);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function removeCategory(category: CategoryRow) {
    if (busyRef.current) return;
    const confirmed = await modal.confirm({
      title: 'Delete category?',
      message: `Delete “${category.name}”? This fails if any item or child category still uses it.`,
      confirmText: 'Delete category',
    });
    if (!confirmed) return;
    setBusy(`delete-category-${category.id}`);
    try {
      await api(`/items/categories/${category.id}`, { method: 'DELETE' });
      if (selectedCategoryId === category.id) setSelectedCategoryId('all');
      await load();
      await notifyChanged();
      toast.success('Category deleted');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function addType() {
    const name = typeName.trim();
    const code = (typeCodeTouched ? typeCode : slugifyTypeCode(name)).trim().replace(/\s+/g, '_').slice(0, 50)
      || slugifyTypeCode(name);
    if (!name) { toast.error('Item type name is required'); return; }
    if (!code) { toast.error('Enter a code or a name that can generate one'); return; }
    if (!typeCategory) { toast.error('Select a category for this item type'); return; }
    if (busyRef.current) return;
    setBusy('add-type');
    try {
      await api('/items/item-types', {
        method: 'POST',
        body: JSON.stringify({ code, name, is_serialized: serialized, category_id: typeCategory }),
      });
      setTypeName('');
      setTypeCode('');
      setTypeCodeTouched(false);
      setTypeCodeOpen(false);
      setTypeCategory('');
      setSerialized(false);
      setTypeModalOpen(false);
      await load();
      await notifyChanged();
      toast.success('Item type added');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function saveType() {
    if (!editType || busyRef.current) return;
    const name = editType.name.trim();
    const code = (editType.code.trim() || slugifyTypeCode(name)).slice(0, 50);
    if (!name || !code) { toast.error('Item type code and name are required'); return; }
    if (!editType.category_id) { toast.error('Select a category for this item type'); return; }
    if (editType.is_serialized !== editType.original_serialized) {
      const confirmed = await modal.confirm({
        title: 'Change serialized setting?',
        message: 'Items already using this type may need IMEI/serial handling. Change it anyway?',
        confirmText: 'Change setting',
      });
      if (!confirmed) return;
    }
    setBusy('edit-type');
    try {
      const result = await api<{ warning?: string }>(`/items/item-types/${editType.id}`, {
        method: 'PUT',
        body: JSON.stringify({ code, name, is_serialized: editType.is_serialized, category_id: editType.category_id }),
      });
      setEditType(null);
      setEditTypeCodeOpen(false);
      await load();
      await notifyChanged();
      toast.success('Item type updated');
      if (result?.warning) toast.error(result.warning);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function removeType(type: ItemTypeRow) {
    if (busyRef.current) return;
    const confirmed = await modal.confirm({
      title: 'Delete item type?',
      message: `Delete “${type.name}”? This fails if any item still uses it.`,
      confirmText: 'Delete item type',
    });
    if (!confirmed) return;
    setBusy(`delete-type-${type.id}`);
    try {
      await api(`/items/item-types/${type.id}`, { method: 'DELETE' });
      await load();
      await notifyChanged();
      toast.success('Item type deleted');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  function startEditType(type: ItemTypeRow) {
    setEditType({
      id: type.id,
      code: type.code,
      name: type.name,
      is_serialized: type.is_serialized,
      category_id: type.category_id ?? null,
      original_serialized: type.is_serialized,
    });
    setEditTypeCodeOpen(false);
  }

  const categoryOptions = categories.filter((category) => category.id !== editCat?.id);
  // Chunk 46 — item types created before Chunk 42 have category_id = NULL.
  // They stay usable by the Add Item form but are surfaced here so an Admin can
  // assign a category without deleting/recreating the legacy type.
  const selectedCategory = categories.find((category) => category.id === selectedCategoryId) ?? null;
  const filteredCategories = categories.filter((category) => {
    const kind = category.category_kind || 'POS';
    return (categoryKindFilter === 'ALL' || kind === categoryKindFilter)
      && category.name.toLowerCase().includes(categorySearch.trim().toLowerCase());
  });
  const visibleTypes = types.filter((type) => {
    if (selectedCategoryId !== 'all' && type.category_id !== selectedCategoryId) return false;
    const query = typeSearch.trim().toLowerCase();
    return !query || type.name.toLowerCase().includes(query) || type.code.toLowerCase().includes(query);
  });

  function openAddType() {
    setTypeCategory(selectedCategoryId === 'all' ? '' : selectedCategoryId);
    setTypeName('');
    setTypeCode('');
    setTypeCodeTouched(false);
    setTypeCodeOpen(false);
    setSerialized(false);
    setTypeModalOpen(true);
  }

  function renderTypeRow(type: ItemTypeRow) {
    return editType && editType.id === type.id ? (
      <div className="category-manager-row category-manager-type-row" key={type.id}>
        <input
          value={editType.name}
          maxLength={120}
          aria-label="Item type name"
          onChange={(event) => setEditType({ ...editType, name: event.target.value })}
        />
        <select
          value={editType.category_id ?? ''}
          aria-label="Item type category"
          onChange={(event) => setEditType({ ...editType, category_id: event.target.value || null })}
        >
          <option value="">Select category</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>{category.name}</option>
          ))}
        </select>
        <label className="check">
          <input
            type="checkbox"
            checked={editType.is_serialized}
            onChange={(event) => setEditType({ ...editType, is_serialized: event.target.checked })}
          />
          IMEI
        </label>
        <button
          type="button"
          className="ghost category-manager-advanced-toggle"
          aria-expanded={editTypeCodeOpen}
          onClick={() => setEditTypeCodeOpen((value) => !value)}
        >{editTypeCodeOpen ? 'Hide code' : 'Code'}</button>
        {editTypeCodeOpen && (
          <input
            value={editType.code}
            maxLength={50}
            aria-label="Item type code"
            onChange={(event) => setEditType({ ...editType, code: event.target.value })}
          />
        )}
        <span className="category-manager-actions">
          <button type="button" className="btn-primary btn-sm" disabled={busy === 'edit-type'} onClick={() => void saveType()}>
            {busy === 'edit-type' ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={busy === 'edit-type'}
            onClick={() => { setEditType(null); setEditTypeCodeOpen(false); }}
          >Cancel</button>
        </span>
      </div>
    ) : (
      <div className="category-manager-row" key={type.id}>
        <span className="category-manager-name">
          <b className="category-manager-code">{type.code}</b>
          {type.name}
          {type.category_id && (
            <span className="category-manager-tag">
              {categories.find((category) => category.id === type.category_id)?.name ?? 'Scoped'}
            </span>
          )}
          {!type.category_id && <span className="category-manager-tag category-manager-tag--warning">Uncategorized</span>}
          <span className="category-manager-tag">{type.is_serialized ? 'IMEI' : 'Standard'}</span>
          <span className="category-manager-tag category-manager-tag--success">Active</span>
        </span>
        <span className="category-manager-actions">
          <button type="button" className="ghost btn-sm" disabled={!!busy} onClick={() => startEditType(type)}>Edit</button>
          <button
            type="button"
            className="btn-danger btn-sm"
            disabled={!!busy}
            onClick={() => void removeType(type)}
          >{busy === `delete-type-${type.id}` ? 'Deleting…' : 'Delete'}</button>
        </span>
      </div>
    );
  }

  return (
    <Modal
      role="presentation"
      ariaModal={false}
      onBackdropClick={() => { if (!busyRef.current) closeRef.current(); }}
    >
      <div
        ref={dialogRef}
        className="modal-card category-manager-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="category-manager-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">ITEM MASTER</span>
            <h3 id="category-manager-title">Categories &amp; Item Types</h3>
          </div>
          <button type="button" className="modal-close" onClick={() => closeRef.current()} aria-label="Close" disabled={!!busy}><Icon name="close-x" size={16} /></button>
        </div>

        <div className="modal-body category-manager-body">
          {loadError && (
            <div className="modal-error-banner" role="alert">
              <div className="modal-error-banner-title"><span><Icon name="warning-triangle" size={14} /></span> Could not load categories and types</div>
              <div>{loadError}</div>
              <button type="button" className="ghost" onClick={() => void load()}>Retry</button>
            </div>
          )}

          {loading ? (
            <div className="category-manager-loading" aria-live="polite">
              <span className="spinner spinner-lg" aria-hidden="true" />
              <span>Loading categories and item types…</span>
            </div>
          ) : (
            <>
            <div className="category-kind-tabs" role="group" aria-label="Filter categories by kind">
              {(['ALL', 'POS', 'REPAIR', 'CONSUMABLE'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={`category-kind-filter btn-sm ${categoryKindFilter === kind ? 'btn-primary is-active' : 'btn-ghost'}`}
                  aria-pressed={categoryKindFilter === kind}
                  onClick={() => {
                    setCategoryKindFilter(kind);
                    if (selectedCategoryId !== 'all') {
                      const selected = categories.find((category) => category.id === selectedCategoryId);
                      if (!selected || (kind !== 'ALL' && (selected.category_kind || 'POS') !== kind)) setSelectedCategoryId('all');
                    }
                  }}
                >{kind === 'ALL' ? 'All' : kind}</button>
              ))}
            </div>
            <div className="category-manager-grid">
              <section className="category-manager-section" aria-labelledby="category-manager-categories">
                <div>
                  <h4 id="category-manager-categories">Categories</h4>
                  <p className="item-hint">Choose a category to see only its item types.</p>
                </div>
                <input
                  className="category-manager-search"
                  value={categorySearch}
                  onChange={(event) => setCategorySearch(event.target.value)}
                  placeholder="Search categories"
                  aria-label="Search categories"
                />

                <div className="category-manager-form">
                  <input
                    ref={firstFieldRef}
                    value={categoryName}
                    maxLength={120}
                    placeholder="New category name"
                    aria-label="New category name"
                    onChange={(event) => setCategoryName(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void addCategory(); } }}
                  />
                  <select
                    value={categoryKind}
                    aria-label="New category kind"
                    onChange={(event) => setCategoryKind(event.target.value as CategoryKind)}
                  >
                    <option value="POS">POS</option>
                    <option value="REPAIR">REPAIR</option>
                    <option value="CONSUMABLE">CONSUMABLE</option>
                  </select>
                  <button type="button" className="btn-primary btn-sm" disabled={!!busy || !categoryName.trim()} onClick={() => void addCategory()}>
                    {busy === 'add-category' ? 'Saving…' : 'Add Category'}
                  </button>
                </div>

                <div className="category-manager-list category-manager-category-list">
                  {categories.length === 0 && <p className="muted">No active categories.</p>}
                  {categories.length > 0 && (
                    <div className="category-manager-row category-manager-category-row">
                      <button
                        type="button"
                        className={`category-manager-category-select${selectedCategoryId === 'all' ? ' is-selected' : ''}`}
                        aria-pressed={selectedCategoryId === 'all'}
                        onClick={() => setSelectedCategoryId('all')}
                      >
                        <span className="category-manager-name"><b>All Categories</b></span>
                        <small>{types.length} types</small>
                      </button>
                    </div>
                  )}
                  {filteredCategories.length === 0 && categories.length > 0 && <p className="muted">No categories match this search and kind.</p>}
                  {filteredCategories.map((category) => editCat && editCat.id === category.id ? (() => {
                    const codeError = prefixError(editCat.code_prefix, 'code_prefix', editCat.id);
                    const unitError = prefixError(editCat.unit_prefix, 'unit_prefix', editCat.id);
                    return (
                    <Modal key={category.id} role="presentation" ariaModal={false} onBackdropClick={() => { if (!busyRef.current) setEditCat(null); }}>
                      <div className="modal-card category-manager-edit-modal" role="dialog" aria-modal="true" aria-labelledby="category-manager-edit-title" onClick={(event) => event.stopPropagation()}>
                        <div className="modal-header">
                          <div><span className="eyebrow">ITEM MASTER</span><h3 id="category-manager-edit-title">Edit Category</h3></div>
                          <button type="button" className="modal-close" onClick={() => setEditCat(null)} aria-label="Close category editor" disabled={!!busy}><Icon name="close-x" size={16} /></button>
                        </div>
                        <div className="modal-body category-manager-edit-modal-body">
                          <div className="category-manager-edit-fields">
                        <div className="category-manager-edit-controls">
                          <input
                            value={editCat.name}
                            maxLength={120}
                            aria-label="Category name"
                            onChange={(event) => setEditCat({ ...editCat, name: event.target.value })}
                          />
                          <select
                            value={editCat.parent_id || ''}
                            aria-label="Parent category"
                            onChange={(event) => setEditCat({ ...editCat, parent_id: event.target.value || null })}
                          >
                            <option value="">No parent</option>
                            {categoryOptions.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
                          </select>
                          <select
                            value={editCat.category_kind}
                            aria-label="Category kind"
                            onChange={(event) => setEditCat({ ...editCat, category_kind: event.target.value as CategoryKind })}
                          >
                            <option value="POS">POS</option>
                            <option value="REPAIR">REPAIR</option>
                            <option value="CONSUMABLE">CONSUMABLE</option>
                          </select>
                        </div>
                        <div className="category-manager-prefix-grid">
                          <label className="item-field">
                            <span>Item Code Prefix</span>
                            <input
                              value={editCat.code_prefix}
                              maxLength={10}
                              aria-label="Item Code Prefix"
                              placeholder="e.g. IMD"
                              onChange={(event) => setEditCat({ ...editCat, code_prefix: event.target.value })}
                            />
                          </label>
                          <label className="item-field">
                            <span>Unit Code Prefix</span>
                            <input
                              value={editCat.unit_prefix}
                              maxLength={10}
                              aria-label="Unit Code Prefix"
                              placeholder="e.g. DSP"
                              onChange={(event) => setEditCat({ ...editCat, unit_prefix: event.target.value })}
                            />
                          </label>
                        </div>
                        {codeError && <span className="item-field-error" role="alert">{codeError}</span>}
                        {unitError && <span className="item-field-error" role="alert">{unitError}</span>}
                        <small className="item-hint">Example: IMD → IMD0001 for items; DSP → DSP00001 for units.</small>
                        {editCat.item_count > 0 && (
                          <p className="category-manager-prefix-warning" role="note">
                            Changing the prefix will not rename existing items. New items will use the new prefix.
                          </p>
                        )}
                      </div>
                      <span className="category-manager-actions">
                        <button type="button" className="btn-primary btn-sm" disabled={busy === 'edit-category'} onClick={() => void saveCategory()}>
                          {busy === 'edit-category' ? 'Saving…' : 'Save'}
                        </button>
                        <button type="button" className="btn-ghost btn-sm" disabled={busy === 'edit-category'} onClick={() => setEditCat(null)}>Cancel</button>
                      </span>
                        </div>
                      </div>
                    </Modal>
                    );
                  })() : (
                    <div className={`category-manager-row category-manager-category-row${selectedCategoryId === category.id ? ' is-selected' : ''}`} key={category.id}>
                      <button
                        type="button"
                        className={`category-manager-category-select${selectedCategoryId === category.id ? ' is-selected' : ''}`}
                        aria-pressed={selectedCategoryId === category.id}
                        onClick={() => setSelectedCategoryId(category.id)}
                      >
                        <span className="category-manager-name">{category.name}</span>
                        <span className={`category-kind-badge category-kind-${(category.category_kind || 'POS').toLowerCase()}`}>{category.category_kind || 'POS'}</span>
                        {category.category_kind_explicit === false && (
                          <span className="category-manager-tag category-manager-tag--warning" title="Legacy category created without an explicit kind">Legacy</span>
                        )}
                        <small>{Number(category.item_count || 0)} items</small>
                      </button>
                      <span className="category-manager-actions">
                        <button
                          type="button"
                          className="ghost btn-sm"
                          disabled={!!busy}
                          onClick={() => setEditCat({
                            id: category.id,
                            name: category.name,
                            parent_id: category.parent_id || null,
                            code_prefix: category.code_prefix || '',
                            unit_prefix: category.unit_prefix || '',
                            category_kind: (category.category_kind || 'POS') as CategoryKind,
                            item_count: Number(category.item_count || 0),
                          })}
                        >Edit</button>
                        <button
                          type="button"
                          className="btn-danger btn-sm"
                          disabled={!!busy}
                          onClick={() => void removeCategory(category)}
                        >{busy === `delete-category-${category.id}` ? 'Deleting…' : 'Delete'}</button>
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="category-manager-section category-manager-types-section" aria-labelledby="category-manager-types">
                <div className="category-manager-types-heading">
                  <div>
                    <h4 id="category-manager-types">
                      {selectedCategory ? `${selectedCategory.name} — Item Types` : 'All Categories — Item Types'}
                    </h4>
                    <p className="item-hint">
                      {selectedCategory ? `Types assigned to ${selectedCategory.name}.` : 'All active types, including legacy uncategorized types.'}
                    </p>
                  </div>
                  <button type="button" className="btn-primary btn-sm" disabled={!!busy || categories.length === 0} onClick={openAddType}>
                    Add Item Type
                  </button>
                </div>
                <div className="category-manager-type-toolbar">
                  <input
                    className="category-manager-search"
                    value={typeSearch}
                    onChange={(event) => setTypeSearch(event.target.value)}
                    placeholder="Search item types"
                    aria-label="Search item types"
                  />
                  {selectedCategory && <span className={`category-kind-badge category-kind-${(selectedCategory.category_kind || 'POS').toLowerCase()}`}>{selectedCategory.category_kind || 'POS'}</span>}
                </div>

                <div className="category-manager-list category-manager-type-list">
                  {visibleTypes.length === 0 && (
                    <div className="category-manager-empty">
                      <b>{typeSearch.trim() ? 'No item types match this search.' : selectedCategory ? 'No item types yet. Click “Add Item Type”.' : 'No active item types.'}</b>
                      {!typeSearch.trim() && selectedCategory && <span className="muted">Add a type to organize items in this category.</span>}
                    </div>
                  )}
                  {selectedCategoryId === 'all' && visibleTypes.some((type) => !type.category_id) && (
                    <div className="category-manager-group-head" role="group" aria-label="Uncategorized item types">
                      <span className="category-manager-tag category-manager-tag--warning">Uncategorized</span>
                      <small className="item-hint">Legacy types created before categories. Edit one to assign a category.</small>
                    </div>
                  )}
                  {visibleTypes.map(renderTypeRow)}
                </div>
              </section>
            </div>
            </>
          )}
        </div>

        {typeModalOpen && (
          <Modal role="presentation" ariaModal={false} onBackdropClick={() => setTypeModalOpen(false)}>
            <div className="modal-card category-manager-type-modal" role="dialog" aria-modal="true" aria-labelledby="category-manager-type-modal-title" onClick={(event) => event.stopPropagation()}>
              <div className="modal-header">
                <div>
                  <span className="eyebrow">ITEM MASTER</span>
                  <h3 id="category-manager-type-modal-title">Add Item Type</h3>
                </div>
                <button type="button" className="modal-close" onClick={() => setTypeModalOpen(false)} aria-label="Close add item type"><Icon name="close-x" size={16} /></button>
              </div>
              <div className="modal-body category-manager-type-modal-body">
                <label className="item-field">
                  <span>Item type name</span>
                  <input
                    value={typeName}
                    maxLength={120}
                    placeholder="Item type name"
                    aria-label="Item type name"
                    onChange={(event) => setTypeName(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void addType(); } }}
                  />
                </label>
                <label className="item-field">
                  <span>Category</span>
                  <select value={typeCategory} aria-label="Item type category" onChange={(event) => setTypeCategory(event.target.value)}>
                    <option value="">Select category</option>
                    {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                  </select>
                </label>
                <label className="check">
                  <input type="checkbox" checked={serialized} onChange={(event) => setSerialized(event.target.checked)} />
                  Serialized / IMEI
                </label>
                <button
                  type="button"
                  className="btn-ghost btn-sm category-manager-advanced-toggle"
                  aria-expanded={typeCodeOpen}
                  onClick={() => setTypeCodeOpen((value) => !value)}
                >{typeCodeOpen ? 'Hide advanced' : 'Advanced code'}</button>
                {typeCodeOpen && (
                  <div className="category-manager-advanced wide-field">
                    <label htmlFor="new-type-code">Code (auto from name)</label>
                    <input
                      id="new-type-code"
                      value={typeCodeTouched ? typeCode : slugifyTypeCode(typeName)}
                      maxLength={50}
                      placeholder="e.g. screen"
                      onChange={(event) => { setTypeCode(event.target.value); setTypeCodeTouched(true); }}
                    />
                    <small className="item-hint">Lowercase letters, numbers and underscores. Leave blank to keep the auto code.</small>
                  </div>
                )}
              </div>
              <div className="modal-actions">
                <button type="button" className="btn-ghost btn-md" disabled={busy === 'add-type'} onClick={() => setTypeModalOpen(false)}>Cancel</button>
                <button type="button" className="btn-primary btn-md" disabled={!!busy || !typeName.trim() || !typeCategory} onClick={() => void addType()}>
                  {busy === 'add-type' ? 'Saving…' : 'Add Item Type'}
                </button>
              </div>
            </div>
          </Modal>
        )}

        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={() => closeRef.current()} disabled={!!busy}>Close</button>
        </div>
      </div>
    </Modal>
  );
}
