import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Eye,
  Film,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Square,
  Upload,
} from 'lucide-react';
import type {
  CameraRecord,
  ExperimentRecord,
  FrameInferenceResult,
  InferenceSource,
  VerificationRunState,
} from '../../shared/types';
import { apiRequest } from '../lib/api';
import {
  ClientVideoAnalyzer,
  DEFAULT_OVERLAY_CONFIG,
  DemoStationStreamGenerator,
  renderVisionOverlays,
  type OverlayConfig,
} from '../lib/visionPipeline';
import { useTaraStore } from '../store/useTaraStore';

type FeedSourceType = 'demo' | 'webcam' | 'upload' | 'stream';

const OVERLAY_ITEMS: Array<{ key: keyof OverlayConfig; label: string }> = [
  { key: 'humanBoxes', label: 'Human Bounding Boxes' },
  { key: 'objectBoxes', label: 'Object Bounding Boxes' },
  { key: 'poseSkeleton', label: 'Pose Skeleton' },
  { key: 'handLandmarks', label: 'Hand Landmarks' },
  { key: 'trackingIds', label: 'Tracking IDs' },
  { key: 'activityLabels', label: 'Activity HUD Bar' },
  { key: 'confidenceScores', label: 'Confidence Scores' },
  { key: 'interactions', label: 'HOI Vectors' },
];

