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

  const editableRoles = useMemo(() => roles.filter((role) => role.code !== 'ADMIN'), [roles]);

  const permissionGroups = useMemo(() => {
    const map = new Map<string, PermissionDef[]>();
    for (const permission of permissions) {
      const key = groupOf(permission.code);
      const bucket = map.get(key) ?? [];
      bucket.push(permission);
      map.set(key, bucket);
    }
    for (const bucket of map.values()) bucket.sort((a, b) => a.code.localeCompare(b.code));
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [permissions]);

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

  return (
    <Modal role="dialog" ariaModal ariaLabel="Manage roles">
      <div className="modal-card role-permissions-modal" style={{ width: 'min(920px, 100%)', maxHeight: '90vh', overflowY: 'auto' }}>
        <div className="modal-header">
          <div>
            <h3 style={{ margin: 0 }}>Manage Roles</h3>
            <p className="muted" style={{ margin: '0.25rem 0 0', fontSize: 'var(--text-sm)' }}>
              Server role permissions. Use each user's <b>Edit Permissions</b> button to override
              a single account without changing the whole role.
            </p>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close manage roles">
            <Icon name="close-x" size={18} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'grid', gap: '1rem' }}>
          {loadError && (
            <div className="error-banner" role="alert">
              <span>{loadError}</span>
              <button type="button" className="btn-secondary btn-sm" onClick={() => void load()}>Retry</button>
            </div>
          )}

          {loading ? (
            <p className="muted"><span className="spinner" /> Loading roles…</p>
          ) : editableRoles.length === 0 ? (
            <p className="muted">No editable server roles were returned by the server.</p>
          ) : (
            editableRoles.map((role) => {
              const selected = drafts[role.role_id] ?? [];
              const busy = savingRoleId === role.role_id;
              return (
                <section key={role.role_id} className="role-editor">
                  <div className="role-editor-head">
                    <div>
                      <b>{role.name}</b>
                      <small className="muted">{role.code}</small>
                    </div>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => void saveRole(role)}
                    >
                      {busy ? 'Saving…' : 'Save Permissions'}
                    </button>
                  </div>
                  <div className="role-permission-groups" style={{ display: 'grid', gap: '0.6rem' }}>
                    {permissionGroups.map(([group, rows]) => (
                      <section key={group}>
                        <div className="settings-section-divider" style={{ margin: '0.25rem 0 0.4rem' }} />
                        <b style={{ fontSize: 'var(--text-sm)' }}>{group}</b>
                        <div className="permission-grid" style={{ marginTop: '0.35rem' }}>
                          {rows.map((permission) => (
                            <label key={permission.code} className="check" title={`${permission.description ?? permission.code} (${permission.code})`}>
                              <input
                                type="checkbox"
                                checked={selected.includes(permission.code)}
                                onChange={() => toggle(role.role_id, permission.code)}
                              />
                              <span>{permission.name || permission.code}</span>
                            </label>
                          ))}
                        </div>
                      </section>
                    ))}
                  </div>
                </section>
              );
            })
          )}
        </div>

        <div className="modal-actions">
          <button type="button" className="btn-primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </Modal>
  );
}

export default RolePermissionsManager;
