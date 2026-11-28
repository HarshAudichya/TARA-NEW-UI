import { useEffect, useState } from 'react';
import { Camera, CheckCircle2, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { CameraRecord, SystemConfig, SystemHealthStatus } from '../../shared/types';
import { apiRequest } from '../lib/api';
import { useTaraStore } from '../store/useTaraStore';

export function SettingsPage() {
  const { user, setNotificationPrefs } = useTaraStore();
  const [config, setConfig] = useState<SystemConfig | null>(null);
  const [health, setHealth] = useState<SystemHealthStatus | null>(null);
  const [cameras, setCameras] = useState<CameraRecord[]>([]);
  const [saving, setSaving] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Add camera form
  const [camName, setCamName] = useState('');
  const [camModule, setCamModule] = useState('BAS Science Airlock');
  const [camSource, setCamSource] = useState<CameraRecord['sourceType']>('stream');
  const [camUrl, setCamUrl] = useState('');

  const canEdit = user?.role === 'Administrator' || user?.role === 'Mission Operator';
  const isAdmin = user?.role === 'Administrator';

  const loadAll = async () => {
    try {
      const [setRes, camRes] = await Promise.all([
        apiRequest<{ config: SystemConfig; health: SystemHealthStatus }>('/api/settings'),
        apiRequest<{ cameras: CameraRecord[] }>('/api/cameras'),
      ]);
      setConfig(setRes.config);
      setHealth(setRes.health);
      setCameras(camRes.cameras);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load system configuration.');
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ config: SystemConfig; health: SystemHealthStatus }>(
        '/api/settings',
        {
          method: 'PUT',
          body: JSON.stringify(config),
        }
      );
      setConfig(res.config);
      setHealth(res.health);
      setNotificationPrefs({
        browser: res.config.enableBrowserNotifications,
        voice: res.config.enableVoiceAlerts,
      });
      setMessage('System configuration saved and AI service health re-probed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save configuration.');
    } finally {
      setSaving(false);
    }
  };

  const handleProbeHealth = async () => {
    setCheckingHealth(true);
    try {
      const h = await apiRequest<SystemHealthStatus>('/api/health');
      setHealth(h);
      setMessage(`FastAPI status: ${h.aiService.status} (${h.aiService.url})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Health check failed.');
    } finally {
      setCheckingHealth(false);
    }
  };

  const handleAddCamera = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!camName.trim()) return;
    try {
      const res = await apiRequest<{ camera: CameraRecord }>('/api/cameras', {
        method: 'POST',
        body: JSON.stringify({
          name: camName.trim(),
          moduleLocation: camModule.trim(),
          sourceType: camSource,
          streamUrl: camUrl.trim() || undefined,
        }),
      });
      setCameras((prev) => [...prev, res.camera]);
      setCamName('');
      setCamUrl('');
      setMessage(`Registered camera channel "${res.camera.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to register camera.');
    }
  };

  const handleDeleteCamera = async (id: string) => {
    try {
      await apiRequest(`/api/cameras/${id}`, { method: 'DELETE' });
      setCameras((prev) => prev.filter((c) => c.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Only Administrators can remove cameras.');
    }
  };

  if (!config) {
    return <div className="h-40 bg-[#0A0B0E] border border-[#22252E]" />;
  }

  return (
    <div className="space-y-6">
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#F37321]">
            RUNTIME PARAMETERS · FASTAPI &amp; CAMERA REGISTRY
          </p>
          <h1 className="font-display text-2xl font-semibold text-white mt-1">
            System Configuration
          </h1>
        </div>
        <button
          type="button"
          onClick={() => void handleProbeHealth()}
          disabled={checkingHealth}
          className="btn-hud-secondary py-2"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${checkingHealth ? 'animate-spin' : ''}`} />
          Probe FastAPI Health
        </button>
      </section>

      {error && (
        <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 px-4 py-2.5 text-xs text-[#FCA5A5]">
          {error}
        </div>
      )}
      {message && (
        <div className="bg-[#22C55E]/10 border border-[#22C55E]/40 px-4 py-2.5 text-xs text-[#86EFAC] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" /> {message}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Core Inference & Alert Settings */}
        <form
          onSubmit={handleSaveConfig}
          className="xl:col-span-7 bg-[#0A0B0E] border border-[#22252E] p-5 space-y-5"
        >
          <div className="border-b border-[#22252E] pb-3 flex items-center justify-between">
            <h2 className="font-display text-lg text-white font-medium">
              AI Pipeline &amp; Alerting Thresholds
            </h2>
            <span
              className={`font-mono text-xs ${
                health?.aiService.status === 'Online' ? 'text-[#22C55E]' : 'text-[#F59E0B]'
              }`}
            >
              AI SERVICE: {health?.aiService.status}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
                Python FastAPI AI Microservice Endpoint
              </label>
              <input
                disabled={!canEdit}
                value={config.aiServiceUrl}
                onChange={(e) => setConfig({ ...config, aiServiceUrl: e.target.value })}
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white outline-none focus:border-[#F37321]"
              />
            </div>

            <div>
              <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
                Inference Resolution
              </label>
              <select
                disabled={!canEdit}
                value={config.inferenceResolution}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    inferenceResolution: e.target.value as SystemConfig['inferenceResolution'],
                  })
                }
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white"
              >
                <option value="640x360">640x360 (Low Latency)</option>
                <option value="960x540">960x540 (Balanced)</option>
                <option value="1280x720">1280x720 (High Detail)</option>
              </select>
            </div>

            <div>
              <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
                Target Processing FPS
              </label>
              <input
                type="number"
                disabled={!canEdit}
                min={1}
                max={60}
                value={config.targetFps}
                onChange={(e) => setConfig({ ...config, targetFps: Number(e.target.value) })}
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white"
              />
            </div>

            <div>
              <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
                Temporal Window (Frames)
              </label>
              <input
                type="number"
                disabled={!canEdit}
                min={3}
                max={45}
                value={config.temporalWindowFrames}
                onChange={(e) =>
                  setConfig({ ...config, temporalWindowFrames: Number(e.target.value) })
                }
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white"
              />
            </div>

            <div>
              <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
                Min Activity Confidence (0.30–0.99)
              </label>
              <input
                type="number"
                step="0.02"
                disabled={!canEdit}
                min={0.3}
                max={0.99}
                value={config.minActivityConfidence}
                onChange={(e) =>
                  setConfig({ ...config, minActivityConfidence: Number(e.target.value) })
                }
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white"
              />
            </div>

            <div>
              <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
                Alert Deduplication Cooldown (sec)
              </label>
              <input
                type="number"
                disabled={!canEdit}
                min={2}
                max={300}
                value={config.alertCooldownSeconds}
                onChange={(e) =>
                  setConfig({ ...config, alertCooldownSeconds: Number(e.target.value) })
                }
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-6 pt-2 text-xs text-[#CBD5E1]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={config.enableBrowserNotifications}
                onChange={(e) =>
                  setConfig({ ...config, enableBrowserNotifications: e.target.checked })
                }
              />
              Enable Browser Desktop Notifications
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={config.enableVoiceAlerts}
                onChange={(e) => setConfig({ ...config, enableVoiceAlerts: e.target.checked })}
              />
              Enable Voice Synthesis TTS Alerts
            </label>
          </div>

          {canEdit && (
            <button type="submit" disabled={saving} className="btn-hud-primary">
              <Save className="w-3.5 h-3.5" /> {saving ? 'Saving…' : 'Save System Configuration'}
            </button>
          )}
        </form>

        {/* Camera Source Manager */}
        <section className="xl:col-span-5 bg-[#0A0B0E] border border-[#22252E] p-5 space-y-4">
          <h2 className="font-display text-lg text-white font-medium flex items-center gap-2 border-b border-[#22252E] pb-3">
            <Camera className="w-4 h-4 text-[#F37321]" /> Station Camera Channels ({cameras.length})
          </h2>

          <div className="divide-y divide-[#22252E]">
            {cameras.map((cam) => (
              <div key={cam.id} className="py-3 flex items-center justify-between gap-2 text-xs">
                <div>
                  <p className="text-white font-medium">{cam.name}</p>
                  <p className="font-mono text-[11px] text-[#94A3B8]">
                    {cam.moduleLocation} · {cam.sourceType.toUpperCase()} · {cam.resolution} @{' '}
                    {cam.targetFps}fps
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span
                    className={`font-mono text-[11px] uppercase ${
                      cam.status === 'Online' || cam.status === 'Demo'
                        ? 'text-[#22C55E]'
                        : 'text-[#64748B]'
                    }`}
                  >
                    {cam.status}
                  </span>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteCamera(cam.id)}
                      className="text-[#64748B] hover:text-[#EF4444]"
                      title="Remove camera"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {canEdit && (
            <form onSubmit={handleAddCamera} className="pt-4 border-t border-[#22252E] space-y-2.5">
              <p className="font-mono text-[10px] uppercase text-[#F37321]">Register New Camera</p>
              <input
                required
                value={camName}
                onChange={(e) => setCamName(e.target.value)}
                placeholder="Camera Name (e.g. Airlock Bay Cam 04)"
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs text-white outline-none"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  required
                  value={camModule}
                  onChange={(e) => setCamModule(e.target.value)}
                  placeholder="Module Location"
                  className="bg-[#000000] border border-[#22252E] px-3 py-2 text-xs text-white outline-none"
                />
                <select
                  value={camSource}
                  onChange={(e) => setCamSource(e.target.value as CameraRecord['sourceType'])}
                  className="bg-[#000000] border border-[#22252E] px-2.5 py-2 text-xs font-mono text-white"
                >
                  <option value="stream">RTSP / Network</option>
                  <option value="webcam">Local Webcam</option>
                  <option value="upload">Upload Channel</option>
                  <option value="demo">Demo Channel</option>
                </select>
              </div>
              <input
                value={camUrl}
                onChange={(e) => setCamUrl(e.target.value)}
                placeholder="Stream URL (optional)"
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white outline-none"
              />
              <button type="submit" className="btn-hud-secondary w-full justify-center py-2">
                <Plus className="w-3.5 h-3.5" /> Add Camera Channel
              </button>
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
