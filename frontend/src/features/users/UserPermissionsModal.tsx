import { useEffect, useMemo, useState } from 'react';
import { api, currentUser } from '../../api/client';
import { Icon } from '../../components/Icon';
import { toast } from '../../ui/toast';
import { Modal } from '../../ui/Modal';
import { notifyPermissionsChanged } from '../../hooks/useMyPermissions';
import type { UserRow } from './UserManagement';

type PermissionDef = {
  code: string;
  name?: string | null;
  description?: string | null;
};

type ServerRole = {
  role_id: string;
  code: string;
  name: string;
  permissions: string[];
};

type Props = { user: UserRow; onClose: () => void; onSuccess: () => void };

function groupOf(code: string): string {
  const head = code.split('_')[0] ?? 'OTHER';
  return head.charAt(0) + head.slice(1).toLowerCase();
}

/**
 * Chunk 42 — per-user permission overrides.
 *
 * The checkbox set starts from the user's role defaults. Clearing "Use role
 * defaults" turns the selection into a complete override for this one user;
 * the server replaces the role grants entirely (an empty list means no rights).
 */
export function UserPermissionsModal({ user, onClose, onSuccess }: Props) {
  const [permissions, setPermissions] = useState<PermissionDef[]>([]);
  const [roleDefaults, setRoleDefaults] = useState<string[]>([]);
  const [useRoleDefaults, setUseRoleDefaults] = useState(user.override_permissions == null);
  const [selected, setSelected] = useState<Set<string>>(new Set(user.override_permissions ?? []));
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const isSelf = currentUser()?.user_id === user.user_id;

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        setLoading(true);
        setLoadError('');
        const [permissionRows, roleRows] = await Promise.all([
          api<PermissionDef[]>('/admin/permissions'),
          api<ServerRole[]>('/admin/roles'),
        ]);
        if (cancelled) return;
        setPermissions(permissionRows);
        const role = roleRows.find((row) => row.role_id === user.role_id);
        const defaults = role?.permissions ?? [];
        setRoleDefaults(defaults);
        setSelected(new Set(user.override_permissions ?? defaults));
      } catch (e) {
        if (!cancelled) setLoadError((e as Error).message || 'Could not load permissions.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [user.role_id, user.override_permissions]);

  const groups = useMemo(() => {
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

  const effective = useRoleDefaults ? roleDefaults : [...selected];

  function toggle(code: string) {
    if (useRoleDefaults) return;
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  }

  async function submit() {
    setSubmitAttempted(true);
    if (!adminPassword.trim()) {
      toast.error('Admin password is required');
      return;
    }
    try {
      setBusy(true);
      await api(
        `/admin/users/${encodeURIComponent(user.user_id)}/permissions?admin_password=${encodeURIComponent(adminPassword)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            version: user.version,
            override_permissions: useRoleDefaults ? null : effective,
          }),
        },
      );
      toast.success(
        `${useRoleDefaults ? 'Permissions reset to role defaults' : 'User permissions saved'}. Active sessions invalidated — user must sign in again.`,
      );
      notifyPermissionsChanged();
      onSuccess();
    } catch (e) {
      const msg = (e as Error).message || 'Could not save permissions';
      toast.error(msg);
      if (/own permissions/i.test(msg)) {
        setLoadError('Admins cannot restrict their own permissions.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal role="dialog" ariaModal ariaLabel={`Edit permissions for ${user.username}`} onBackdropClick={onClose}>
      <div className="modal-card role-permissions-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header role-permissions-header">
          <div>
            <span className="eyebrow">USER OVERRIDE</span>
            <h3 style={{ margin: 0 }}>Edit Permissions — {user.display_name}</h3>
            <p className="muted role-permissions-subtitle">
              Role: <b>{user.role}</b>. Overrides replace the role grants for this user only.
            </p>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Close" disabled={busy}>
            <Icon name="close-x" size={16} />
          </button>
        </div>

        <div className="modal-body role-permissions-body">
          {loadError && (
            <div className="error-banner" role="alert">
              <span>{loadError}</span>
            </div>
          )}

          <label className="permission-item role-default-toggle">
            <input
              type="checkbox"
              checked={useRoleDefaults}
              disabled={busy || isSelf}
              onChange={(e) => {
                const next = e.target.checked;
                setUseRoleDefaults(next);
                setSelected(new Set(next ? roleDefaults : effective));
              }}
            />
            <span className="permission-item-label">
              Use role defaults
              {isSelf && <small className="muted" style={{ marginLeft: '0.4rem' }}>(you cannot restrict your own account)</small>}
            </span>
          </label>

          {loading ? (
            <p className="muted"><span className="spinner" /> Loading permissions…</p>
          ) : (
            <div className="role-permission-groups">
              {groups.map(([group, rows]) => (
                <section key={group} className="role-permission-group">
                  <div className="role-group-head">
                    <span className="role-group-title">{group}</span>
                    <span className="role-group-count">
                      {rows.filter((p) => effective.includes(p.code)).length}/{rows.length}
                    </span>
                  </div>
                  <div className="permission-grid">
                    {rows.map((permission) => {
                      const isChecked = effective.includes(permission.code);
                      return (
                        <label
                          key={permission.code}
                          className={`permission-item${isChecked ? ' is-checked' : ''}${useRoleDefaults || busy || isSelf ? ' is-disabled' : ''}`}
                          title={`${permission.description ?? permission.code} (${permission.code})`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={useRoleDefaults || busy || isSelf}
                            onChange={() => toggle(permission.code)}
                          />
                          <span className="permission-item-label">{permission.name || permission.code}</span>
                        </label>
                      );
                    })}
                  </div>
                </section>
              ))}
              {groups.length === 0 && <p className="muted">No permissions were returned by the server.</p>}
            </div>
          )}

          <div className="field">
            <label>Admin Password (re-auth) *</label>
            <input
              type="password"
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
              autoComplete="off"
              disabled={busy}
              className={submitAttempted && !adminPassword.trim() ? 'input-error' : ''}
            />
            <small className="muted" style={{ fontSize: 'var(--text-xs)' }}>
              {effective.length} permission{effective.length === 1 ? '' : 's'} will apply after saving.
            </small>
          </div>
        </div>

        <div className="modal-actions role-permissions-footer">
          <button type="button" className="btn-ghost btn-md" onClick={onClose} disabled={busy}>Cancel</button>
          <button
            type="button"
            className="btn-primary btn-md"
            onClick={submit}
            disabled={busy || loading || isSelf}
          >
            {busy ? 'Saving…' : useRoleDefaults ? 'Reset to Role Defaults' : 'Save Permissions'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export default UserPermissionsModal;
