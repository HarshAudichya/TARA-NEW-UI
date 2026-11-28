import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Film,
  MessageSquarePlus,
  Volume2,
} from 'lucide-react';
import type { AlertRecord, AlertSeverity } from '../../shared/types';
import { apiRequest } from '../lib/api';
import { useTaraStore } from '../store/useTaraStore';

const SEVERITIES: Array<'All' | AlertSeverity> = [
  'All',
  'Critical',
  'High',
  'Medium',
  'Low',
  'Informational',
];

const SEVERITY_COLORS: Record<AlertSeverity, string> = {
  Critical: 'text-[#EF4444]',
  High: 'text-[#F87171]',
  Medium: 'text-[#F59E0B]',
  Low: 'text-[#F37321]',
  Informational: 'text-[#94A3B8]',
};

export function AlertsPage() {
  const {
    liveAlerts,
    markAlertsRead,
    enableBrowserNotifications,
    enableVoiceAlerts,
    setNotificationPrefs,
    user,
  } = useTaraStore();
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [severityFilter, setSeverityFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);
  const [noteText, setNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canAct = user?.role !== 'Viewer';

  const loadAlerts = async () => {
    try {
      const qs = new URLSearchParams({ severity: severityFilter, status: statusFilter });
      const res = await apiRequest<{ alerts: AlertRecord[] }>(`/api/alerts?${qs.toString()}`);
      setAlerts(res.alerts);
      if (!selectedAlertId && res.alerts[0]) {
        setSelectedAlertId(res.alerts[0].id);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load alerts.');
    }
  };

  useEffect(() => {
    markAlertsRead();
    void loadAlerts();
  }, [severityFilter, statusFilter]);

  const mergedAlerts = useMemo(() => {
    const map = new Map<string, AlertRecord>();
    for (const a of [...liveAlerts, ...alerts]) {
      if (severityFilter !== 'All' && a.severity !== severityFilter) continue;
      if (statusFilter !== 'All' && a.status !== statusFilter) continue;
      if (!map.has(a.id)) map.set(a.id, a);
    }
    return Array.from(map.values()).sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
  }, [alerts, liveAlerts, severityFilter, statusFilter]);

  const selectedAlert = useMemo(
    () => mergedAlerts.find((a) => a.id === selectedAlertId) || mergedAlerts[0] || null,
    [mergedAlerts, selectedAlertId]
  );

  const handleStatusChange = async (alertId: string, status: 'Acknowledged' | 'Resolved' | 'Open') => {
    try {
      const res = await apiRequest<{ alert: AlertRecord }>(`/api/alerts/${alertId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setAlerts((prev) => prev.map((a) => (a.id === alertId ? res.alert : a)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update alert status.');
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAlert || !noteText.trim()) return;
    setSavingNote(true);
    try {
      const res = await apiRequest<{ alert: AlertRecord }>(`/api/alerts/${selectedAlert.id}/notes`, {
        method: 'POST',
        body: JSON.stringify({ text: noteText.trim() }),
      });
      setAlerts((prev) => prev.map((a) => (a.id === selectedAlert.id ? res.alert : a)));
      setNoteText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save investigation note.');
    } finally {
      setSavingNote(false);
    }
  };

  const toggleBrowserNotifications = async () => {
    if (!enableBrowserNotifications && typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'default') {
        await Notification.requestPermission();
      }
    }
    setNotificationPrefs({
      browser: !enableBrowserNotifications,
      voice: enableVoiceAlerts,
    });
  };

  const toggleVoiceAlerts = () => {
    setNotificationPrefs({
      browser: enableBrowserNotifications,
      voice: !enableVoiceAlerts,
    });
  };

  return (
    <div className="space-y-6">
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#F37321]">
            ALERT STAGE · DEVIATION &amp; INCIDENT RESPONSE QUEUE
          </p>
          <h1 className="font-display text-2xl font-semibold text-white mt-1">
            Alerts &amp; Operational Incidents
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void toggleBrowserNotifications()}
            className={`inline-flex items-center gap-2 px-3 py-2 text-xs font-mono border transition-colors ${
              enableBrowserNotifications
                ? 'border-[#F37321] bg-[#F37321]/10 text-white'
                : 'border-[#22252E] bg-[#000000] text-[#94A3B8]'
            }`}
          >
            <Bell className="w-3.5 h-3.5" /> Desktop Alerts: {enableBrowserNotifications ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            onClick={toggleVoiceAlerts}
            className={`inline-flex items-center gap-2 px-3 py-2 text-xs font-mono border transition-colors ${
              enableVoiceAlerts
                ? 'border-[#F37321] bg-[#F37321]/10 text-white'
                : 'border-[#22252E] bg-[#000000] text-[#94A3B8]'
            }`}
          >
            <Volume2 className="w-3.5 h-3.5" /> Voice TTS: {enableVoiceAlerts ? 'ON' : 'OFF'}
          </button>
        </div>
      </section>

      {/* Filter Bar */}
      <section className="bg-[#0A0B0E] border border-[#22252E] p-4 flex flex-wrap items-center gap-4 text-xs font-mono">
        <div className="flex items-center gap-2">
          <span className="text-[#64748B] uppercase">Severity:</span>
          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
            className="bg-[#000000] border border-[#22252E] px-2.5 py-1.5 text-white outline-none focus:border-[#F37321]"
          >
            {SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[#64748B] uppercase">Status:</span>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="bg-[#000000] border border-[#22252E] px-2.5 py-1.5 text-white outline-none focus:border-[#F37321]"
          >
            <option value="All">All</option>
            <option value="Open">Open</option>
            <option value="Acknowledged">Acknowledged</option>
            <option value="Resolved">Resolved</option>
          </select>
        </div>
        <span className="ml-auto text-[#94A3B8] tabular-nums">
          {mergedAlerts.length} incident records
        </span>
      </section>

      {error && (
        <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 px-4 py-3 text-xs text-[#FCA5A5]">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Alert Queue List */}
        <section className="xl:col-span-6 bg-[#0A0B0E] border border-[#22252E] divide-y divide-[#22252E]">
          {mergedAlerts.map((alert) => {
            const active = selectedAlert?.id === alert.id;
            return (
              <button
                key={alert.id}
                type="button"
                onClick={() => setSelectedAlertId(alert.id)}
                className={`w-full text-left p-4 transition-colors ${
                  active ? 'bg-[#14161D]' : 'hover:bg-[#14161D]/50'
                }`}
              >
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className={SEVERITY_COLORS[alert.severity]}>
                    {alert.severity.toUpperCase()} · {alert.alertCode} · {alert.category}
                  </span>
                  <span className="text-[#64748B] uppercase">{alert.status}</span>
                </div>
                <p className="text-sm font-medium text-white mt-1">{alert.title}</p>
                <p className="text-xs text-[#94A3B8] mt-1 line-clamp-2">{alert.description}</p>
                <p className="font-mono text-[10px] text-[#64748B] mt-2 tabular-nums">
                  {new Date(alert.timestamp).toLocaleString()} · SRC:{alert.source.toUpperCase()}
                </p>
              </button>
            );
          })}
          {mergedAlerts.length === 0 && (
            <div className="p-10 text-center text-sm text-[#64748B]">
              No alerts match the current filter selection.
            </div>
          )}
        </section>

        {/* Alert Detail & Investigation Panel */}
        <section className="xl:col-span-6 bg-[#0A0B0E] border border-[#22252E] p-5">
          {selectedAlert ? (
            <div className="space-y-5">
              <div className="border-b border-[#22252E] pb-4">
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
                  <span className={SEVERITY_COLORS[selectedAlert.severity]}>
                    <AlertTriangle className="w-3.5 h-3.5 inline mr-1" />
                    {selectedAlert.severity.toUpperCase()} · {selectedAlert.alertCode}
                  </span>
                  <span className="text-[#94A3B8] uppercase">STATUS: {selectedAlert.status}</span>
                </div>
                <h2 className="font-display text-xl text-white font-medium mt-2">
                  {selectedAlert.title}
                </h2>
                <p className="text-sm text-[#CBD5E1] mt-2">{selectedAlert.description}</p>

                <div className="mt-4 bg-[#000000] border border-[#22252E] p-3 text-xs font-mono text-[#94A3B8]">
                  <span className="text-[#F37321]">EVIDENCE:</span> {selectedAlert.evidence}
                </div>

                {/* Operator Actions */}
                <div className="mt-4 flex flex-wrap items-center gap-2.5">
                  {canAct && selectedAlert.status === 'Open' && (
                    <button
                      onClick={() => void handleStatusChange(selectedAlert.id, 'Acknowledged')}
                      className="btn-hud-primary py-2"
                    >
                      Acknowledge Alert
                    </button>
                  )}
                  {canAct && selectedAlert.status !== 'Resolved' && (
                    <button
                      onClick={() => void handleStatusChange(selectedAlert.id, 'Resolved')}
                      className="btn-hud-secondary py-2"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#22C55E]" /> Mark Resolved
                    </button>
                  )}
                  {selectedAlert.recordingId && (
                    <Link
                      to={`/recordings?id=${encodeURIComponent(selectedAlert.recordingId)}&t=${selectedAlert.videoTimestampSec || 0}`}
                      className="btn-hud-secondary py-2"
                    >
                      <Film className="w-3.5 h-3.5 text-[#F37321]" /> Jump to Recording (
                      {selectedAlert.videoTimestampSec ?? 0}s)
                    </Link>
                  )}
                </div>
              </div>

              {/* Investigation Notes */}
              <div>
                <h3 className="font-mono text-xs uppercase tracking-[0.14em] text-[#94A3B8] mb-3">
                  Operator Investigation Notes ({selectedAlert.notes.length})
                </h3>
                <div className="space-y-2.5 max-h-56 overflow-y-auto mb-4">
                  {selectedAlert.notes.map((n) => (
                    <div key={n.id} className="bg-[#000000] border border-[#22252E] p-3 text-xs">
                      <div className="flex justify-between font-mono text-[11px] text-[#F37321]">
                        <span>
                          {n.authorName} · {n.authorRole}
                        </span>
                        <span className="text-[#64748B] tabular-nums">
                          {new Date(n.createdAt).toLocaleTimeString('en-GB', { hour12: false })}
                        </span>
                      </div>
                      <p className="text-[#CBD5E1] mt-1">{n.text}</p>
                    </div>
                  ))}
                  {selectedAlert.notes.length === 0 && (
                    <p className="text-xs text-[#64748B]">No investigation notes recorded yet.</p>
                  )}
                </div>

                {canAct && (
                  <form onSubmit={handleAddNote} className="flex gap-2">
                    <input
                      value={noteText}
                      onChange={(e) => setNoteText(e.target.value)}
                      placeholder="Log root cause, telemetry cross-check, or flight crew advisory…"
                      className="flex-1 bg-[#000000] border border-[#22252E] px-3 py-2 text-xs text-white outline-none focus:border-[#F37321]"
                    />
                    <button
                      type="submit"
                      disabled={savingNote || !noteText.trim()}
                      className="btn-hud-primary py-2"
                    >
                      <MessageSquarePlus className="w-3.5 h-3.5" /> Add Note
                    </button>
                  </form>
                )}
              </div>
            </div>
          ) : (
            <p className="text-sm text-[#64748B]">Select an alert from the queue to inspect evidence.</p>
          )}
        </section>
      </div>
    </div>
  );
}
