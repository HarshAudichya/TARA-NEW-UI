import { useEffect, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ExperimentRecord, MissionRecord } from '../../shared/types';
import { apiRequest, downloadAuthenticatedCsv } from '../lib/api';

interface AnalyticsPayload {
  activityAnalytics: Array<{
    activity: string;
    count: number;
    totalDurationSec: number;
    avgConfidencePct: number;
  }>;
  experimentAnalytics: {
    totalRuns: number;
    completedRuns: number;
    incompleteRuns: number;
    avgCompletionPct: number;
    totalDeviations: number;
    runsSummary: Array<{
      code: string;
      name: string;
      completionPct: number;
      deviations: number;
      status: string;
    }>;
  };
  alertAnalytics: {
    totalAlerts: number;
    bySeverity: Array<{ severity: string; count: number }>;
    byCategory: Array<{ category: string; count: number }>;
  };
  systemAnalytics: {
    avgFps: number;
    avgLatencyMs: number;
    processingFailures: number;
    camerasOnline: number;
    totalCameras: number;
    fpsTrend: Array<{ timestamp: string; fps: number; latencyMs: number }>;
  };
}

export function AnalyticsPage() {
  const [data, setData] = useState<AnalyticsPayload | null>(null);
  const [missions, setMissions] = useState<MissionRecord[]>([]);
  const [experiments, setExperiments] = useState<ExperimentRecord[]>([]);
  const [missionFilter, setMissionFilter] = useState('All');
  const [experimentFilter, setExperimentFilter] = useState('All');
  const [severityFilter, setSeverityFilter] = useState('All');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const [misRes, expRes] = await Promise.all([
          apiRequest<{ missions: MissionRecord[] }>('/api/missions'),
          apiRequest<{ experiments: ExperimentRecord[] }>('/api/experiments'),
        ]);
        setMissions(misRes.missions);
        setExperiments(expRes.experiments);
      } catch {
        // ignore
      }
    })();
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const qs = new URLSearchParams({
          missionId: missionFilter,
          experimentId: experimentFilter,
          severity: severityFilter,
        });
        const res = await apiRequest<AnalyticsPayload>(`/api/analytics?${qs.toString()}`);
        setData(res);
      } catch {
        // ignore
      }
    })();
  }, [missionFilter, experimentFilter, severityFilter]);

  const handleExportCsv = async () => {
    setExporting(true);
    try {
      await downloadAuthenticatedCsv('/api/analytics/export.csv', 'tara-mission-analytics.csv');
    } finally {
      setExporting(false);
    }
  };

  const handlePrintPdf = () => {
    window.print();
  };

  return (
    <div className="space-y-6">
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#F37321]">
            MISSION TELEMETRY INTELLIGENCE · COMPUTED FROM LIVE STORE
          </p>
          <h1 className="font-display text-2xl font-semibold text-white mt-1">
            Analytics &amp; Mission Reports
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 print:hidden">
          <button
            onClick={() => void handleExportCsv()}
            disabled={exporting}
            className="btn-hud-primary py-2"
          >
            <Download className="w-3.5 h-3.5" /> {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
          <button onClick={handlePrintPdf} className="btn-hud-secondary py-2">
            <Printer className="w-3.5 h-3.5" /> Print / Save PDF
          </button>
        </div>
      </section>

      {/* Filter Bar */}
      <section className="bg-[#0A0B0E] border border-[#22252E] p-4 flex flex-wrap items-center gap-4 text-xs font-mono print:hidden">
        <select
          value={missionFilter}
          onChange={(e) => setMissionFilter(e.target.value)}
          className="bg-[#000000] border border-[#22252E] px-2.5 py-1.5 text-white outline-none"
        >
          <option value="All">All Missions</option>
          {missions.map((m) => (
            <option key={m.id} value={m.id}>
              {m.code} — {m.name}
            </option>
          ))}
        </select>
        <select
          value={experimentFilter}
          onChange={(e) => setExperimentFilter(e.target.value)}
          className="bg-[#000000] border border-[#22252E] px-2.5 py-1.5 text-white outline-none"
        >
          <option value="All">All Experiments</option>
          {experiments.map((e) => (
            <option key={e.id} value={e.id}>
              {e.code} — {e.name}
            </option>
          ))}
        </select>
        <select
          value={severityFilter}
          onChange={(e) => setSeverityFilter(e.target.value)}
          className="bg-[#000000] border border-[#22252E] px-2.5 py-1.5 text-white outline-none"
        >
          <option value="All">All Alert Severities</option>
          <option value="Critical">Critical</option>
          <option value="High">High</option>
          <option value="Medium">Medium</option>
          <option value="Low">Low</option>
        </select>
      </section>

      {data && (
        <>
          {/* Summary Strip */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-4 font-mono tabular-nums">
            <div className="bg-[#0A0B0E] border border-[#22252E] p-4">
              <p className="text-[10px] text-[#64748B] uppercase">Avg Experiment Completion</p>
              <p className="text-2xl text-white font-semibold mt-1">
                {data.experimentAnalytics.avgCompletionPct}%
              </p>
              <p className="text-[11px] text-[#94A3B8] mt-1">
                {data.experimentAnalytics.completedRuns} completed / {data.experimentAnalytics.totalRuns} total
              </p>
            </div>
            <div className="bg-[#0A0B0E] border border-[#22252E] p-4">
              <p className="text-[10px] text-[#64748B] uppercase">Total Alerts / Deviations</p>
              <p className="text-2xl text-white font-semibold mt-1">
                {data.alertAnalytics.totalAlerts}{' '}
                <span className="text-sm text-[#F59E0B]">
                  / {data.experimentAnalytics.totalDeviations} dev
                </span>
              </p>
              <p className="text-[11px] text-[#94A3B8] mt-1">Deduplicated incident log</p>
            </div>
            <div className="bg-[#0A0B0E] border border-[#22252E] p-4">
              <p className="text-[10px] text-[#64748B] uppercase">Mean Pipeline FPS</p>
              <p className="text-2xl text-[#F37321] font-semibold mt-1">
                {data.systemAnalytics.avgFps.toFixed(1)} FPS
              </p>
              <p className="text-[11px] text-[#94A3B8] mt-1">
                Latency {data.systemAnalytics.avgLatencyMs} ms
              </p>
            </div>
            <div className="bg-[#0A0B0E] border border-[#22252E] p-4">
              <p className="text-[10px] text-[#64748B] uppercase">Camera Uptime</p>
              <p className="text-2xl text-white font-semibold mt-1">
                {data.systemAnalytics.camerasOnline}/{data.systemAnalytics.totalCameras}
              </p>
              <p className="text-[11px] text-[#94A3B8] mt-1">
                Processing failures: {data.systemAnalytics.processingFailures}
              </p>
            </div>
          </section>

          {/* 4 Recharts Analytical Panels */}
          <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
              <h2 className="font-display text-base font-medium text-white mb-4">
                Activity Frequency &amp; Mean Confidence (%)
              </h2>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.activityAnalytics} margin={{ top: 8, right: 16, left: 0, bottom: 20 }}>
                    <CartesianGrid stroke="#22252E" strokeDasharray="3 3" />
                    <XAxis
                      dataKey="activity"
                      stroke="#94A3B8"
                      fontSize={10}
                      interval={0}
                      angle={-15}
                      textAnchor="end"
                      tickFormatter={(v: string) => (v.length > 14 ? `${v.slice(0, 13)}…` : v)}
                    />
                    <YAxis stroke="#64748B" fontSize={11} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#000000', borderColor: '#22252E', fontSize: '12px' }}
                    />
                    <Bar dataKey="count" name="Events" fill="#F37321" />
                    <Bar dataKey="avgConfidencePct" name="Avg Conf %" fill="#D4D4D8" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
              <h2 className="font-display text-base font-medium text-white mb-4">
                Experiment Completion Rates (%)
              </h2>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.experimentAnalytics.runsSummary}>
                    <CartesianGrid stroke="#22252E" strokeDasharray="3 3" />
                    <XAxis dataKey="code" stroke="#94A3B8" fontSize={11} />
                    <YAxis domain={[0, 100]} stroke="#64748B" fontSize={11} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#000000', borderColor: '#22252E', fontSize: '12px' }}
                    />
                    <Bar dataKey="completionPct" name="Completion %" fill="#22C55E" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
              <h2 className="font-display text-base font-medium text-white mb-4">
                Alerts by Severity Level
              </h2>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.alertAnalytics.bySeverity}>
                    <CartesianGrid stroke="#22252E" strokeDasharray="3 3" />
                    <XAxis dataKey="severity" stroke="#94A3B8" fontSize={11} />
                    <YAxis allowDecimals={false} stroke="#64748B" fontSize={11} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#000000', borderColor: '#22252E', fontSize: '12px' }}
                    />
                    <Bar dataKey="count" name="Alerts" fill="#F59E0B" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
              <h2 className="font-display text-base font-medium text-white mb-4">
                Inference FPS &amp; Latency Trend
              </h2>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart
                    data={data.systemAnalytics.fpsTrend.map((pt, i) => ({
                      idx: i + 1,
                      fps: Number(pt.fps.toFixed(1)),
                      latencyMs: pt.latencyMs,
                    }))}
                  >
                    <CartesianGrid stroke="#22252E" strokeDasharray="3 3" />
                    <XAxis dataKey="idx" stroke="#94A3B8" fontSize={11} />
                    <YAxis stroke="#64748B" fontSize={11} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#000000', borderColor: '#22252E', fontSize: '12px' }}
                    />
                    <Area type="monotone" dataKey="fps" name="FPS" stroke="#F37321" fill="#F37321" fillOpacity={0.15} />
                    <Area type="monotone" dataKey="latencyMs" name="Latency (ms)" stroke="#D4D4D8" fill="#D4D4D8" fillOpacity={0.12} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