export function LiveMonitoringPage() {
  const { upsertLiveRun, health } = useTaraStore();
  const [sourceType, setSourceType] = useState<FeedSourceType>('demo');
  const [cameras, setCameras] = useState<CameraRecord[]>([]);
  const [experiments, setExperiments] = useState<ExperimentRecord[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('cam-crm-01');
  const [selectedExperimentId, setSelectedExperimentId] = useState('exp-bas-01');
  const [streamUrlInput, setStreamUrlInput] = useState('rtsp://bas-crm-01.local/live');
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [uploadedFileUrl, setUploadedFileUrl] = useState<string | null>(null);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');

  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [overlays, setOverlays] = useState<OverlayConfig>(DEFAULT_OVERLAY_CONFIG);
  const [latestFrame, setLatestFrame] = useState<FrameInferenceResult | null>(null);
  const [activeRun, setActiveRun] = useState<VerificationRunState | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>(
    'Select a video input source and press Start Monitoring to begin CV analysis.'
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const demoGenRef = useRef<DemoStationStreamGenerator>(new DemoStationStreamGenerator());
  const cvAnalyzerRef = useRef<ClientVideoAnalyzer>(new ClientVideoAnalyzer());
  const overlaysRef = useRef<OverlayConfig>(overlays);
  const isPausedRef = useRef(isPaused);
  const lastFrameTimeRef = useRef(0);
  const lastIngestTimeRef = useRef(0);
  const fpsCounterRef = useRef({ frames: 0, lastReset: performance.now(), fps: 15 });

  useEffect(() => {
    overlaysRef.current = overlays;
  }, [overlays]);

  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);

  // Fetch cameras, experiments, and initial verification runs
  useEffect(() => {
    let mounted = true;
    const init = async () => {
      try {
        const [camRes, expRes, runRes] = await Promise.all([
          apiRequest<{ cameras: CameraRecord[] }>('/api/cameras'),
          apiRequest<{ experiments: ExperimentRecord[] }>('/api/experiments'),
          apiRequest<{ runs: VerificationRunState[] }>('/api/verification/runs'),
        ]);
        if (!mounted) return;
        setCameras(camRes.cameras);
        setExperiments(expRes.experiments);
        if (camRes.cameras[0]) setSelectedCameraId(camRes.cameras[0].id);
        if (expRes.experiments[0]) {
          setSelectedExperimentId(expRes.experiments[0].id);
          const match = runRes.runs.find((r) => r.experimentId === expRes.experiments[0].id);
          if (match) setActiveRun(match);
        }
      } catch (err) {
        if (mounted) setErrorMessage(err instanceof Error ? err.message : 'Failed to load monitoring config.');
      }
    };
    void init();

    if (navigator.mediaDevices?.enumerateDevices) {
      navigator.mediaDevices
        .enumerateDevices()
        .then((devices) => {
          const vids = devices.filter((d) => d.kind === 'videoinput');
          setVideoDevices(vids);
          if (vids[0]) setSelectedDeviceId(vids[0].deviceId);
        })
        .catch(() => {
          // Device enumeration unavailable
        });
    }

    return () => {
      mounted = false;
    };
  }, []);

  const stopMonitoring = useCallback(async () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
    setIsRunning(false);
    setIsPaused(false);
    setStatusMessage('Monitoring session stopped. Camera resources released cleanly.');
    try {
      await apiRequest('/api/monitoring/session-state', {
        method: 'POST',
        body: JSON.stringify({ status: 'stopped', cameraId: selectedCameraId }),
      });
    } catch {
      // ignore network close race
    }
  }, [selectedCameraId]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (uploadedFileUrl) URL.revokeObjectURL(uploadedFileUrl);
    };
  }, [uploadedFileUrl]);

  const sendObservationToBackend = useCallback(
    async (frame: FrameInferenceResult, deltaSec: number) => {
      try {
        const res = await apiRequest<{
          verificationRun: VerificationRunState | null;
        }>('/api/ai/ingest-observation', {
          method: 'POST',
          body: JSON.stringify({
            cameraId: selectedCameraId,
            experimentId: selectedExperimentId,
            source: frame.source,
            fps: frame.fps,
            latencyMs: frame.latencyMs,
            rawActivity: frame.temporalActivity,
            rawConfidence: frame.temporalConfidence,
            astronautTrackId: frame.persons[0]?.trackId || 'AST-01',
            personsCount: frame.persons.length,
            objectsDetected: frame.objects.map((o) => o.label),
            interactions: frame.interactions,
            deltaSec,
            videoTimestampSec: frame.videoTimestampSec,
            evidence: frame.evidence,
            modelVersion: frame.modelVersion,
          }),
        });
        if (res.verificationRun) {
          setActiveRun(res.verificationRun);
          upsertLiveRun(res.verificationRun);
        }
      } catch {
        // Non-fatal frame ingestion error; keep UI responsive
      }
    },
    [selectedCameraId, selectedExperimentId, upsertLiveRun]
  );

  const startMonitoring = async () => {
    await stopMonitoring();
    setErrorMessage(null);
    demoGenRef.current.reset();
    cvAnalyzerRef.current.reset();

    if (sourceType === 'stream') {
      if (!streamUrlInput.trim()) {
        setErrorMessage('Enter a valid RTSP or HTTP/WebRTC stream URL.');
        return;
      }
      if (health?.aiService.status !== 'Online') {
        setErrorMessage(
          'External network stream decoding (RTSP/WebRTC) requires the Python FastAPI AI microservice to be running. Switch to Webcam, Uploaded Video, or Demo Mode, or start /ai-service.'
        );
        return;
      }
    }

    if (sourceType === 'webcam') {
      if (!navigator.mediaDevices?.getUserMedia) {
        setErrorMessage('Browser webcam access (getUserMedia) is unavailable in this environment.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : { width: 960, height: 540 },
          audio: false,
        });
        mediaStreamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setStatusMessage('Webcam stream active — running live browser pixel-motion CV + backend verification.');
      } catch (err) {
        setErrorMessage(
          `Unable to access webcam: ${err instanceof Error ? err.message : 'Permission denied or no camera detected.'}`
        );
        return;
      }
    } else if (sourceType === 'upload') {
      if (!uploadedFileUrl || !videoRef.current) {
        setErrorMessage('Select a local MP4/WebM video file first before starting analysis.');
        return;
      }
      try {
        videoRef.current.srcObject = null;
        videoRef.current.src = uploadedFileUrl;
        videoRef.current.loop = true;
        await videoRef.current.play();
        setStatusMessage(`Analyzing uploaded footage (${uploadedFileName}) with live CV overlay.`);
      } catch (err) {
        setErrorMessage(
          `Video playback failed: ${err instanceof Error ? err.message : 'Unsupported codec.'}`
        );
        return;
      }
    } else {
      setStatusMessage(
        'DEMO MODE ACTIVE — Running synthetic BAS Core Research Module sequence (clearly watermarked) through real backend temporal & verification engines.'
      );
    }

    const inferenceSource: InferenceSource = sourceType === 'demo' ? 'demo' : 'client-cv';
    setIsRunning(true);
    setIsPaused(false);
    lastFrameTimeRef.current = performance.now();
    lastIngestTimeRef.current = performance.now();
    fpsCounterRef.current = { frames: 0, lastReset: performance.now(), fps: 15 };

    try {
      await apiRequest('/api/monitoring/session-state', {
        method: 'POST',
        body: JSON.stringify({
          status: 'started',
          cameraId: selectedCameraId,
          source: inferenceSource,
        }),
      });
    } catch {
      // continue local rendering
    }

    const loop = (now: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const deltaMs = Math.min(200, Math.max(16, now - lastFrameTimeRef.current));
      lastFrameTimeRef.current = now;
      const deltaSec = deltaMs / 1000;

      fpsCounterRef.current.frames += 1;
      if (now - fpsCounterRef.current.lastReset >= 1000) {
        fpsCounterRef.current.fps =
          (fpsCounterRef.current.frames * 1000) / (now - fpsCounterRef.current.lastReset);
        fpsCounterRef.current.frames = 0;
        fpsCounterRef.current.lastReset = now;
      }

      if (!isPausedRef.current) {
        let frameResult: FrameInferenceResult | null = null;
        if (sourceType === 'demo') {
          frameResult = demoGenRef.current.step(
            ctx,
            canvas.width,
            canvas.height,
            selectedCameraId,
            deltaSec,
            fpsCounterRef.current.fps
          );
        } else if (videoRef.current && videoRef.current.readyState >= 2) {
          ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
          frameResult = cvAnalyzerRef.current.analyzeVideoFrame(
            videoRef.current,
            selectedCameraId,
            deltaSec,
            fpsCounterRef.current.fps
          );
        }

        if (frameResult) {
          renderVisionOverlays(ctx, canvas.width, canvas.height, frameResult, overlaysRef.current);
          setLatestFrame(frameResult);

          if (now - lastIngestTimeRef.current >= 1000) {
            const ingestDelta = (now - lastIngestTimeRef.current) / 1000;
            lastIngestTimeRef.current = now;
            void sendObservationToBackend(frameResult, ingestDelta);
          }
        }
      }

      rafRef.current = requestAnimationFrame(loop);
    };

    rafRef.current = requestAnimationFrame(loop);
  };

  const handleTogglePause = () => {
    setIsPaused((prev) => {
      const next = !prev;
      if (videoRef.current && (sourceType === 'upload' || sourceType === 'webcam')) {
        if (next) videoRef.current.pause();
        else void videoRef.current.play();
      }
      return next;
    });
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (uploadedFileUrl) URL.revokeObjectURL(uploadedFileUrl);
    const url = URL.createObjectURL(file);
    setUploadedFileUrl(url);
    setUploadedFileName(file.name);
    setErrorMessage(null);
  };

  const handleInjectDeviation = () => {
    demoGenRef.current.triggerDeviation();
    setStatusMessage('Injected procedural deviation test (unexpected control panel override).');
  };

  const handleResetVerification = async () => {
    try {
      const res = await apiRequest<{ run: VerificationRunState }>(
        `/api/verification/${selectedExperimentId}/reset`,
        {
          method: 'POST',
          body: JSON.stringify({ source: sourceType === 'demo' ? 'demo' : 'client-cv' }),
        }
      );
      setActiveRun(res.run);
      upsertLiveRun(res.run);
      demoGenRef.current.reset();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to reset run.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Control Header */}
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#F37321]">
              WATCH &amp; UNDERSTAND · REAL-TIME COMPUTER VISION CONSOLE
            </p>
            <h1 className="font-display text-2xl font-semibold text-white mt-1">
              Live Astronaut Monitoring
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!isRunning ? (
              <button onClick={() => void startMonitoring()} className="btn-hud-primary">
                <Play className="w-3.5 h-3.5" /> Start Monitoring
              </button>
            ) : (
              <>
                <button onClick={handleTogglePause} className="btn-hud-secondary">
                  {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                  {isPaused ? 'Resume' : 'Pause'}
                </button>
                <button
                  onClick={() => void stopMonitoring()}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-mono uppercase tracking-[0.12em] border border-[#EF4444]/50 text-[#FCA5A5] hover:bg-[#EF4444]/15 transition-colors"
                >
                  <Square className="w-3.5 h-3.5" /> Stop
                </button>
              </>
            )}

            {isRunning && sourceType === 'demo' && (
              <button
                onClick={handleInjectDeviation}
                className="inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-mono uppercase tracking-[0.12em] border border-[#F59E0B]/50 text-[#FCD34D] hover:bg-[#F59E0B]/15 transition-colors"
              >
                <AlertTriangle className="w-3.5 h-3.5" /> Inject Deviation Test
              </button>
            )}

            <button onClick={() => void handleResetVerification()} className="btn-hud-secondary">
              <RotateCcw className="w-3.5 h-3.5" /> Reset Procedure
            </button>
          </div>
        </div>

        {/* Source Selector & Experiment Binding */}
        <div className="mt-5 pt-4 border-t border-[#22252E] grid grid-cols-1 md:grid-cols-4 gap-4">
          <div>
            <label className="block font-mono text-[10px] uppercase tracking-[0.16em] text-[#64748B] mb-1.5">
              Input Source
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { id: 'demo', label: 'Demo Feed', icon: Film },
                  { id: 'webcam', label: 'Webcam', icon: Camera },
                  { id: 'upload', label: 'Video File', icon: Upload },
                  { id: 'stream', label: 'RTSP/Net', icon: Radio },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const active = sourceType === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isRunning}
                    onClick={() => {
                      setSourceType(opt.id);
                      setErrorMessage(null);
                    }}
                    className={`flex items-center justify-center gap-1.5 px-2 py-2 text-xs font-mono border transition-colors ${
                      active
                        ? 'border-[#F37321] bg-[#F37321]/12 text-white'
                        : 'border-[#22252E] bg-[#000000] text-[#94A3B8] hover:text-white'
                    } disabled:opacity-50`}
                  >
                    <Icon className="w-3.5 h-3.5" /> {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block font-mono text-[10px] uppercase tracking-[0.16em] text-[#64748B] mb-1.5">
              Station Camera Channel
            </label>
            <select
              value={selectedCameraId}
              onChange={(e) => setSelectedCameraId(e.target.value)}
              disabled={isRunning}
              className="w-full bg-[#000000] border border-[#22252E] px-3 py-2.5 text-xs font-mono text-white focus:border-[#F37321] outline-none"
            >
              {cameras.map((cam) => (
                <option key={cam.id} value={cam.id}>
                  {cam.name} ({cam.moduleLocation})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block font-mono text-[10px] uppercase tracking-[0.16em] text-[#64748B] mb-1.5">
              Target Experiment Workflow
            </label>
            <select
              value={selectedExperimentId}
              onChange={(e) => setSelectedExperimentId(e.target.value)}
              disabled={isRunning}
              className="w-full bg-[#000000] border border-[#22252E] px-3 py-2.5 text-xs font-mono text-white focus:border-[#F37321] outline-none"
            >
              {experiments.map((exp) => (
                <option key={exp.id} value={exp.id}>
                  {exp.code} — {exp.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block font-mono text-[10px] uppercase tracking-[0.16em] text-[#64748B] mb-1.5">
              Source Configuration
            </label>
            {sourceType === 'webcam' && (
              <select
                value={selectedDeviceId}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                disabled={isRunning}
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2.5 text-xs font-mono text-white focus:border-[#F37321] outline-none"
              >
                {videoDevices.length === 0 ? (
                  <option value="">Default System Camera</option>
                ) : (
                  videoDevices.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>
                      {d.label || `Camera Device ${i + 1}`}
                    </option>
                  ))
                )}
              </select>
            )}
            {sourceType === 'upload' && (
              <label className="flex items-center justify-between w-full bg-[#000000] border border-[#22252E] px-3 py-2.5 text-xs font-mono text-[#CBD5E1] cursor-pointer hover:border-[#F37321]">
                <span className="truncate">{uploadedFileName || 'Choose MP4 / WebM video…'}</span>
                <Upload className="w-3.5 h-3.5 text-[#F37321] shrink-0" />
                <input type="file" accept="video/*" onChange={handleFileChange} className="hidden" />
              </label>
            )}
            {sourceType === 'stream' && (
              <input
                type="text"
                value={streamUrlInput}
                onChange={(e) => setStreamUrlInput(e.target.value)}
                placeholder="rtsp://..."
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2.5 text-xs font-mono text-white focus:border-[#F37321] outline-none"
              />
            )}
            {sourceType === 'demo' && (
              <div className="bg-[#000000] border border-[#F59E0B]/40 px-3 py-2.5 text-[11px] font-mono text-[#FCD34D]">
                SYNTHETIC BAS LAB · EXPLICITLY LABELLED DEMO
              </div>
            )}
          </div>
        </div>

        {errorMessage && (
          <div className="mt-4 bg-[#EF4444]/10 border border-[#EF4444]/40 px-4 py-2.5 text-xs text-[#FCA5A5]">
            {errorMessage}
          </div>
        )}
      </section>

      {/* Main Viewport & Telemetry Column */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Video Viewport + Overlay Toggles */}
        <div className="xl:col-span-8 space-y-4">
          <div className="relative bg-[#000000] border border-[#22252E] aspect-video w-full overflow-hidden">
            <video ref={videoRef} playsInline muted className="hidden" />
            <canvas
              ref={canvasRef}
              width={960}
              height={540}
              className="w-full h-full object-contain block"
            />
            {!isRunning && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#000000]/90 text-center p-6">
                <Eye className="w-9 h-9 text-[#F37321]/70 mb-3" />
                <p className="font-display text-lg text-white">Optical Pipeline Standby</p>
                <p className="text-xs text-[#94A3B8] max-w-md mt-1">{statusMessage}</p>
              </div>
            )}
          </div>

          {/* 8 Individual Overlay Toggles */}
          <div className="bg-[#0A0B0E] border border-[#22252E] p-4">
            <div className="flex items-center justify-between mb-3">
              <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#64748B]">
                DETECTION OVERLAY LAYERS (8 CHANNELS)
              </p>
              <span className="font-mono text-[11px] text-[#94A3B8]">{statusMessage}</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {OVERLAY_ITEMS.map((item) => {
                const enabled = overlays[item.key];
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() =>
                      setOverlays((prev) => ({ ...prev, [item.key]: !prev[item.key] }))
                    }
                    className={`px-3 py-2 text-left text-xs font-mono border transition-colors flex items-center justify-between ${
                      enabled
                        ? 'border-[#F37321]/60 bg-[#F37321]/10 text-white'
                        : 'border-[#22252E] bg-[#000000] text-[#64748B] hover:text-[#CBD5E1]'
                    }`}
                  >
                    <span className="truncate">{item.label}</span>
                    <span className={enabled ? 'text-[#F37321]' : 'text-[#475569]'}>
                      {enabled ? 'ON' : 'OFF'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Telemetry Panel */}
        <div className="xl:col-span-4 space-y-4">
          {/* Live Activity & Temporal Stability */}
          <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
            <div className="flex items-center justify-between border-b border-[#22252E] pb-2.5">
              <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#64748B]">
                TEMPORAL ACTIVITY STATE
              </p>
              <span className="font-mono text-[11px] text-[#F37321] uppercase">
                {latestFrame ? `${latestFrame.source} · T+${(latestFrame.videoTimestampSec ?? 0).toFixed(1)}s` : 'STANDBY'}
              </span>
            </div>

            <div className="mt-4">
              <div className="flex items-center justify-between gap-2">
                <p className="font-display text-xl font-medium text-white">
                  {latestFrame ? latestFrame.temporalActivity : 'Awaiting Frame Stream'}
                </p>
                {latestFrame?.isUncertain && (
                  <span className="font-mono text-[10px] uppercase px-2 py-0.5 border border-[#F59E0B]/60 text-[#FCD34D]">
                    UNCERTAIN
                  </span>
                )}
              </div>
              {latestFrame?.uncertaintyReason && (
                <p className="text-[11px] font-mono text-[#F59E0B] mt-1">
                  {latestFrame.uncertaintyReason}
                </p>
              )}

              <div className="grid grid-cols-4 gap-2.5 mt-4 pt-3 border-t border-[#22252E] font-mono tabular-nums">
                <div>
                  <p className="text-[10px] text-[#64748B] uppercase">Conf</p>
                  <p className="text-sm text-[#F37321] mt-0.5">
                    {latestFrame ? `${Math.round(latestFrame.temporalConfidence * 100)}%` : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] text-[#64748B] uppercase">Duration</p>
                  <p className="text-sm text-white mt-0.5">
                    {latestFrame?.activityDurationSec !== undefined
                      ? `${latestFrame.activityDurationSec.toFixed(1)}s`
                      : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] text-[#64748B] uppercase">Stability</p>
                  <p className="text-sm text-white mt-0.5">
                    {latestFrame ? `${Math.round(latestFrame.temporalStability * 100)}%` : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] text-[#64748B] uppercase">FPS / Lat</p>
                  <p className="text-sm text-white mt-0.5">
                    {latestFrame ? `${latestFrame.fps.toFixed(0)}/${latestFrame.latencyMs}ms` : '—'}
                  </p>
                </div>
              </div>

              {/* Model Capability Honesty Strip */}
              <div className="mt-3 pt-2.5 border-t border-[#22252E] font-mono text-[10px] flex items-center justify-between gap-2">
                <span className="text-[#64748B] truncate">
                  MODEL: {latestFrame?.modelVersion || health?.aiService.activeModel || 'tara-skeleton-tcn-v2-baseline'}
                </span>
                <span className={latestFrame?.modelTrained ? 'text-[#22C55E] shrink-0' : 'text-[#F59E0B] shrink-0'}>
                  {latestFrame?.modelTrained ? 'TRAINED TCN' : 'BASELINE / DEMO'}
                </span>
              </div>
            </div>
          </div>

          {/* Recent Transitions Timeline */}
          {latestFrame && latestFrame.recentTransitions && latestFrame.recentTransitions.length > 0 && (
            <div className="bg-[#0A0B0E] border border-[#22252E] p-4">
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#64748B] border-b border-[#22252E] pb-2 mb-2.5">
                RECENT ACTIVITY TRANSITIONS
              </p>
              <div className="space-y-1.5 max-h-28 overflow-y-auto">
                {latestFrame.recentTransitions.slice(0, 4).map((tr, idx) => (
                  <div
                    key={`${tr.timestamp}-${idx}`}
                    className="flex items-center justify-between text-[11px] font-mono tabular-nums"
                  >
                    <span className="text-[#CBD5E1] truncate pr-2">
                      {tr.fromActivity} <span className="text-[#F37321]">→</span> {tr.toActivity}
                    </span>
                    <span className="text-[#64748B] shrink-0">
                      {tr.previousDurationSec.toFixed(1)}s
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Detected Astronauts, Objects & HOI */}
          <div className="bg-[#0A0B0E] border border-[#22252E] p-5 space-y-4">
            <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#64748B] border-b border-[#22252E] pb-2.5">
              SCENE ENTITIES &amp; HOI ASSOCIATIONS
            </p>

            <div>
              <p className="font-mono text-[10px] uppercase text-[#94A3B8] mb-1.5">
                Astronauts ({latestFrame?.persons.length || 0})
              </p>
              {latestFrame?.persons.map((p) => (
                <div
                  key={p.trackId}
                  className="flex items-center justify-between text-xs py-1.5 border-b border-[#22252E]/60 font-mono tabular-nums"
                >
                  <span className="text-white">
                    {p.trackId} · {p.label}
                  </span>
                  <span className="text-[#F37321]">{Math.round(p.confidence * 100)}%</span>
                </div>
              ))}
              {!latestFrame && <p className="text-xs text-[#64748B]">No subjects tracked.</p>}
            </div>

            <div>
              <p className="font-mono text-[10px] uppercase text-[#94A3B8] mb-1.5">
                Equipment Objects ({latestFrame?.objects.length || 0})
              </p>
              <div className="space-y-1">
                {latestFrame?.objects.map((o) => (
                  <div
                    key={o.trackId}
                    className="flex items-center justify-between text-xs py-1 border-b border-[#22252E]/60 font-mono tabular-nums"
                  >
                    <span className="text-[#CBD5E1]">
                      {o.trackId} · {o.label}
                    </span>
                    <span className="text-[#94A3B8]">{Math.round(o.confidence * 100)}%</span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <p className="font-mono text-[10px] uppercase text-[#94A3B8] mb-1.5">
                Human-Object Interactions ({latestFrame?.interactions.length || 0})
              </p>
              {latestFrame && latestFrame.interactions.length > 0 ? (
                <div className="space-y-1.5">
                  {latestFrame.interactions.map((hoi, idx) => (
                    <div
                      key={`${hoi.id}-${idx}`}
                      className="bg-[#000000] border border-[#22252E] px-2.5 py-2 text-xs font-mono tabular-nums"
                    >
                      <div className="flex justify-between text-white">
                        <span>
                          {hoi.interactionType.toUpperCase()} → {hoi.objectLabel}
                        </span>
                        <span
                          className={
                            hoi.status === 'verified' ? 'text-[#22C55E]' : 'text-[#F59E0B]'
                          }
                        >
                          {hoi.status.toUpperCase()}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#64748B] mt-0.5">
                        Dwell {hoi.durationSec.toFixed(1)}s · Dist {hoi.distanceNorm.toFixed(2)} ·{' '}
                        {Math.round(hoi.confidence * 100)}%
                        {hoi.coMotionScore ? ` · Co-Motion ${Math.round(hoi.coMotionScore * 100)}%` : ''}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[#64748B]">No proximal hand-object contact detected.</p>
              )}
            </div>
          </div>

          {/* Live Experiment Verification Readout */}
          {activeRun && (
            <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
              <div className="flex items-center justify-between border-b border-[#22252E] pb-2.5">
                <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#64748B]">
                  VERIFICATION ENGINE ({activeRun.experimentCode})
                </p>
                <span className="font-mono text-xs text-[#F37321] tabular-nums">
                  {activeRun.overallCompletionPct}%
                </span>
              </div>
              <div className="mt-3 space-y-2">
                {activeRun.steps.map((s) => (
                  <div key={s.stepId} className="flex items-center justify-between text-xs">
                    <span className="text-[#CBD5E1] truncate pr-2">
                      {s.order}. {s.title}
                    </span>
                    <span
                      className={`font-mono uppercase shrink-0 ${
                        s.status === 'Completed'
                          ? 'text-[#22C55E]'
                          : s.status === 'Deviated' || s.status === 'Failed'
                            ? 'text-[#EF4444]'
                            : s.status === 'In Progress' || s.status === 'Awaiting Confirmation'
                              ? 'text-[#F37321]'
                              : 'text-[#64748B]'
                      }`}
                    >
                      {s.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
