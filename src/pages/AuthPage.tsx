import { ArrowLeft, KeyRound, ShieldCheck, UserPlus } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { PublicUser, UserRole } from '../../shared/types';
import { apiRequest, ApiError } from '../lib/api';
import { useTaraStore } from '../store/useTaraStore';

type AuthMode = 'login' | 'register' | 'bootstrap';

const HERO_NEBULA_IMG = '/src/assets/images/tara_hero_nebula_1795816719039.jpg';

export function AuthPage() {
  const navigate = useNavigate();
  const { user, setSession } = useTaraStore();

  const [mode, setMode] = useState<AuthMode>('login');
  const [adminClaimed, setAdminClaimed] = useState(true);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [callsign, setCallsign] = useState('BAS-OP-01');
  const [role, setRole] = useState<UserRole>('Mission Operator');
  const [demoRole, setDemoRole] = useState<UserRole>('Administrator');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (user) {
      navigate('/dashboard', { replace: true });
      return;
    }
    apiRequest<{ adminClaimed: boolean; hasUsers: boolean }>('/api/auth/status')
      .then((res) => {
        setAdminClaimed(res.adminClaimed);
        if (!res.adminClaimed) {
          setDemoRole('Administrator');
        } else {
          setDemoRole('Mission Operator');
        }
      })
      .catch(() => {
        // default safe state
      });
  }, [user, navigate]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      if (mode === 'login') {
        const res = await apiRequest<{ user: PublicUser; token: string }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setSession(res.user, res.token, false);
        navigate('/dashboard');
      } else if (mode === 'register') {
        const res = await apiRequest<{ user: PublicUser; token: string }>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ name, email, password, role, callsign }),
        });
        setSession(res.user, res.token, false);
        navigate('/dashboard');
      } else {
        const res = await apiRequest<{ user: PublicUser; token: string }>('/api/auth/bootstrap-admin', {
          method: 'POST',
          body: JSON.stringify({ name, email, password }),
        });
        setSession(res.user, res.token, false);
        navigate('/dashboard');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication request failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleDemoAccess = async () => {
    setError('');
    setLoading(true);
    try {
      const res = await apiRequest<{ user: PublicUser; token: string; isDemoSession: boolean }>(
        '/api/auth/demo',
        {
          method: 'POST',
          body: JSON.stringify({ role: demoRole }),
        }
      );
      setSession(res.user, res.token, res.isDemoSession);
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to start demo mission session.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen bg-[#000000] text-white flex flex-col overflow-hidden">
      {/* Subtle Cosmic Backdrop */}
      <div className="pointer-events-none fixed inset-0 z-0">
        <img
          src={HERO_NEBULA_IMG}
          alt=""
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover opacity-22"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-black/80 via-black/85 to-black" />
      </div>

      <header className="relative z-10 border-b border-white/10 bg-black/80 backdrop-blur-md px-6 py-4 lg:px-10">
        <div className="mx-auto flex max-w-6xl items-center justify-between">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-xs font-medium tracking-[0.06em] text-zinc-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to TARA
          </Link>
          <span className="font-wordmark text-sm tracking-[0.14em] text-white">TARA</span>
          <span className="hidden font-mono text-[11px] tracking-[0.18em] text-[#F37321] uppercase sm:inline">
            BAS Access Gateway
          </span>
        </div>
      </header>

      <main className="relative z-10 mx-auto flex flex-1 w-full max-w-5xl items-center justify-center px-6 py-12">
        <div className="grid w-full gap-6 lg:grid-cols-12">
          {/* Left Panel: Mission Control Credential Form */}
          <div className="relative border border-white/12 bg-[#0A0B0E]/92 backdrop-blur-md p-8 lg:col-span-7">
            <div className="pointer-events-none absolute top-0 left-0 h-4 w-4 border-t border-l border-[#F37321]" />
            <div className="pointer-events-none absolute right-0 bottom-0 h-4 w-4 border-r border-b border-[#F37321]" />

            <div className="font-mono text-[11px] tracking-[0.2em] text-[#F37321] uppercase">
              Operator Authentication
            </div>
            <h1 className="mt-2.5 text-2xl font-light text-white">
              {mode === 'login'
                ? 'Sign in to TARA Mission Control'
                : mode === 'register'
                  ? 'Register Operator Account'
                  : 'Claim First-Run Administrator'}
            </h1>
            <p className="mt-1.5 text-sm font-light text-zinc-400">
              JWT-authenticated sessions with server-enforced Role-Based Access Control.
            </p>

            {/* Mode Switcher */}
            <div className="mt-6 flex flex-wrap gap-2 border-b border-white/10 pb-4">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError('');
                }}
                className={`px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'login'
                    ? 'bg-[#F37321] text-black font-semibold'
                    : 'border border-white/15 bg-black text-zinc-300 hover:border-white/35'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError('');
                }}
                className={`px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'register'
                    ? 'bg-[#F37321] text-black font-semibold'
                    : 'border border-white/15 bg-black text-zinc-300 hover:border-white/35'
                }`}
              >
                Create Account
              </button>
              {!adminClaimed && (
                <button
                  type="button"
                  onClick={() => {
                    setMode('bootstrap');
                    setError('');
                  }}
                  className={`px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    mode === 'bootstrap'
                      ? 'bg-[#F37321] text-black font-semibold'
                      : 'border border-amber-500/40 bg-amber-500/10 text-amber-300 hover:border-amber-400'
                  }`}
                >
                  First-Run Admin Setup
                </button>
              )}
            </div>

            {error && (
              <div
                role="alert"
                className="mt-5 border border-red-500/50 bg-red-950/40 px-4 py-3 text-sm text-red-200"
              >
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              {(mode === 'register' || mode === 'bootstrap') && (
                <div>
                  <label htmlFor="auth-name" className="block text-xs font-medium text-zinc-300">
                    Full Name
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Dr. Vikram Menon"
                    className="mt-1.5 w-full border border-white/15 bg-black px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:border-[#F37321] focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="block text-xs font-medium text-zinc-300">
                  Operator Email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="operator@bas-tara.org"
                  className="mt-1.5 w-full border border-white/15 bg-black px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:border-[#F37321] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="auth-password" className="block text-xs font-medium text-zinc-300">
                  Password {mode !== 'login' && <span className="text-zinc-500">(minimum 8 characters)</span>}
                </label>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={mode === 'login' ? 1 : 8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="mt-1.5 w-full border border-white/15 bg-black px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:border-[#F37321] focus:outline-none"
                />
              </div>

              {mode === 'register' && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="auth-role" className="block text-xs font-medium text-zinc-300">
                      Operational Role
                    </label>
                    <select
                      id="auth-role"
                      value={role}
                      onChange={(e) => setRole(e.target.value as UserRole)}
                      className="mt-1.5 w-full border border-white/15 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#F37321] focus:outline-none"
                    >
                      <option value="Mission Operator">Mission Operator</option>
                      <option value="Researcher">Researcher</option>
                      <option value="Viewer">Viewer</option>
                      {!adminClaimed && <option value="Administrator">Administrator</option>}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="auth-callsign" className="block text-xs font-medium text-zinc-300">
                      Flight Callsign
                    </label>
                    <input
                      id="auth-callsign"
                      type="text"
                      value={callsign}
                      onChange={(e) => setCallsign(e.target.value)}
                      className="mt-1.5 w-full border border-white/15 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#F37321] focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="btn-hud-primary mt-2 w-full justify-center py-3 disabled:opacity-50"
              >
                {mode === 'login' ? (
                  <>
                    <KeyRound className="h-4 w-4" aria-hidden="true" />
                    {loading ? 'Authenticating...' : 'Authenticate & Enter Console'}
                  </>
                ) : (
                  <>
                    <UserPlus className="h-4 w-4" aria-hidden="true" />
                    {loading
                      ? 'Provisioning Account...'
                      : mode === 'bootstrap'
                        ? 'Claim Administrator & Enter'
                        : 'Create Operator Account'}
                  </>
                )}
              </button>
            </form>
          </div>

          {/* Right Panel: Demo Operational Sandbox + Role Matrix */}
          <div className="flex flex-col justify-between border border-white/12 bg-[#0F1117]/92 backdrop-blur-md p-8 lg:col-span-5">
            <div>
              <div className="flex items-center gap-2 font-mono text-[11px] tracking-[0.18em] text-[#F37321] uppercase">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                Evaluative Demo Access
              </div>
              <h2 className="mt-2.5 text-xl font-light text-white">
                Instant Mission Control Preview
              </h2>
              <p className="mt-2 text-sm font-light leading-relaxed text-zinc-400">
                Launch a server-signed temporary JWT session to inspect Live Monitoring, Experiment
                Verification, Alerts, Analytics, and Dataset Management immediately.
              </p>

              <div className="mt-5">
                <label htmlFor="demo-role-select" className="block text-xs font-medium text-zinc-300">
                  Demo Session Role
                </label>
                <select
                  id="demo-role-select"
                  value={demoRole}
                  onChange={(e) => setDemoRole(e.target.value as UserRole)}
                  className="mt-1.5 w-full border border-white/15 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#F37321] focus:outline-none"
                >
                  {!adminClaimed && <option value="Administrator">Administrator (Full Access)</option>}
                  <option value="Mission Operator">Mission Operator</option>
                  <option value="Researcher">Researcher</option>
                  <option value="Viewer">Viewer (Read-Only)</option>
                </select>
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={handleDemoAccess}
                className="spacehub-btn-frame mt-5 w-full"
              >
                <span className="spacehub-btn-inner py-3 text-xs tracking-[0.12em] uppercase">
                  <span>{loading ? 'Signing Session...' : 'Launch Demo Mission Session'}</span>
                  <span aria-hidden="true" className="text-[10px]">▸</span>
                </span>
              </button>
            </div>

            <div className="mt-8 border-t border-white/10 pt-5">
              <div className="font-mono text-[10px] tracking-[0.16em] text-zinc-500 uppercase">
                Server-Enforced RBAC Matrix
              </div>
              <dl className="mt-3 space-y-2 text-xs">
                <div className="flex justify-between gap-2">
                  <dt className="text-zinc-200 font-medium">Administrator</dt>
                  <dd className="text-zinc-500 text-right">Users, Cameras, Settings, All Ops</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-zinc-200 font-medium">Mission Operator</dt>
                  <dd className="text-zinc-500 text-right">Experiments, Verification, Alerts</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-zinc-200 font-medium">Researcher</dt>
                  <dd className="text-zinc-500 text-right">Datasets, Recordings, Analytics</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-zinc-200 font-medium">Viewer</dt>
                  <dd className="text-zinc-500 text-right">Read-only Mission Telemetry</dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
