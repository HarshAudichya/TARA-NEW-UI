import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Camera,
  CheckCircle2,
  Cpu,
  Database,
  FlaskConical,
  Radio,
  ShieldCheck,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  ActivityEventRecord,
  AlertRecord,
  ExperimentRecord,
  MissionRecord,
  SystemHealthStatus,
  VerificationRunState,
} from '../../shared/types';
import { apiRequest } from '../lib/api';
import { useTaraStore } from '../store/useTaraStore';

interface DashboardOverviewResponse {
  mission: MissionRecord;
  activeExperiment: ExperimentRecord;
  verificationRun: VerificationRunState;
  health: SystemHealthStatus;
  summary: {
    totalExperiments: number;
    activeCameras: number;
    totalCameras: number;
    activeAstronautCount: number;
    openAlertsCount: number;
    totalActivitiesLogged: number;
    deviationsCount: number;
    completionPct: number;
  };
  recentActivities: ActivityEventRecord[];
  recentAlerts: AlertRecord[];
  activityDistribution: Array<{ activity: string; count: number }>;
  fpsHistory: Array<{ timestamp: string; fps: number; latencyMs: number }>;
}

const SEVERITY_TEXT_COLOR: Record<string, string> = {
  Critical: 'text-[#EF4444]',
  High: 'text-[#F87171]',
  Medium: 'text-[#F59E0B]',
  Low: 'text-[#F37321]',
  Informational: 'text-[#94A3B8]',
};

