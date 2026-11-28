import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Eye, Film, Play, Pause, Trash2, Upload } from 'lucide-react';
import type { ExperimentRecord, RecordingMarker, RecordingRecord } from '../../shared/types';
import { apiRequest } from '../lib/api';
import { useTaraStore } from '../store/useTaraStore';

export function RecordingsPage() {
  const { user } = useTaraStore();
  const [searchParams] = useSearchParams();
  const [recordings, setRecordings] = useState<RecordingRecord[]>([]);
  const [experiments, setExperiments] = useState<ExperimentRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showOverlay, setShowOverlay] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [synthPlaying, setSynthPlaying] = useState(false);

  // Upload state
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadExpId, setUploadExpId] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const synthCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const canUpload = user?.role !== 'Viewer';
  const canDelete = user?.role === 'Administrator' || user?.role === 'Mission Operator';

  const loadData = async () => {
    try {
      const [recRes, expRes] = await Promise.all([
        apiRequest<{ recordings: RecordingRecord[] }>('/api/recordings'),
        apiRequest<{ experiments: ExperimentRecord[] }>('/api/experiments'),
      ]);
      setRecordings(recRes.recordings);
      setExperiments(expRes.experiments);

      const paramId = searchParams.get('id');
      const paramTime = Number(searchParams.get('t') || '0');
      const initial =
        (paramId && recRes.recordings.find((r) => r.id === paramId)) || recRes.recordings[0];
      if (initial) {
        setSelectedId(initial.id);
        if (paramTime > 0) setCurrentTime(paramTime);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load recordings.');
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const selected = recordings.find((r) => r.id === selectedId) || recordings[0] || null;
  const isSynthetic = selected?.filename.endsWith('.synth');

  // Render synthetic timeline replay canvas for seeded .synth demo recording
  useEffect(() => {
    if (!isSynthetic || !selected || !synthCanvasRef.current) return;
    const canvas = synthCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#050608';
    ctx.fillRect(0, 0, w, h);

    // Module grid
    ctx.strokeStyle = 'rgba(243, 115, 33, 0.14)';
    for (let x = 0; x < w; x += 80) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    const progress = Math.min(1, currentTime / Math.max(1, selected.durationSec));
    const ax = w * (0.25 + progress * 0.45);
    const ay = h * 0.5;

    // Stylized crew frame
    ctx.fillStyle = 'rgba(203, 213, 225, 0.2)';
    ctx.fillRect(ax - 35, ay - 90, 70, 180);

    if (showOverlay) {
      ctx.strokeStyle = '#F37321';
      ctx.lineWidth = 2;
      ctx.strokeRect(ax - 44, ay - 102, 88, 204);
      ctx.fillStyle = '#000000';
      ctx.fillRect(ax - 44, ay - 122, 165, 18);
      ctx.fillStyle = '#F37321';
      ctx.font = '600 11px "IBM Plex Mono", monospace';
      ctx.fillText(`AST-01 · REPLAY ${currentTime.toFixed(1)}s`, ax - 38, ay - 109);
    }

    // Active marker readout
    const activeMarker = [...selected.markers]
      .reverse()
      .find((m) => m.timestampSec <= currentTime + 0.5);

    ctx.fillStyle = 'rgba(5, 8, 16, 0.88)';
    ctx.fillRect(0, h - 42, w, 42);
    ctx.fillStyle = '#FCD34D';
    ctx.font = '600 11px "IBM Plex Mono", monospace';
    ctx.fillText(
      `DEMO TELEMETRY REPLAY · ${activeMarker ? `${activeMarker.label} (${activeMarker.timestampSec}s)` : 'Nominal Cabin Telemetry'}`,
      16,
      h - 17
    );
  }, [isSynthetic, selected, currentTime, showOverlay]);

  useEffect(() => {
    if (!synthPlaying || !selected || !isSynthetic) return;
    const id = window.setInterval(() => {
      setCurrentTime((t) => (t + 0.5 >= selected.durationSec ? 0 : t + 0.5));
    }, 500);
    return () => window.clearInterval(id);
  }, [synthPlaying, selected, isSynthetic]);

  const jumpToMarker = (marker: RecordingMarker) => {
    setCurrentTime(marker.timestampSec);
    if (!isSynthetic && videoRef.current) {
      videoRef.current.currentTime = marker.timestampSec;
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) {
      setError('Select an MP4/WebM video file first.');
      return;
    }
    setUploading(true);
    setError(null);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append('video', uploadFile);
      if (uploadTitle.trim()) fd.append('title', uploadTitle.trim());
      if (uploadExpId) fd.append('experimentId', uploadExpId);

      const res = await apiRequest<{ recording: RecordingRecord }>('/api/recordings/upload', {
        method: 'POST',
        body: fd,
      });
      setRecordings((prev) => [res.recording, ...prev]);
      setSelectedId(res.recording.id);
      setUploadTitle('');
      setUploadFile(null);
      setMessage(`Uploaded and indexed "${res.recording.title}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiRequest(`/api/recordings/${id}`, { method: 'DELETE' });
      setRecordings((prev) => prev.filter((r) => r.id !== id));
      if (selectedId === id) setSelectedId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete recording.');
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#F37321]">
            ARCHIVE PLAYBACK · TIMELINE MARKERS &amp; ALERT JUMP
          </p>
          <h1 className="font-display text-2xl font-semibold text-white mt-1">
            Video Recordings &amp; Evidence Replay
          </h1>
        </div>
        <button
          type="button"
          onClick={() => setShowOverlay((s) => !s)}
          className={`inline-flex items-center gap-2 px-3 py-2 text-xs font-mono border ${
            showOverlay
              ? 'border-[#F37321] bg-[#F37321]/10 text-white'
              : 'border-[#22252E] bg-[#000000] text-[#94A3B8]'
          }`}
        >
          <Eye className="w-3.5 h-3.5" /> Detection Overlays: {showOverlay ? 'ON' : 'OFF'}
        </button>
      </section>

      {canUpload && (
        <form
          onSubmit={handleUpload}
          className="bg-[#0A0B0E] border border-[#22252E] p-4 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
        >
          <div>
            <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
              Recording Title
            </label>
            <input
              value={uploadTitle}
              onChange={(e) => setUploadTitle(e.target.value)}
              placeholder="BAS Lab Run — Camera 02"
              className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs text-white outline-none focus:border-[#F37321]"
            />
          </div>
          <div>
            <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
              Associated Experiment
            </label>
            <select
              value={uploadExpId}
              onChange={(e) => setUploadExpId(e.target.value)}
              className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white outline-none"
            >
              <option value="">General Mission Footage</option>
              {experiments.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.code} — {e.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
              Video File (MP4 / WebM / MOV)
            </label>
            <input
              type="file"
              accept="video/*"
              onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
              className="w-full bg-[#000000] border border-[#22252E] px-2 py-1.5 text-xs text-[#CBD5E1]"
            />
          </div>
          <button type="submit" disabled={uploading} className="btn-hud-primary justify-center py-2">
            <Upload className="w-3.5 h-3.5" /> {uploading ? 'Uploading…' : 'Upload Recording'}
          </button>
        </form>
      )}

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

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Recording Browser */}
        <section className="xl:col-span-4 bg-[#0A0B0E] border border-[#22252E] divide-y divide-[#22252E]">
          {recordings.map((rec) => (
            <div
              key={rec.id}
              onClick={() => {
                setSelectedId(rec.id);
                setCurrentTime(0);
                setSynthPlaying(false);
              }}
              className={`p-4 cursor-pointer transition-colors ${
                selected?.id === rec.id ? 'bg-[#14161D]' : 'hover:bg-[#14161D]/50'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-medium text-white flex items-center gap-2">
                    <Film className="w-3.5 h-3.5 text-[#F37321] shrink-0" /> {rec.title}
                  </p>
                  <p className="font-mono text-[11px] text-[#94A3B8] mt-1 tabular-nums">
                    {rec.durationSec}s · {(rec.sizeBytes / 1024 / 1024).toFixed(2)} MB · SRC:
                    {rec.source.toUpperCase()}
                  </p>
                  <p className="font-mono text-[10px] text-[#64748B] mt-0.5">
                    {rec.markers.length} timeline markers · Uploaded by {rec.uploadedBy}
                  </p>
                </div>
                {canDelete && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDelete(rec.id);
                    }}
                    className="text-[#64748B] hover:text-[#EF4444] p-1"
                    title="Delete recording"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </section>

        {/* Playback & Timeline Markers */}
        <section className="xl:col-span-8 bg-[#0A0B0E] border border-[#22252E] p-5 space-y-4">
          {selected ? (
            <>
              <div className="relative bg-[#000000] border border-[#22252E] aspect-video overflow-hidden">
                {isSynthetic ? (
                  <canvas ref={synthCanvasRef} width={960} height={540} className="w-full h-full block" />
                ) : (
                  <video
                    ref={videoRef}
                    src={selected.url}
                    controls
                    onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                    className="w-full h-full object-contain"
                  />
                )}
              </div>

              {isSynthetic && (
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    onClick={() => setSynthPlaying((p) => !p)}
                    className="btn-hud-secondary py-1.5 px-3"
                  >
                    {synthPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    {synthPlaying ? 'Pause' : 'Play Replay'}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={selected.durationSec}
                    step={0.5}
                    value={currentTime}
                    onChange={(e) => setCurrentTime(Number(e.target.value))}
                    className="flex-1 accent-[#F37321]"
                  />
                  <span className="font-mono text-xs tabular-nums text-[#94A3B8]">
                    {currentTime.toFixed(1)}s / {selected.durationSec}s
                  </span>
                </div>
              )}

              <div>
                <h2 className="font-mono text-xs uppercase tracking-[0.14em] text-[#94A3B8] mb-2.5">
                  Synchronized Activity, Verification &amp; Alert Markers (Click to Seek)
                </h2>
                <div className="divide-y divide-[#22252E] border border-[#22252E] bg-[#000000]">
                  {selected.markers.map((m, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => jumpToMarker(m)}
                      className="w-full text-left px-4 py-3 hover:bg-[#14161D] flex items-center justify-between gap-4 transition-colors"
                    >
                      <div>
                        <div className="flex items-center gap-2 font-mono text-xs">
                          <span className="text-[#F37321] tabular-nums">
                            {String(Math.floor(m.timestampSec / 60)).padStart(2, '0')}:
                            {String(Math.floor(m.timestampSec % 60)).padStart(2, '0')}
                          </span>
                          <span className="text-[#475569]">·</span>
                          <span
                            className={
                              m.type === 'alert'
                                ? 'text-[#EF4444] uppercase'
                                : m.type === 'verification'
                                  ? 'text-[#22C55E] uppercase'
                                  : 'text-[#94A3B8] uppercase'
                            }
                          >
                            {m.type}
                          </span>
                          <span className="text-white font-sans font-medium">{m.label}</span>
                        </div>
                        <p className="text-xs text-[#94A3B8] mt-0.5">{m.details}</p>
                      </div>
                      <span className="font-mono text-[11px] text-[#F37321] shrink-0">SEEK →</span>
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <p className="text-sm text-[#64748B]">No recording selected.</p>
          )}
        </section>
      </div>
    </div>
  );
}
