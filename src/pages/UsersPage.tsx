import { useEffect, useState } from 'react';
import { Lock, Plus, Shield, Users } from 'lucide-react';
import type { PublicUser, UserRole } from '../../shared/types';
import { ApiError, apiRequest } from '../lib/api';
import { useTaraStore } from '../store/useTaraStore';

const ROLES: UserRole[] = ['Administrator', 'Mission Operator', 'Researcher', 'Viewer'];

const RBAC_MATRIX: Array<{ role: UserRole; permissions: string }> = [
  {
    role: 'Administrator',
    permissions: 'Full system access, user/role provisioning, camera deletion, experiments, alerts, settings.',
  },
  {
    role: 'Mission Operator',
    permissions: 'Live monitoring, experiment CRUD, manual step confirmation, alert acknowledgement/resolution, settings.',
  },
  {
    role: 'Researcher',
    permissions: 'Dataset management, sample annotation, recordings upload, verification reset, analytics export.',
  },
  {
    role: 'Viewer',
    permissions: 'Read-only access to mission telemetry, recordings, alerts, and analytics dashboards.',
  },
];

export function UsersPage() {
  const { user: currentUser } = useTaraStore();
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Create user form
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [callsign, setCallsign] = useState('');
  const [role, setRole] = useState<UserRole>('Mission Operator');
  const [creating, setCreating] = useState(false);

  const loadUsers = async () => {
    try {
      const res = await apiRequest<{ users: PublicUser[] }>('/api/users');
      setUsers(res.users);
      setForbidden(false);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setForbidden(true);
      } else {
        setError(err instanceof Error ? err.message : 'Unable to load operator directory.');
      }
    }
  };

  useEffect(() => {
    void loadUsers();
  }, []);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ user: PublicUser }>('/api/users', {
        method: 'POST',
        body: JSON.stringify({ name, email, password, callsign, role }),
      });
      setUsers((prev) => [...prev, res.user]);
      setName('');
      setEmail('');
      setPassword('');
      setCallsign('');
      setMessage(`Provisioned account for ${res.user.name} (${res.user.role}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create user.');
    } finally {
      setCreating(false);
    }
  };

  const handleUpdateUser = async (id: string, patch: { role?: UserRole; active?: boolean }) => {
    try {
      const res = await apiRequest<{ user: PublicUser }>(`/api/users/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setUsers((prev) => prev.map((u) => (u.id === id ? res.user : u)));
      setMessage(`Updated operator access for ${res.user.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update operator.');
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#F37321]">
            SERVER-ENFORCED RBAC · IDENTITY &amp; CLEARANCE
          </p>
          <h1 className="font-display text-2xl font-semibold text-white mt-1">
            User &amp; Access Management
          </h1>
        </div>
        <div className="font-mono text-xs text-[#94A3B8]">
          ACTIVE CLEARANCE: <span className="text-[#F37321] uppercase">{currentUser?.role}</span>
        </div>
      </section>

      {forbidden ? (
        <section className="bg-[#0A0B0E] border border-[#F59E0B]/40 p-6 flex items-start gap-4">
          <Lock className="w-5 h-5 text-[#F59E0B] shrink-0 mt-0.5" />
          <div>
            <h2 className="font-display text-lg text-white font-medium">
              Administrator Clearance Required (HTTP 403 Enforced by Server)
            </h2>
            <p className="text-sm text-[#94A3B8] mt-1">
              Your current role ({currentUser?.role}) does not have permission to view or modify the
              operator roster. User provisioning endpoints are strictly enforced server-side.
            </p>
          </div>
        </section>
      ) : (
        <>
          {error && (
            <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 px-4 py-2.5 text-xs text-[#FCA5A5]">
              {error}
            </div>
          )}
          {message && (
            <div className="bg-[#22C55E]/10 border border-[#22C55E]/40 px-4 py-2.5 text-xs text-[#86EFAC]">
              {message}
            </div>
          )}

          {/* Create Operator Form */}
          <form
            onSubmit={handleCreateUser}
            className="bg-[#0A0B0E] border border-[#22252E] p-5 space-y-3"
          >
            <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-[#F37321]">
              Provision New Operator Account
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Full Name"
                className="bg-[#000000] border border-[#22252E] px-3 py-2 text-xs text-white outline-none focus:border-[#F37321]"
              />
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operator@bas.gov.in"
                className="bg-[#000000] border border-[#22252E] px-3 py-2 text-xs text-white outline-none focus:border-[#F37321]"
              />
              <input
                required
                type="password"
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password (min 8 chars)"
                className="bg-[#000000] border border-[#22252E] px-3 py-2 text-xs text-white outline-none focus:border-[#F37321]"
              />
              <input
                value={callsign}
                onChange={(e) => setCallsign(e.target.value)}
                placeholder="Callsign (e.g. CAPCOM-03)"
                className="bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white outline-none"
              />
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as UserRole)}
                className="bg-[#000000] border border-[#22252E] px-2.5 py-2 text-xs font-mono text-white"
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={creating}
                className="btn-hud-primary justify-center py-2"
              >
                <Plus className="w-3.5 h-3.5" /> Add User
              </button>
            </div>
          </form>

          {/* Operator Roster Table */}
          <section className="bg-[#0A0B0E] border border-[#22252E] p-5">
            <h2 className="font-display text-lg text-white font-medium flex items-center gap-2 border-b border-[#22252E] pb-3 mb-3">
              <Users className="w-4 h-4 text-[#F37321]" /> Registered Personnel ({users.length})
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#22252E] font-mono text-[10px] uppercase text-[#64748B]">
                    <th className="py-2.5 pr-3">Operator</th>
                    <th className="py-2.5 pr-3">Callsign</th>
                    <th className="py-2.5 pr-3">Role Clearance</th>
                    <th className="py-2.5 pr-3">Status</th>
                    <th className="py-2.5">Access Control</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#22252E]/70">
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td className="py-3 pr-3">
                        <div className="text-white font-medium">{u.name}</div>
                        <div className="text-[#64748B] font-mono text-[11px]">{u.email}</div>
                      </td>
                      <td className="py-3 pr-3 font-mono text-[#F37321]">{u.callsign}</td>
                      <td className="py-3 pr-3">
                        <select
                          value={u.role}
                          onChange={(e) =>
                            void handleUpdateUser(u.id, { role: e.target.value as UserRole })
                          }
                          className="bg-[#000000] border border-[#22252E] px-2.5 py-1.5 text-xs font-mono text-white"
                        >
                          {ROLES.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3 pr-3 font-mono uppercase">
                        <span className={u.active ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                          {u.active ? 'Active' : 'Suspended'}
                        </span>
                      </td>
                      <td className="py-3">
                        <button
                          type="button"
                          onClick={() => void handleUpdateUser(u.id, { active: !u.active })}
                          className="btn-hud-secondary py-1 px-3 text-[11px]"
                        >
                          {u.active ? 'Suspend' : 'Reactivate'}
                        </button>
                      </td>
                    </tr>
                  ))}
                  {users.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-[#64748B]">
                        No persisted user records yet. Use the form above or register an operator account on /auth.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {/* RBAC Matrix Reference */}
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5">
        <h2 className="font-display text-base text-white font-medium flex items-center gap-2 border-b border-[#22252E] pb-3 mb-3">
          <Shield className="w-4 h-4 text-[#F37321]" /> TARA Role-Based Access Control Matrix
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {RBAC_MATRIX.map((row) => (
            <div key={row.role} className="bg-[#000000] border border-[#22252E] p-3.5">
              <p className="font-mono text-xs text-[#F37321] uppercase">{row.role}</p>
              <p className="text-xs text-[#94A3B8] mt-1">{row.permissions}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
