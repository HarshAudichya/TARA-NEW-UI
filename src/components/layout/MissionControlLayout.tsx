import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  Camera,
  CheckSquare,
  Database,
  Film,
  FlaskConical,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { apiRequest } from '../../lib/api';
import { useTaraStore } from '../../store/useTaraStore';

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Overview', icon: LayoutDashboard },
  { to: '/monitoring', label: 'Live Monitoring', icon: Camera },
  { to: '/activities', label: 'Activity Recognition', icon: Activity },
  { to: '/experiments', label: 'Experiments', icon: FlaskConical },
  { to: '/verification', label: 'Verification', icon: CheckSquare },
  { to: '/alerts', label: 'Alerts', icon: AlertTriangle },
  { to: '/recordings', label: 'Recordings', icon: Film },
  { to: '/analytics', label: 'Analytics', icon: BarChart3 },
  { to: '/datasets', label: 'Dataset Manager', icon: Database },
  { to: '/settings', label: 'Settings', icon: Settings },
  { to: '/users', label: 'User Access', icon: Users },
];

export function MissionControlLayout() {
  const navigate = useNavigate();
  const { user, isDemoSession, socketConnected, health, unreadAlerts, clearSession, markAlertsRead } =
    useTaraStore();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [utcClock, setUtcClock] = useState(
    () => new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
  );

  useEffect(() => {
    const timer = setInterval(() => {
      setUtcClock(new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC');
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // clear local state regardless
    }
    clearSession();
    navigate('/auth');
  };

  return (
    <div className="flex min-h-screen bg-[#000000] text-white">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/75 lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar Navigation */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-white/10 bg-[#07080B] transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-white/10 px-5">
          <Link
            to="/"
            className="flex items-center gap-2.5 font-wordmark text-[15px] tracking-[0.16em] text-white"
          >
            <span className="h-2 w-2 bg-[#F37321]" aria-hidden="true" />
            TARA
          </Link>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation menu"
            className="text-zinc-400 hover:text-white lg:hidden cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav aria-label="Mission Control modules" className="flex-1 overflow-y-auto px-3 py-4 space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={() => setSidebarOpen(false)}
                className={({ isActive }) =>
                  `flex items-center justify-between px-3 py-2.5 text-[13px] transition-colors ${
                    isActive
                      ? 'bg-[#12141A] text-white font-medium border border-[#F37321]/55'
                      : 'text-zinc-400 hover:bg-white/[0.04] hover:text-white border border-transparent'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <span className="flex items-center gap-3 whitespace-nowrap">
                      <Icon
                        className={`h-4 w-4 shrink-0 ${isActive ? 'text-[#F37321]' : 'text-zinc-500'}`}
                        aria-hidden="true"
                      />
                      <span>{item.label}</span>
                    </span>
                    {item.to === '/alerts' && unreadAlerts > 0 && (
                      <span className="font-mono text-xs font-semibold text-[#F37321] tabular-nums">
                        {unreadAlerts}
                      </span>
                    )}
                  </>
                )}
              </NavLink>
            );
          })}
        </nav>

        <div className="border-t border-white/10 px-4 py-3.5 text-xs">
          <div className="font-mono text-[11px] text-zinc-500">
            {user?.callsign || 'OP-01'} · {user?.role}
          </div>
          <div className="mt-0.5 truncate text-sm font-medium text-white">{user?.name}</div>
          {isDemoSession && (
            <div className="mt-1 font-mono text-[10px] text-[#F37321] uppercase">
              Demo Session Active
            </div>
          )}
          <button
            type="button"
            onClick={handleLogout}
            className="mt-3 inline-flex w-full items-center justify-center gap-2 border border-white/15 bg-black px-3 py-2 text-xs text-zinc-300 hover:border-[#F37321] hover:text-white transition-colors cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Operational Top Header */}
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-white/10 bg-black/95 backdrop-blur-md px-4 lg:px-6">
          <div className="flex items-center gap-4 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation menu"
              className="border border-white/15 p-2 text-zinc-300 hover:text-white lg:hidden cursor-pointer"
            >
              <Menu className="h-5 w-5" />
            </button>

            <div className="flex items-center gap-3 text-xs font-mono truncate">
              <span className="text-zinc-500 hidden sm:inline">MISSION</span>
              <span className="font-semibold text-white">BAS-EXP-01</span>
              <span aria-hidden="true" className="text-zinc-700 hidden md:inline">/</span>
              <span className={`hidden md:inline ${socketConnected ? 'text-emerald-400' : 'text-[#F37321]'}`}>
                {socketConnected ? '● TELEMETRY LINKED' : '▲ RECONNECTING'}
              </span>
              <span aria-hidden="true" className="text-zinc-700 hidden xl:inline">/</span>
              <span className="hidden xl:inline text-zinc-500">
                AI SERVICE: {health?.aiService.status === 'Online' ? 'FASTAPI ONLINE' : 'LOCAL CV & DEMO'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-5 shrink-0">
            <span className="hidden font-mono text-xs text-zinc-400 tabular-nums sm:inline">
              {utcClock}
            </span>

            <button
              type="button"
              onClick={() => {
                markAlertsRead();
                navigate('/alerts');
              }}
              aria-label={`Notification center (${unreadAlerts} unread alerts)`}
              className="relative inline-flex items-center gap-2 border border-white/15 bg-[#0A0B0E] px-3 py-1.5 text-xs text-zinc-200 hover:border-[#F37321] transition-colors cursor-pointer"
            >
              <Bell className="h-3.5 w-3.5 text-[#F37321]" aria-hidden="true" />
              <span className="hidden sm:inline">Alerts</span>
              {unreadAlerts > 0 && (
                <span className="font-mono font-semibold text-[#F37321] tabular-nums">
                  {unreadAlerts}
                </span>
              )}
            </button>
          </div>
        </header>

        {/* Page Outlet */}
        <main className="flex-1 overflow-y-auto bg-[#000000] p-4 lg:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
