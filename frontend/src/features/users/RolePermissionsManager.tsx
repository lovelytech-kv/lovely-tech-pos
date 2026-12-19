import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { useModal } from '../../ui/modals';
import { toast } from '../../ui/toast';
import { Modal } from '../../ui/Modal';
import { notifyPermissionsChanged } from '../../hooks/useMyPermissions';

type ServerRole = {
  role_id: string;
  code: string;
  name: string;
  permissions: string[];
};

type PermissionDef = {
  code: string;
  name?: string | null;
  description?: string | null;
};

type Props = {
  onClose: () => void;
};

function groupOf(code: string): string {
  const head = code.split('_')[0] ?? 'OTHER';
  return head.charAt(0) + head.slice(1).toLowerCase();
}

/**
 * Chunk 41 — single home for role permissions.
 *
 * The server-backed role matrix used to live in the Admin tab and the
 * device-level cashier matrix used to live in Settings. Both are now opened
 * from the Users tab, so there is exactly one "Manage Roles" entry point.
 */
export function RolePermissionsManager({ onClose }: Props) {
  const modal = useModal();
  const [roles, setRoles] = useState<ServerRole[]>([]);
  const [permissions, setPermissions] = useState<PermissionDef[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [savingRoleId, setSavingRoleId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [activeRoleId, setActiveRoleId] = useState<string>('');

  const editableRoles = useMemo(() => roles.filter((role) => role.code !== 'ADMIN'), [roles]);

  const activeRole = useMemo(
    () => editableRoles.find((role) => role.role_id === activeRoleId) ?? editableRoles[0] ?? null,
    [editableRoles, activeRoleId],
  );

  const permissionGroups = useMemo(() => {
    const term = search.trim().toLowerCase();
    const map = new Map<string, PermissionDef[]>();
    for (const permission of permissions) {
      if (term) {
        const haystack = `${permission.name ?? ''} ${permission.code} ${permission.description ?? ''}`.toLowerCase();
        if (!haystack.includes(term)) continue;
      }
      const key = groupOf(permission.code);
      const bucket = map.get(key) ?? [];
      bucket.push(permission);
      map.set(key, bucket);
    }
    for (const bucket of map.values()) bucket.sort((a, b) => a.code.localeCompare(b.code));
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [permissions, search]);

  async function load() {
    try {
      setLoading(true);
      setLoadError('');
      const [roleRows, permissionRows] = await Promise.all([
        api<ServerRole[]>('/admin/roles'),
        api<PermissionDef[]>('/admin/permissions'),
      ]);
      setRoles(roleRows);
      setPermissions(permissionRows);
      setDrafts(Object.fromEntries(roleRows.map((role) => [role.role_id, [...role.permissions]])));
      setActiveRoleId((prev) => {
        const editable = roleRows.filter((role) => role.code !== 'ADMIN');
        if (prev && editable.some((role) => role.role_id === prev)) return prev;
        return editable[0]?.role_id ?? '';
      });
    } catch (e) {
      setLoadError((e as Error).message || 'Could not load role permissions.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggle(roleId: string, code: string) {
    setDrafts((current) => {
      const selected = current[roleId] ?? [];
      return {
        ...current,
        [roleId]: selected.includes(code)
          ? selected.filter((item) => item !== code)
          : [...selected, code],
      };
    });
  }

  function toggleGroup(roleId: string, groupRows: PermissionDef[]) {
    setDrafts((current) => {
      const selected = new Set(current[roleId] ?? []);
      const codes = groupRows.map((p) => p.code);
      const allSelected = codes.length > 0 && codes.every((code) => selected.has(code));
      if (allSelected) {
        codes.forEach((code) => selected.delete(code));
      } else {
        codes.forEach((code) => selected.add(code));
      }
      return { ...current, [roleId]: [...selected] };
    });
  }

  async function saveRole(role: ServerRole) {
    if (savingRoleId) return;
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: `Enter the admin password to save permissions for ${role.name}.`,
      placeholder: 'Admin password',
      confirmText: 'Save',
      type: 'password',
    });
    if (!password) return;
    try {
      setSavingRoleId(role.role_id);
      await api(`/admin/roles/${role.role_id}/permissions?admin_password=${encodeURIComponent(password)}`, {
        method: 'PUT',
        body: JSON.stringify({ permission_codes: drafts[role.role_id] ?? [] }),
      });
      toast.success(`${role.name} permissions saved. Active sessions invalidated — users must sign in again.`);
      notifyPermissionsChanged();
      await load();
    } catch (e) {
      toast.error((e as Error).message || 'Could not save role permissions.');
    } finally {
      setSavingRoleId(null);
    }
  }

  const activeBusy = activeRole ? savingRoleId === activeRole.role_id : false;

  return (
    <Modal role="dialog" ariaModal ariaLabel="Manage roles" onBackdropClick={onClose}>
      <div className="modal-card role-permissions-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header role-permissions-header">
          <div>
            <span className="eyebrow">ACCESS CONTROL</span>
            <h3 style={{ margin: 0 }}>Manage Roles</h3>
            <p className="muted role-permissions-subtitle">
              Configure server role permissions. Use <b>Edit Permissions</b> on a user to override one account.
            </p>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Close manage roles">
            <Icon name="close-x" size={18} />
          </button>
        </div>

        {!loading && editableRoles.length > 0 && (
          <div className="role-permissions-toolbar">
            {editableRoles.length > 1 && (
              <div className="segmented-control role-tabs" role="tablist" aria-label="Select role">
                {editableRoles.map((role) => (
                  <button
                    key={role.role_id}
                    type="button"
                    role="tab"
                    aria-selected={activeRole?.role_id === role.role_id}
                    className={activeRole?.role_id === role.role_id ? 'selected' : ''}
                    onClick={() => setActiveRoleId(role.role_id)}
                  >
                    {role.name}
                  </button>
                ))}
              </div>
            )}
            <div className="role-search-wrap">
              <Icon name="search" size={15} className="role-search-icon" />
              <input
                type="search"
                className="role-search-input"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter permissions…"
                aria-label="Filter permissions"
              />
              {search && (
                <button
                  type="button"
                  className="role-search-clear"
                  onClick={() => setSearch('')}
                  aria-label="Clear filter"
                >
                  <Icon name="close-x" size={14} />
                </button>
              )}
            </div>
          </div>
        )}

        <div className="modal-body role-permissions-body">
          {loadError && (
            <div className="error-banner" role="alert">
              <span>{loadError}</span>
              <button type="button" className="btn-secondary btn-sm" onClick={() => void load()}>Retry</button>
            </div>
          )}

          {loading ? (
            <p className="muted"><span className="spinner" /> Loading roles…</p>
          ) : !activeRole ? (
            <div className="empty-state">
              <b>No editable roles</b>
              <span className="muted">No editable server roles were returned by the server.</span>
            </div>
          ) : (
            (() => {
              const role = activeRole;
              const selected = drafts[role.role_id] ?? [];
              const selectedSet = new Set(selected);
              const busy = savingRoleId === role.role_id;
              return (
                <section key={role.role_id} className="role-editor">
                  <div className="role-editor-head">
                    <div className="role-editor-title">
                      <b>{role.name}</b>
                      <small className="role-code-badge">{role.code}</small>
                      <span className="muted role-count-label">
                        {selected.length} of {permissions.length} enabled
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => void saveRole(role)}
                    >
                      {busy ? 'Saving…' : 'Save Role'}
                    </button>
                  </div>

                  {permissionGroups.length === 0 ? (
                    <div className="empty-state role-empty">
                      <b>No permissions match</b>
                      <span className="muted">Try a different search term or clear the filter.</span>
                    </div>
                  ) : (
                    <div className="role-permission-groups">
                      {permissionGroups.map(([group, rows]) => {
                        const groupSelectedCount = rows.filter((p) => selectedSet.has(p.code)).length;
                        const allChecked = rows.length > 0 && groupSelectedCount === rows.length;
                        return (
                          <section key={group} className="role-permission-group">
                            <div className="role-group-head">
                              <label className="role-group-toggle">
                                <input
                                  type="checkbox"
                                  checked={allChecked}
                                  ref={(el) => {
                                    if (el) el.indeterminate = groupSelectedCount > 0 && !allChecked;
                                  }}
                                  onChange={() => toggleGroup(role.role_id, rows)}
                                  aria-label={`Select all ${group} permissions`}
                                />
                                <span className="role-group-title">{group}</span>
                              </label>
                              <span className="role-group-count">
                                {groupSelectedCount}/{rows.length}
                              </span>
                            </div>
                            <div className="permission-grid">
                              {rows.map((permission) => (
                                <label
                                  key={permission.code}
                                  className={`permission-item${selectedSet.has(permission.code) ? ' is-checked' : ''}`}
                                  title={`${permission.description ?? permission.code} (${permission.code})`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={selectedSet.has(permission.code)}
                                    onChange={() => toggle(role.role_id, permission.code)}
                                  />
                                  <span className="permission-item-label">{permission.name || permission.code}</span>
                                </label>
                              ))}
                            </div>
                          </section>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })()
          )}
        </div>

        <div className="modal-actions role-permissions-footer">
          <button type="button" className="btn-ghost btn-md" onClick={onClose} disabled={activeBusy}>Close</button>
          {activeRole && (
            <button
              type="button"
              className="btn-primary btn-md"
              disabled={activeBusy || loading}
              onClick={() => void saveRole(activeRole)}
            >
              {activeBusy ? 'Saving…' : 'Save Permissions'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

export default RolePermissionsManager;