export function DashboardPage() {
  const { liveActivities, liveAlerts, liveRuns, health: liveHealth } = useTaraStore();
  const [data, setData] = useState<DashboardOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await apiRequest<DashboardOverviewResponse>('/api/dashboard/overview');
        if (active) {
          setData(res);
          setError(null);
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    const timer = window.setInterval(load, 12000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const currentRun = useMemo(() => {
    if (!data?.activeExperiment) return data?.verificationRun;
    return liveRuns[data.activeExperiment.id] || data.verificationRun;
  }, [data, liveRuns]);

  const mergedActivities = useMemo(() => {
    const initial = data?.recentActivities || [];
    const seen = new Set<string>();
    const combined: ActivityEventRecord[] = [];
    for (const item of [...liveActivities, ...initial]) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        combined.push(item);
      }
    }
    return combined.slice(0, 12);
  }, [data?.recentActivities, liveActivities]);

  const mergedAlerts = useMemo(() => {
    const initial = data?.recentAlerts || [];
    const seen = new Set<string>();
    const combined: AlertRecord[] = [];
    for (const item of [...liveAlerts, ...initial]) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        combined.push(item);
      }
    }
    return combined.slice(0, 6);
  }, [data?.recentAlerts, liveAlerts]);

  const activeHealth = liveHealth || data?.health;

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="h-24 bg-[#0A0B0E] border border-[#22252E] animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 bg-[#0A0B0E] border border-[#22252E]" />
          ))}
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-[#0A0B0E] border border-[#EF4444]/40 p-6 text-sm text-[#FCA5A5]">
        {error}
      </div>
    );
  }

  if (!data) return null;

  const openAlertsCount = mergedAlerts.filter((a) => a.status === 'Open').length || data.summary.openAlertsCount;
  const completionPct = currentRun?.overallCompletionPct ?? data.summary.completionPct;
  const currentStep = currentRun?.steps[currentRun.currentStepIndex];

  return (
    <div className="space-y-6">
      {/* Mission Overview Strip */}
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5 lg:p-6">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] tracking-[0.2em] uppercase text-[#F37321]">
              BHARATIYA ANTARIKSH STATION · ACTIVE MISSION TELEMETRY
            </p>
            <h1 className="font-display text-2xl lg:text-3xl font-semibold text-white tracking-tight mt-1">
              {data.mission.code} — {data.mission.name}
            </h1>
            <p className="text-sm text-[#94A3B8] mt-1 font-mono tabular-nums">
              Module: {data.mission.stationModule} · Orbit {data.mission.orbitAltitudeKm} km · Inclination {data.mission.inclinationDeg}° · Crew: {data.mission.activeAstronauts.join(', ')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Link to="/monitoring" className="btn-hud-primary">
              Open Live Monitoring <ArrowRight className="w-3.5 h-3.5" />
            </Link>
            <Link to="/verification" className="btn-hud-secondary">
              Verify Procedures
            </Link>
          </div>
        </div>
      </section>

      {/* Primary KPI Grid — Flat Aerospace Hairline Cells */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
          <div className="flex items-center justify-between text-[#94A3B8] text-xs font-mono uppercase tracking-[0.14em]">
            <span>Active Experiment</span>
            <FlaskConical className="w-4 h-4 text-[#F37321]" />
          </div>
          <p className="font-mono tabular-nums text-2xl font-semibold text-white mt-3">
            {completionPct}%
          </p>
          <p className="text-xs text-[#94A3B8] mt-1 truncate">
            {data.activeExperiment?.code} · {data.activeExperiment?.name}
          </p>
          <div className="mt-3 h-1 w-full bg-[#14161D] overflow-hidden">
            <div
              className="h-full bg-[#F37321] transition-all duration-300"
              style={{ width: `${completionPct}%` }}
            />
          </div>
        </div>

        <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
          <div className="flex items-center justify-between text-[#94A3B8] text-xs font-mono uppercase tracking-[0.14em]">
            <span>Active Cameras / Crew</span>
            <Camera className="w-4 h-4 text-[#D4D4D8]" />
          </div>
          <p className="font-mono tabular-nums text-2xl font-semibold text-white mt-3">
            {data.summary.activeCameras}/{data.summary.totalCameras}{' '}
            <span className="text-sm font-normal text-[#64748B]">CAM</span> ·{' '}
            {data.summary.activeAstronautCount}{' '}
            <span className="text-sm font-normal text-[#64748B]">CREW</span>
          </p>
          <p className="text-xs text-[#94A3B8] mt-1 font-mono tabular-nums">
            {data.summary.totalActivitiesLogged + liveActivities.length} activity events indexed
          </p>
        </div>

        <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
          <div className="flex items-center justify-between text-[#94A3B8] text-xs font-mono uppercase tracking-[0.14em]">
            <span>Open Alerts</span>
            <AlertTriangle className="w-4 h-4 text-[#F59E0B]" />
          </div>
          <p className="font-mono tabular-nums text-2xl font-semibold text-white mt-3">
            {openAlertsCount}
          </p>
          <p className="text-xs text-[#94A3B8] mt-1 font-mono tabular-nums">
            Deviations on active run: {currentRun?.deviationsCount ?? 0}
          </p>
        </div>

        <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
          <div className="flex items-center justify-between text-[#94A3B8] text-xs font-mono uppercase tracking-[0.14em]">
            <span>Inference Throughput</span>
            <Cpu className="w-4 h-4 text-[#22C55E]" />
          </div>
          <p className="font-mono tabular-nums text-2xl font-semibold text-white mt-3">
            {activeHealth?.processingFps?.toFixed(1) || '0.0'}{' '}
            <span className="text-sm font-normal text-[#64748B]">FPS</span>
          </p>
          <p className="text-xs text-[#94A3B8] mt-1 font-mono tabular-nums">
            Latency {activeHealth?.inferenceLatencyMs ?? 0} ms · FastAPI:{' '}
            <span className={activeHealth?.aiService.status === 'Online' ? 'text-[#22C55E]' : 'text-[#F59E0B]'}>
              {activeHealth?.aiService.status === 'Online' ? 'Online' : 'Fallback/Demo'}
            </span>
          </p>
        </div>
      </section>

      {/* Main Operational Split: Active Experiment Verification + System Health */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Active Experiment Procedural Verification */}
        <div className="xl:col-span-7 bg-[#0A0B0E] border border-[#22252E] p-5">
          <div className="flex items-center justify-between border-b border-[#22252E] pb-3">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#64748B]">
                VERIFY STAGE · PROCEDURAL WORKFLOW
              </p>
              <h2 className="font-display text-lg font-medium text-white mt-0.5">
                {currentRun?.experimentCode} — {currentRun?.experimentName}
              </h2>
            </div>
            <Link
              to="/verification"
              className="text-xs font-mono uppercase tracking-[0.12em] text-[#F37321] hover:text-white transition-colors"
            >
              Inspect Run →
            </Link>
          </div>

          {currentRun ? (
            <div className="mt-4 divide-y divide-[#22252E]">
              {currentRun.steps.map((step) => {
                const isActive = step.order - 1 === currentRun.currentStepIndex;
                const statusColor =
                  step.status === 'Completed'
                    ? 'text-[#22C55E]'
                    : step.status === 'Deviated'
                      ? 'text-[#EF4444]'
                      : step.status === 'In Progress' || step.status === 'Awaiting Confirmation'
                        ? 'text-[#F37321]'
                        : 'text-[#64748B]';

                return (
                  <div
                    key={step.stepId}
                    className={`py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                      isActive ? 'bg-[#14161D]/60 -mx-5 px-5' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-sm text-white">
                        <span className="font-mono text-xs text-[#64748B] tabular-nums">
                          {String(step.order).padStart(2, '0')}
                        </span>
                        <span className="font-medium truncate">{step.title}</span>
                      </div>
                      <p className="text-xs text-[#94A3B8] mt-0.5 truncate">
                        Expected: {step.expectedActivity} · {step.explanation}
                      </p>
                    </div>
                    <div className="flex items-center gap-4 shrink-0 font-mono text-xs tabular-nums">
                      <span className="text-[#94A3B8]">
                        {Math.round(step.verificationConfidence * 100)}%
                      </span>
                      <span className={`uppercase tracking-[0.1em] ${statusColor}`}>
                        {step.status}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-[#94A3B8] mt-4">No active verification run initialized.</p>
          )}

          {currentStep && (
            <div className="mt-4 pt-3 border-t border-[#22252E] flex items-center justify-between text-xs font-mono text-[#94A3B8]">
              <span>
                ACTIVE TARGET: STEP {currentStep.order} ({currentStep.expectedActivity})
              </span>
              <span className="text-[#F37321] uppercase">
                SOURCE: {currentRun?.source.toUpperCase()}
              </span>
            </div>
          )}
        </div>

        {/* System Health & Architecture Status Matrix */}
        <div className="xl:col-span-5 bg-[#0A0B0E] border border-[#22252E] p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between border-b border-[#22252E] pb-3">
              <div>
                <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#64748B]">
                  INFRASTRUCTURE TELEMETRY
                </p>
                <h2 className="font-display text-lg font-medium text-white mt-0.5">
                  System Health Matrix
                </h2>
              </div>
              <Link
                to="/settings"
                className="text-xs font-mono uppercase tracking-[0.12em] text-[#F37321] hover:text-white transition-colors"
              >
                Configure →
              </Link>
            </div>

            <div className="mt-4 divide-y divide-[#22252E] text-sm">
              <div className="py-3 flex items-center justify-between">
                <span className="flex items-center gap-2 text-[#CBD5E1]">
                  <ShieldCheck className="w-4 h-4 text-[#F37321]" /> Node.js API & Socket.IO
                </span>
                <span className="font-mono text-xs text-[#22C55E] uppercase">
                  {activeHealth?.backend || 'Operational'}
                </span>
              </div>
              <div className="py-3 flex items-center justify-between">
                <span className="flex items-center gap-2 text-[#CBD5E1]">
                  <Database className="w-4 h-4 text-[#D4D4D8]" /> Persistence Layer
                </span>
                <span className="font-mono text-xs text-[#CBD5E1]">
                  {activeHealth?.database.mode || 'Embedded JSON Store'} ·{' '}
                  <span className="text-[#22C55E]">{activeHealth?.database.status || 'Connected'}</span>
                </span>
              </div>
              <div className="py-3 flex items-center justify-between">
                <span className="flex items-center gap-2 text-[#CBD5E1]">
                  <Radio className="w-4 h-4 text-[#F37321]" /> FastAPI Vision Service
                </span>
                <span
                  className={`font-mono text-xs ${
                    activeHealth?.aiService.status === 'Online' ? 'text-[#22C55E]' : 'text-[#F59E0B]'
                  }`}
                >
                  {activeHealth?.aiService.status || 'Offline (Fallback/Demo Available)'}
                </span>
              </div>
              <div className="py-3 flex items-center justify-between">
                <span className="flex items-center gap-2 text-[#CBD5E1]">
                  <Activity className="w-4 h-4 text-[#F37321]" /> Active Recognition Model
                </span>
                <span className="font-mono text-xs text-[#94A3B8]">
                  {activeHealth?.aiService.activeModel || 'tara-temporal-lstm-v1-baseline'}
                </span>
              </div>
              <div className="py-3 flex items-center justify-between">
                <span className="flex items-center gap-2 text-[#CBD5E1]">
                  <Users className="w-4 h-4 text-[#D4D4D8]" /> Uptime & Streams
                </span>
                <span className="font-mono text-xs text-[#CBD5E1] tabular-nums">
                  {Math.floor((activeHealth?.uptimeSec || 0) / 60)}m {(activeHealth?.uptimeSec || 0) % 60}s ·{' '}
                  {activeHealth?.activeStreams ?? 0} active
                </span>
              </div>
            </div>
          </div>

          <div className="mt-4 pt-4 border-t border-[#22252E] bg-[#000000] p-3.5 text-xs text-[#94A3B8] leading-relaxed">
            Honest Telemetry Mode: When the external Python FastAPI YOLOv8/MediaPipe microservice is offline, TARA executes browser pixel-motion analysis for live cameras/uploads or explicitly tagged synthetic Demo Mode streams.
          </div>
        </div>
      </section>

      {/* Bottom Operational Row: Activity Frequency Chart + Recent Activities + Recent Alerts */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-5 bg-[#0A0B0E] border border-[#22252E] p-5">
          <div className="flex items-center justify-between border-b border-[#22252E] pb-3 mb-4">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#64748B]">
                OBSERVED DISTRIBUTION
              </p>
              <h2 className="font-display text-lg font-medium text-white mt-0.5">
                Activity Frequency
              </h2>
            </div>
            <Link
              to="/analytics"
              className="text-xs font-mono uppercase tracking-[0.12em] text-[#F37321] hover:text-white"
            >
              Analytics →
            </Link>
          </div>
          <div className="h-64 w-full">
            {data.activityDistribution.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={data.activityDistribution}
                  layout="vertical"
                  margin={{ top: 4, right: 16, left: 10, bottom: 4 }}
                >
                  <CartesianGrid stroke="#22252E" strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" stroke="#64748B" fontSize={11} />
                  <YAxis
                    type="category"
                    dataKey="activity"
                    width={135}
                    stroke="#94A3B8"
                    fontSize={11}
                    tickFormatter={(v: string) => (v.length > 20 ? `${v.slice(0, 19)}…` : v)}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#000000',
                      borderColor: '#22252E',
                      fontSize: '12px',
                      color: '#F8FAFC',
                    }}
                  />
                  <Bar dataKey="count" fill="#F37321" radius={[0, 2, 2, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-sm text-[#64748B]">
                No activity events recorded yet. Start Live Monitoring to collect telemetry.
              </div>
            )}
          </div>
        </div>

        {/* Real-Time Activity Timeline */}
        <div className="xl:col-span-4 bg-[#0A0B0E] border border-[#22252E] p-5">
          <div className="flex items-center justify-between border-b border-[#22252E] pb-3">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#64748B]">
                UNDERSTAND STAGE
              </p>
              <h2 className="font-display text-lg font-medium text-white mt-0.5">
                Activity Timeline
              </h2>
            </div>
            <Link
              to="/activities"
              className="text-xs font-mono uppercase tracking-[0.12em] text-[#F37321] hover:text-white"
            >
              All Logs →
            </Link>
          </div>
          <div className="mt-3 divide-y divide-[#22252E] max-h-64 overflow-y-auto pr-1">
            {mergedActivities.map((act) => (
              <div key={act.id} className="py-2.5 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm text-white font-medium truncate">{act.activity}</p>
                  <p className="text-xs text-[#94A3B8] truncate mt-0.5">{act.summary}</p>
                </div>
                <div className="text-right font-mono text-[11px] tabular-nums shrink-0">
                  <div className="text-[#F37321]">{Math.round(act.confidence * 100)}%</div>
                  <div className="text-[#64748B] uppercase">{act.source}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Recent Alerts */}
        <div className="xl:col-span-3 bg-[#0A0B0E] border border-[#22252E] p-5">
          <div className="flex items-center justify-between border-b border-[#22252E] pb-3">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#64748B]">
                ALERT STAGE
              </p>
              <h2 className="font-display text-lg font-medium text-white mt-0.5">
                Recent Incidents
              </h2>
            </div>
            <Link
              to="/alerts"
              className="text-xs font-mono uppercase tracking-[0.12em] text-[#F37321] hover:text-white"
            >
              Queue →
            </Link>
          </div>
          <div className="mt-3 divide-y divide-[#22252E] max-h-64 overflow-y-auto pr-1">
            {mergedAlerts.map((alert) => (
              <Link
                key={alert.id}
                to="/alerts"
                className="block py-2.5 hover:bg-[#14161D]/60 -mx-2 px-2 transition-colors"
              >
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className={SEVERITY_TEXT_COLOR[alert.severity] || 'text-[#94A3B8]'}>
                    {alert.severity.toUpperCase()} · {alert.alertCode}
                  </span>
                  <span className="text-[#64748B] uppercase">{alert.status}</span>
                </div>
                <p className="text-xs text-white font-medium mt-1 truncate">{alert.title}</p>
              </Link>
            ))}
            {mergedAlerts.length === 0 && (
              <div className="py-8 flex flex-col items-center text-center text-xs text-[#64748B] gap-2">
                <CheckCircle2 className="w-5 h-5 text-[#22C55E]" />
                No active deviations or incidents logged.
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
