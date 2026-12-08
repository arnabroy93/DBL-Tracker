import React, { useEffect, useState } from 'react';
import { UserPlus } from 'lucide-react';
import { UserRole } from '../types/index.ts';
import { apiFetch } from '../lib/api.ts';

interface UserItem {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  state: string | null;
  centre_code: string | null;
  is_active: boolean;
  last_login_at: string | null;
}

interface AuditLogItem {
  id: number;
  user_email: string | null;
  user_role: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  created_at: string;
}

export function UserManagementPage() {
  const [users, setUsers] = useState<UserItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('AE_MANAGER');
  const [state, setState] = useState('');
  const [centreCode, setCentreCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const loadAll = async () => {
    const [uRes, aRes] = await Promise.all([
      apiFetch<{ users: UserItem[] }>('/api/users'),
      apiFetch<{ logs: AuditLogItem[] }>('/api/audit-logs'),
    ]);
    setUsers(uRes.users);
    setAuditLogs(aRes.logs);
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({ name, email, password, role, state: state || null, centre_code: centreCode || null }),
      });
      setName('');
      setEmail('');
      setPassword('');
      setState('');
      setCentreCode('');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create user.');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleActive = async (u: UserItem) => {
    setError(null);
    try {
      await apiFetch(`/api/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !u.is_active }),
      });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update user.');
    }
  };

  const handleRoleChange = async (u: UserItem, nextRole: UserRole) => {
    setError(null);
    try {
      await apiFetch(`/api/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update role.');
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-xs text-red-800">{error}</div>
      )}

      {/* Create User Form */}
      <section className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-center gap-2 mb-4">
          <UserPlus className="w-4 h-4 text-teal-700" />
          <h2 className="text-sm font-bold text-slate-900">Create Platform User (Role-Based Access)</h2>
        </div>

        <form onSubmit={handleCreateUser} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Full Name"
            className="px-3 py-2 border border-slate-300 rounded-lg"
          />
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email (AE Email ID for AE_MEMBER)"
            className="px-3 py-2 border border-slate-300 rounded-lg"
          />
          <input
            type="password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password (min 8 chars)"
            className="px-3 py-2 border border-slate-300 rounded-lg"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as UserRole)}
            className="px-3 py-2 border border-slate-300 rounded-lg bg-white"
          >
            <option value="ADMIN">ADMIN</option>
            <option value="AE_MANAGER">AE_MANAGER</option>
            <option value="AE_MEMBER">AE_MEMBER</option>
          </select>
          <input
            type="text"
            value={state}
            onChange={(e) => setState(e.target.value)}
            placeholder="State (optional)"
            className="px-3 py-2 border border-slate-300 rounded-lg"
          />
          <button
            type="submit"
            disabled={creating}
            className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-lg cursor-pointer"
          >
            {creating ? 'Creating...' : 'Add User'}
          </button>
        </form>
      </section>

      {/* Users Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="text-sm font-bold text-slate-900">Registered Users</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-3 py-3 font-semibold">Name</th>
                <th className="px-3 py-3 font-semibold">Email</th>
                <th className="px-3 py-3 font-semibold">Role</th>
                <th className="px-3 py-3 font-semibold">State</th>
                <th className="px-3 py-3 font-semibold">Last Login</th>
                <th className="px-3 py-3 font-semibold">Status</th>
                <th className="px-3 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2.5 font-medium text-slate-900">{u.name}</td>
                  <td className="px-3 py-2.5 text-slate-700">{u.email}</td>
                  <td className="px-3 py-2.5">
                    <select
                      value={u.role}
                      onChange={(e) => handleRoleChange(u, e.target.value as UserRole)}
                      className="px-2 py-1 border border-slate-300 rounded bg-white text-xs"
                    >
                      <option value="ADMIN">ADMIN</option>
                      <option value="AE_MANAGER">AE_MANAGER</option>
                      <option value="AE_MEMBER">AE_MEMBER</option>
                    </select>
                  </td>
                  <td className="px-3 py-2.5 text-slate-600">{u.state || '—'}</td>
                  <td className="px-3 py-2.5 font-mono text-slate-600">{u.last_login_at || 'Never'}</td>
                  <td className="px-3 py-2.5 font-semibold">
                    {u.is_active ? <span className="text-emerald-700">Active</span> : <span className="text-red-700">Inactive</span>}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => handleToggleActive(u)}
                      className="text-teal-700 hover:text-teal-900 font-semibold cursor-pointer"
                    >
                      {u.is_active ? 'Deactivate' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Audit Logs */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="text-sm font-bold text-slate-900">Security & Data Audit Trail (Recent 200 Events)</h2>
        </div>
        <div className="overflow-x-auto max-h-80">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
              <tr>
                <th className="px-3 py-2.5 font-semibold">Timestamp</th>
                <th className="px-3 py-2.5 font-semibold">User</th>
                <th className="px-3 py-2.5 font-semibold">Role</th>
                <th className="px-3 py-2.5 font-semibold">Action</th>
                <th className="px-3 py-2.5 font-semibold">Entity</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {auditLogs.map((l) => (
                <tr key={l.id}>
                  <td className="px-3 py-2 font-mono text-slate-600 whitespace-nowrap">{l.created_at}</td>
                  <td className="px-3 py-2 text-slate-900">{l.user_email || 'System'}</td>
                  <td className="px-3 py-2 text-slate-600">{l.user_role || '—'}</td>
                  <td className="px-3 py-2 font-mono font-semibold text-teal-800">{l.action}</td>
                  <td className="px-3 py-2 text-slate-600">
                    {l.entity_type || '—'} {l.entity_id ? `#${l.entity_id}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
