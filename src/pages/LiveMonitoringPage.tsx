import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Box,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Crosshair,
  Database,
  Download,
  FileText,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Settings,
  Square,
  Trash2,
  Upload,
  Video,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  LEGACY_ACTIVITIES_CONFIG,
  LegacyMissionReportGenerator,
  type LegacyDetection,
  type LegacyLogEntry,
  type LegacyTelemetrySnapshot,
} from '../../shared/legacyTaraEngine';
import { apiRequest } from '../lib/api';
import {
  LegacyDirectCameraPipeline,
  purgeSpeechBrowser,
  sharedVisionModels,
  speakInstantBrowser,
  type VisionModelStatus,
} from '../lib/legacyVisionEngine';
import { useTaraStore } from '../store/useTaraStore';

const GROUP_OPTIONS = [
  'Basic Human Activities',
  'Phone Activities',
  'Pen Activities',
  'Chair Activities',
  'Box Activities',
  'Bottle Activities',
  'Book Activities',
  'Multi-Object Experiment',
  'ISRO Red & Yellow Box BAS Experiment',
] as const;

type DashboardTab = 'dashboard' | 'dataset' | 'system';
type CameraEngineMode = 'direct' | 'upload';

function normalizeGroupSlug(name: string): string {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function downloadBlob(content: string | Blob, filename: string, mimeType: string) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function ViewfinderCorners({ active = false }: { active?: boolean }) {
  const tone = active ? 'border-[#F37321]/80' : 'border-white/25';
  return (
    <>
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 border-t border-l ${tone}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-2.5 right-2.5 h-3.5 w-3.5 border-t border-r ${tone}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute bottom-2.5 left-2.5 h-3.5 w-3.5 border-b border-l ${tone}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute bottom-2.5 right-2.5 h-3.5 w-3.5 border-b border-r ${tone}`}
      />
    </>
  );
}

export function LiveMonitoringPage() {
  const { user, health } = useTaraStore();

  // Core Legacy Pipeline State (matches gui/gui_manager.py session state)
  const pipelineRef = useRef<LegacyDirectCameraPipeline>(
    new LegacyDirectCameraPipeline('ISRO Red & Yellow Box BAS Experiment')
  );
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const fpsCounterRef = useRef({ frames: 0, lastReset: performance.now(), fps: 30.0 });
  const recFramesRef = useRef(0);
  const recStartSecRef = useRef(0);

  const [activeTab, setActiveTab] = useState<DashboardTab>('dashboard');
  const [selectedGroup, setSelectedGroup] = useState<string>('ISRO Red & Yellow Box BAS Experiment');
  const [streamMode, setStreamMode] = useState<CameraEngineMode>('direct');
  const [feedActive, setFeedActive] = useState<boolean>(false);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(true);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [uploadedFileUrl, setUploadedFileUrl] = useState<string | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState<string>('');
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Real MediaPipe + COCO Vision Model Status
  const [modelStatus, setModelStatus] = useState<VisionModelStatus>(sharedVisionModels.status);

  // Live Frame UI State (re-rendered on every live tick, mirroring render_ai_cards_live())
  const [activity, setActivity] = useState<string>('STANDBY');
  const [confidence, setConfidence] = useState<number>(0);
  const [interactionEvent, setInteractionEvent] = useState<string>('None');
  const [detections, setDetections] = useState<LegacyDetection[]>([]);
  const [alertMsg, setAlertMsg] = useState<string>('');
  const [lastVoiceMsg, setLastVoiceMsg] = useState<string>(
    'System active. Ready for experiment steps.'
  );
  const [fps, setFps] = useState<number>(30.0);
  const [currentIdx, setCurrentIdx] = useState<number>(0);
  const [events, setEvents] = useState<LegacyLogEntry[]>([]);
  const [telemetry, setTelemetry] = useState<LegacyTelemetrySnapshot>(() =>
    pipelineRef.current.session.telemetryTracker.computeTelemetry(640, 480, 30.0)
  );
  const [actionToast, setActionToast] = useState<string | null>(null);

  // Mission Audit Report State
  const [generatedReportHtml, setGeneratedReportHtml] = useState<string | null>(null);
  const [showReportPreview, setShowReportPreview] = useState<boolean>(false);

  // Group Dataset Module State
  const [datasetStats, setDatasetStats] = useState<Record<string, number>>({});
  const [selectedCaptureLabel, setSelectedCaptureLabel] = useState<string>(
    LEGACY_ACTIVITIES_CONFIG['ISRO Red & Yellow Box BAS Experiment'].sequence[0].activity
  );
  const [datasetNotice, setDatasetNotice] = useState<string | null>(null);

  // Video Recording & Optional IP Stream State (Tab 3: System Telemetry & Controls)
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recordingFilename, setRecordingFilename] = useState<string>('');
  const [recordingFrames, setRecordingFrames] = useState<number>(0);
  const [recordingDurationSec, setRecordingDurationSec] = useState<number>(0);
  const [recordingNotice, setRecordingNotice] = useState<string | null>(null);
  const [lastRecordingUrl, setLastRecordingUrl] = useState<string | null>(null);

  const [streamIp, setStreamIp] = useState<string>('192.168.1.100');
  const [streamPort, setStreamPort] = useState<number>(5000);
  const [isIpStreaming, setIsIpStreaming] = useState<boolean>(false);

  const voiceEnabledRef = useRef(voiceEnabled);
  useEffect(() => {
    voiceEnabledRef.current = voiceEnabled;
  }, [voiceEnabled]);

  const groupConfig = useMemo(
    () =>
      LEGACY_ACTIVITIES_CONFIG[selectedGroup] ||
      LEGACY_ACTIVITIES_CONFIG['ISRO Red & Yellow Box BAS Experiment'],
    [selectedGroup]
  );

  const steps = groupConfig.sequence;
  const currentStep = currentIdx < steps.length ? steps[currentIdx] : null;
  const nextStep = currentIdx + 1 < steps.length ? steps[currentIdx + 1] : null;
  const uniqueGroupLabels = useMemo(
    () => Array.from(new Set(steps.map((s) => s.activity))),
    [steps]
  );

  const showToast = useCallback((msg: string) => {
    setActionToast(msg);
    window.setTimeout(() => {
      setActionToast((prev) => (prev === msg ? null : prev));
    }, 3500);
  }, []);

  // Pre-warm MediaPipe PoseLandmarker Lite + COCO Neural ObjectDetector on mount (matches @st.cache_resource get_cached_pipeline())
  useEffect(() => {
    let mounted = true;
    setModelStatus((prev) => ({ ...prev, loading: true }));
    sharedVisionModels.ensureLoaded().then((st) => {
      if (mounted) setModelStatus(st);
    });

    if (navigator.mediaDevices?.enumerateDevices) {
      navigator.mediaDevices
        .enumerateDevices()
        .then((devices) => {
          if (!mounted) return;
          const cams = devices.filter((d) => d.kind === 'videoinput');
          setVideoDevices(cams);
          if (cams[0]) setSelectedDeviceId(cams[0].deviceId);
        })
        .catch(() => {
          // ignore
        });
    }

    // Load persisted legacy logs for today
    apiRequest<{ events: LegacyLogEntry[] }>('/api/legacy/logs')
      .then((res) => {
        if (mounted && Array.isArray(res.events)) {
          setEvents(res.events);
          pipelineRef.current.session.logs = [...res.events];
        }
      })
      .catch(() => {
        // ignore if empty
      });

    return () => {
      mounted = false;
    };
  }, []);

  // Load dataset statistics whenever active group changes
  const fetchDatasetStats = useCallback(async (group: string) => {
    try {
      const res = await apiRequest<{ stats: Record<string, number> }>(
        `/api/legacy/dataset/stats?group=${encodeURIComponent(group)}`
      );
      if (res.stats) setDatasetStats(res.stats);
    } catch {
      const fallback: Record<string, number> = {};
      const seq = LEGACY_ACTIVITIES_CONFIG[group]?.sequence || [];
      for (const s of seq) fallback[s.activity] = 0;
      setDatasetStats(fallback);
    }
  }, []);

  useEffect(() => {
    void fetchDatasetStats(selectedGroup);
    const firstLbl = LEGACY_ACTIVITIES_CONFIG[selectedGroup]?.sequence[0]?.activity || 'Stand';
    setSelectedCaptureLabel(firstLbl);
  }, [selectedGroup, fetchDatasetStats]);

  // Persist completed / out-of-sequence log events to data/logs/experiment_log_YYYYMMDD.json
  const persistLogEntry = useCallback(async (entry: LegacyLogEntry) => {
    try {
      await apiRequest('/api/legacy/logs/append', {
        method: 'POST',
        body: JSON.stringify(entry),
      });
    } catch {
      // non-fatal
    }
  }, []);

  // Persist dataset sample (auto-captured on step completion or manual capture)
  const persistDatasetSample = useCallback(
    async (
      groupName: string,
      label: string,
      imageBase64: string | null,
      metadata: Record<string, unknown>
    ) => {
      try {
        const res = await apiRequest<{ saved: boolean; stats: Record<string, number> }>(
          '/api/legacy/dataset/save',
          {
            method: 'POST',
            body: JSON.stringify({
              groupName,
              label,
              imageBase64: imageBase64 || undefined,
              metadata,
            }),
          }
        );
        if (res.stats) setDatasetStats(res.stats);
        return true;
      } catch {
        return false;
      }
    },
    []
  );

  // Stop local video recording cleanly
  const stopVideoRecording = useCallback(() => {
    const rec = mediaRecorderRef.current;
    pipelineRef.current.isRecording = false;
    setIsRecording(false);
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
  }, []);

  // Stop live camera / video loop cleanly (matches gui_manager.py lines 2800-2817)
  const stopFeed = useCallback(() => {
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
    if (pipelineRef.current.isRecording) {
      stopVideoRecording();
    }
    pipelineRef.current.setStandby();
    setFeedActive(false);
    setActivity('STANDBY');
    setConfidence(0);
    setDetections([]);
    setInteractionEvent('None');
    setAlertMsg('');
  }, [stopVideoRecording]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (uploadedFileUrl) URL.revokeObjectURL(uploadedFileUrl);
      if (lastRecordingUrl) URL.revokeObjectURL(lastRecordingUrl);
      purgeSpeechBrowser();
    };
  }, [uploadedFileUrl, lastRecordingUrl]);

  // Start Live Mission Feed (Real Hardware Webcam or Uploaded Video -> Real MediaPipe Pose + COCO Neural Object Detector)
  const startFeed = useCallback(
    async (modeOverride?: CameraEngineMode) => {
      const targetMode = modeOverride || streamMode;
      stopFeed();
      setCameraError(null);

      // Ensure MediaPipe PoseLandmarker + COCO ObjectDetector are loaded
      const st = await sharedVisionModels.ensureLoaded();
      setModelStatus(st);
      if (!st.ready) {
        setCameraError(
          st.error || 'Vision models failed to initialize. Check network or browser WebGL support.'
        );
        return;
      }

      const video = videoRef.current;
      if (!video) return;

      if (targetMode === 'direct') {
        if (!navigator.mediaDevices?.getUserMedia) {
          setCameraError(
            'Camera hardware access (getUserMedia) is unavailable in this browser context. You can switch to "Uploaded Video File" to run MediaPipe + Object Detection on recorded footage.'
          );
          return;
        }
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: selectedDeviceId
              ? { deviceId: { exact: selectedDeviceId }, width: { ideal: 640 }, height: { ideal: 480 } }
              : { width: { ideal: 640 }, height: { ideal: 480 } },
            audio: false,
          });
          mediaStreamRef.current = stream;
          video.srcObject = stream;
          video.muted = true;
          await video.play();
        } catch (err) {
          setCameraError(
            `Unable to open hardware camera: ${
              err instanceof Error ? err.message : 'No camera detected or permission denied.'
            } Switch to "Uploaded Video File" to run the exact MediaPipe + Object AI pipeline on a local video.`
          );
          return;
        }
      } else {
        if (!uploadedFileUrl) {
          setCameraError('Select a local MP4/WebM video file before starting the feed.');
          return;
        }
        try {
          video.srcObject = null;
          video.src = uploadedFileUrl;
          video.loop = true;
          video.muted = true;
          await video.play();
        } catch (err) {
          setCameraError(
            `Video playback failed: ${err instanceof Error ? err.message : 'Unsupported format.'}`
          );
          return;
        }
      }

      setFeedActive(true);
      fpsCounterRef.current = { frames: 0, lastReset: performance.now(), fps: 30.0 };

      let lastUiSyncMs = 0;

      const loop = (nowMs: number) => {
        const vid = videoRef.current;
        const canvas = canvasRef.current;
        if (!vid || !canvas) return;

        fpsCounterRef.current.frames += 1;
        if (nowMs - fpsCounterRef.current.lastReset >= 500) {
          fpsCounterRef.current.fps =
            (fpsCounterRef.current.frames * 1000) / (nowMs - fpsCounterRef.current.lastReset);
          fpsCounterRef.current.frames = 0;
          fpsCounterRef.current.lastReset = nowMs;
        }

        if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            const snap = pipelineRef.current.processVideoFrame(
              vid,
              ctx,
              canvas.width,
              canvas.height,
              nowMs,
              fpsCounterRef.current.fps,
              {
                voiceEnabled: voiceEnabledRef.current,
                onStepCompleted: (payload) => {
                  setEvents([...pipelineRef.current.session.logs]);
                  void persistLogEntry(payload.logEntry);
                  void persistDatasetSample(payload.groupName, payload.activity, payload.rawFrameDataUrl, {
                    step: payload.stepId,
                    activity_group: payload.groupName,
                    expected_object: payload.expectedObject,
                    confidence: payload.confidence,
                    interaction_event: payload.interactionEvent,
                    detected_objects: payload.detectedObjects,
                  });
                },
                onOutOfSequence: (entry) => {
                  setEvents([...pipelineRef.current.session.logs]);
                  void persistLogEntry(entry);
                },
              }
            );

            if (pipelineRef.current.isRecording) {
              recFramesRef.current += 1;
            }

            // Throttle React state sync to ~12 Hz while canvas renders smoothly at 30+ FPS
            if (nowMs - lastUiSyncMs >= 80 || snap.stepAdvanced || snap.logEntry) {
              lastUiSyncMs = nowMs;
              setActivity(snap.activity);
              setConfidence(snap.confidence);
              setInteractionEvent(snap.interactionEvent);
              setDetections(snap.detections);
              setAlertMsg(snap.alertMsg);
              if (snap.lastVoiceMessage) setLastVoiceMsg(snap.lastVoiceMessage);
              setFps(snap.fps);
              setCurrentIdx(snap.currentStepIdx);
              setTelemetry(snap.telemetry);
              if (pipelineRef.current.isRecording) {
                setRecordingFrames(recFramesRef.current);
                setRecordingDurationSec(
                  Number(Math.max(0, Date.now() / 1000 - recStartSecRef.current).toFixed(1))
                );
              }
            }
          }
        }

        rafRef.current = requestAnimationFrame(loop);
      };

      rafRef.current = requestAnimationFrame(loop);
    },
    [
      streamMode,
      stopFeed,
      selectedDeviceId,
      uploadedFileUrl,
      persistLogEntry,
      persistDatasetSample,
    ]
  );

  // Switch Experiment Module (matches gui_manager.py lines 2590-2604)
  const handleGroupChange = (nextGroup: string) => {
    setSelectedGroup(nextGroup);
    pipelineRef.current.setActivityGroup(nextGroup, voiceEnabled);
    setCurrentIdx(0);
    setActivity(feedActive ? 'Unknown' : 'STANDBY');
    setConfidence(0);
    setDetections([]);
    setInteractionEvent('None');
    setAlertMsg('');
    setLastVoiceMsg(`Switched to ${nextGroup}.`);
    setGeneratedReportHtml(null);
  };

  // Reset Experiment Sequence (matches gui_manager.py lines 2872-2877)
  const handleResetSequence = () => {
    pipelineRef.current.resetSequence();
    setCurrentIdx(0);
    setAlertMsg('');
    setActivity(feedActive ? 'Unknown' : 'STANDBY');
    setConfidence(0);
    showToast('Experiment sequence reset back to Step 1!');
  };

  // Test Voice Alert Audio (matches gui_manager.py lines 2735-2736)
  const handleTestVoice = () => {
    const msg = 'TARA AI Audio System online. Voice alert test nominal.';
    setLastVoiceMsg(msg);
    speakInstantBrowser(msg);
  };

  // Generate Mission Audit Report (matches gui_manager.py lines 2942-2981)
  const handleGenerateReport = () => {
    const html = LegacyMissionReportGenerator.generateHtmlReport({
      experimentName: selectedGroup,
      steps,
      currentIdx,
      events,
      operatorName: user?.name || 'ISRO Astronaut Crew Payload Specialist',
    });
    setGeneratedReportHtml(html);
    setShowReportPreview(true);
    showToast('Mission Completion Audit Report generated successfully!');
  };

  // Manual Dataset Capture (matches gui_manager.py lines 3003-3022)
  const handleCaptureManualSample = async () => {
    const rawDataUrl = pipelineRef.current.getLatestRawFrameDataUrl();
    if (!feedActive || !rawDataUrl) {
      setDatasetNotice(
        'Please start the Live Mission Feed first so a real camera/video frame can be captured.'
      );
      return;
    }
    const ok = await persistDatasetSample(selectedGroup, selectedCaptureLabel, rawDataUrl, {
      activity_group: selectedGroup,
      interaction_event: interactionEvent,
      detected_objects: detections.map((d) => d.class),
    });
    if (ok) {
      setDatasetNotice(
        `Captured sample for '${selectedCaptureLabel}' in '${selectedGroup}' dataset!`
      );
    } else {
      setDatasetNotice('Failed to save frame sample.');
    }
  };

  // Clear Dataset Storage (matches gui_manager.py lines 3027-3034)
  const handleClearDataset = async () => {
    try {
      const res = await apiRequest<{ cleared: boolean; stats: Record<string, number> }>(
        '/api/legacy/dataset/clear',
        {
          method: 'POST',
          body: JSON.stringify({ groupName: selectedGroup, groupOnly: false }),
        }
      );
      if (res.cleared) {
        setDatasetStats(res.stats || {});
        setDatasetNotice('Dataset storage completely cleared! All sample counts reset to 0.');
      }
    } catch {
      setDatasetNotice('Failed to clear dataset folder.');
    }
  };

  // Local Video Recording Controls using real MediaRecorder on live annotated canvas
  const handleStartVideoRecording = () => {
    const canvas = canvasRef.current;
    if (!canvas || !feedActive) {
      setRecordingNotice('Start the Live Mission Feed first before starting video recording.');
      return;
    }
    if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) {
      setRecordingNotice('MediaRecorder is unavailable in this browser.');
      return;
    }
    try {
      const stream = canvas.captureStream(30);
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';
      const recorder = new MediaRecorder(stream, { mimeType });
      recordedChunksRef.current = [];
      const ts = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 15);
      const fname = `data/recordings/tara_mission_${ts}.webm`;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recordedChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(recordedChunksRef.current, { type: 'video/webm' });
        if (lastRecordingUrl) URL.revokeObjectURL(lastRecordingUrl);
        const url = URL.createObjectURL(blob);
        setLastRecordingUrl(url);
        const dur = Number(Math.max(0, Date.now() / 1000 - recStartSecRef.current).toFixed(1));
        setRecordingNotice(
          `Stopped recording! Saved ${recFramesRef.current} frames (${dur}s) to ${fname}`
        );
      };

      recorder.start(250);
      mediaRecorderRef.current = recorder;
      pipelineRef.current.isRecording = true;
      recFramesRef.current = 0;
      recStartSecRef.current = Date.now() / 1000;
      setRecordingFilename(fname);
      setRecordingFrames(0);
      setRecordingDurationSec(0);
      setIsRecording(true);
      setRecordingNotice('Started local video recording!');
    } catch (err) {
      setRecordingNotice(
        `Recording start failed: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    }
  };

  const handleStopVideoRecording = () => {
    if (!isRecording) {
      setRecordingNotice('Video recording is not currently active.');
      return;
    }
    stopVideoRecording();
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (uploadedFileUrl) URL.revokeObjectURL(uploadedFileUrl);
    const url = URL.createObjectURL(file);
    setUploadedFileUrl(url);
    setUploadedFileName(file.name);
    setCameraError(null);
  };

  const confPctNum = Math.round(confidence * 100);
  const isAlertActive = Boolean(alertMsg);
  const reqObjects = groupConfig.required_objects;
  const pythonYoloOnline = health?.aiService.status === 'Online';

  // Exact ModelManager & Pose3DEstimator JSON payloads for System Telemetry tab
  const modelArchitectureJson = {
    mode: 'PROTOTYPE MODE (MediaPipe PoseLandmarker + COCO/YOLOv8 + HSV Color AI)',
    pose_model: modelStatus.poseStatus,
    object_model: pythonYoloOnline
      ? 'LOADED (Python Ultralytics YOLOv8n + Browser COCO Neural Detector)'
      : modelStatus.objectStatus,
    har_model: 'PROTOTYPE / RULE-BASED MULTIMODAL (history_size=5)',
    hmr_3d_model: 'NOT ENABLED (Modular Stub)',
  };

  const pose3dStubJson = {
    enabled: false,
    status: 'Not enabled (Stub for future 3D HMR)',
    mesh_vertices: null,
    '3d_landmarks': null,
    orientation_rack_coords: 'N/A (Microgravity Agnostic)',
  };

  const completedStepsCount = Math.min(currentIdx, steps.length);
  const sequenceProgressPct =
    steps.length > 0 ? Math.round((completedStepsCount / steps.length) * 100) : 0;

  return (
    <div className="space-y-6 text-white">
      {/* 1. Hanwha Space Hub Operational Mission Header Strip */}
      <section className="relative bg-[#0A0B0E] border border-[#22252E] p-5 lg:p-6">
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-5">
          <div className="min-w-0">
            <p className="font-mono text-[11px] tracking-[0.2em] uppercase text-[#F37321] whitespace-nowrap">
              BAS · Watch &amp; Verify Stage · Real-Time HAR
            </p>
            <h1 className="font-display text-2xl lg:text-3xl font-semibold text-white tracking-tight mt-1">
              Live Astronaut Monitoring Console
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-[#94A3B8] tabular-nums">
              <span className={feedActive ? 'text-[#22C55E]' : 'text-[#F37321]'}>
                {feedActive ? '● CAM-01 LIVE' : '○ CAM-01 STANDBY'}
              </span>
              <span aria-hidden="true" className="text-[#333845]">
                /
              </span>
              <span>
                Pose AI:{' '}
                <span className={modelStatus.ready ? 'text-white' : 'text-[#F59E0B]'}>
                  {modelStatus.loading
                    ? 'Initializing'
                    : modelStatus.ready
                      ? 'MediaPipe Lite'
                      : 'Unavailable'}
                </span>
              </span>
              <span aria-hidden="true" className="text-[#333845]">
                /
              </span>
              <span>
                Object AI:{' '}
                <span className="text-white">
                  {pythonYoloOnline ? 'YOLOv8n + HSV' : 'COCO Neural + HSV'}
                </span>
              </span>
              <span aria-hidden="true" className="text-[#333845]">
                /
              </span>
              <span>
                Progress:{' '}
                <span className="text-white">
                  {completedStepsCount}/{steps.length} steps ({sequenceProgressPct}%)
                </span>
              </span>
            </div>
          </div>

          {/* Right Action Cluster: Experiment Selector + Primary Chamfered Feed CTA */}
          <div className="flex flex-col sm:flex-row sm:items-end gap-3 shrink-0">
            <div className="min-w-[260px]">
              <label
                htmlFor="dash_group_selector"
                className="block font-mono text-[10px] uppercase tracking-[0.16em] text-[#64748B] mb-1.5"
              >
                Active Experiment Module
              </label>
              <select
                id="dash_group_selector"
                value={selectedGroup}
                onChange={(e) => handleGroupChange(e.target.value)}
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2.5 text-xs font-mono text-white outline-none focus:border-[#F37321] transition-colors"
              >
                {GROUP_OPTIONS.map((grp) => (
                  <option key={grp} value={grp}>
                    {grp}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => {
                if (feedActive) {
                  stopFeed();
                } else {
                  void startFeed();
                }
              }}
              className={
                feedActive
                  ? 'inline-flex items-center justify-center gap-2 px-5 py-2.5 border border-[#EF4444] bg-[#EF4444]/15 text-[#FCA5A5] hover:bg-[#EF4444]/25 font-mono text-xs font-semibold uppercase tracking-[0.1em] transition-colors cursor-pointer whitespace-nowrap shrink-0'
                  : 'btn-hud-primary py-2.5 px-5 shrink-0'
              }
            >
              {feedActive ? (
                <>
                  <Square className="w-3.5 h-3.5 fill-current" />
                  Stop Live Feed
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" />
                  Start Live Feed
                </>
              )}
            </button>
          </div>
        </div>

        {/* Active Module Descriptor */}
        <div className="mt-4 pt-3.5 border-t border-[#22252E] flex flex-col md:flex-row md:items-center justify-between gap-2 text-xs">
          <p className="text-[#94A3B8]">{groupConfig.description}</p>
          <span className="font-mono text-[11px] text-[#64748B] shrink-0 tabular-nums">
            {telemetry.bandwidth_label} · Edge JSON Telemetry Active
          </span>
        </div>
      </section>

      {/* 2. Subsystem Status & Spacecraft Edge Bandwidth Telemetry Grid */}
      <section className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 border border-[#22252E] bg-[#0A0B0E] divide-y sm:divide-y-0 divide-x divide-[#22252E]">
        {[
          {
            label: 'Camera Link',
            val: feedActive ? 'CONNECTED' : 'STANDBY',
            tone: feedActive ? 'text-[#22C55E]' : 'text-[#94A3B8]',
          },
          {
            label: 'Pose AI',
            val: modelStatus.loading ? 'LOADING' : modelStatus.ready ? 'MEDIAPIPE' : 'ERROR',
            tone: modelStatus.ready
              ? 'text-[#22C55E]'
              : modelStatus.error
                ? 'text-[#EF4444]'
                : 'text-[#F59E0B]',
          },
          {
            label: 'Object AI',
            val: modelStatus.loading ? 'LOADING' : 'YOLOv8',
            tone: modelStatus.ready ? 'text-[#22C55E]' : 'text-[#F59E0B]',
          },
          {
            label: 'HAR Engine',
            val: 'MULTIMODAL',
            tone: 'text-white',
          },
          {
            label: 'Voice AI',
            val: voiceEnabled ? 'ACTIVE' : 'MUTED',
            tone: voiceEnabled ? 'text-[#22C55E]' : 'text-[#64748B]',
          },
          {
            label: 'Recording',
            val: isRecording ? 'REC ●' : 'READY',
            tone: isRecording ? 'text-[#EF4444]' : 'text-[#94A3B8]',
          },
          {
            label: 'IP Stream',
            val: isIpStreaming ? 'LINKED' : 'OFFLINE',
            tone: isIpStreaming ? 'text-[#22C55E]' : 'text-[#64748B]',
          },
          {
            label: 'Mission',
            val: currentStep ? 'RUNNING' : 'COMPLETE',
            tone: currentStep ? 'text-[#F37321]' : 'text-[#22C55E]',
          },
        ].map((item) => (
          <div key={item.label} className="px-3.5 py-3">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#64748B] truncate">
              {item.label}
            </div>
            <div className={`font-mono text-xs font-semibold mt-1 tabular-nums ${item.tone}`}>
              {item.val}
            </div>
          </div>
        ))}
      </section>

      {/* Spacecraft Edge Bandwidth Telemetry Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#0A0B0E] border border-[#22252E] p-4">
          <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-[#64748B]">
            <span>Raw Video Overhead</span>
            <Camera className="w-3.5 h-3.5 text-[#64748B]" />
          </div>
          <p className="font-mono tabular-nums text-2xl font-semibold text-white mt-2">
            {telemetry.raw_video_rate_str}
          </p>
          <p className="text-[11px] font-mono text-[#94A3B8] mt-1">
            Uncompressed 1080p downlink baseline
          </p>
        </div>

        <div className="bg-[#0A0B0E] border border-[#22252E] p-4">
          <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-[#64748B]">
            <span>Edge AI Telemetry</span>
            <Cpu className="w-3.5 h-3.5 text-[#F37321]" />
          </div>
          <p className="font-mono tabular-nums text-2xl font-semibold text-[#22C55E] mt-2">
            {telemetry.ai_telemetry_rate_str}
          </p>
          <p className="text-[11px] font-mono text-[#94A3B8] mt-1">
            Lightweight JSON event stream
          </p>
        </div>

        <div className="bg-[#0A0B0E] border border-[#22252E] p-4">
          <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-[#64748B]">
            <span>Bandwidth Saved</span>
            <Activity className="w-3.5 h-3.5 text-[#F37321]" />
          </div>
          <p className="font-mono tabular-nums text-2xl font-semibold text-[#F37321] mt-2">
            {telemetry.data_saved_str}
          </p>
          <p className="text-[11px] font-mono text-[#94A3B8] mt-1">
            Onboard orbital edge compression ratio
          </p>
        </div>

        <div className="bg-[#0A0B0E] border border-[#22252E] p-4">
          <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-[#64748B]">
            <span>Edge Processing</span>
            <Radio className="w-3.5 h-3.5 text-[#22C55E]" />
          </div>
          <p className="font-mono tabular-nums text-2xl font-semibold text-white mt-2">
            {fps.toFixed(1)}{' '}
            <span className="text-xs font-normal text-[#64748B]">FPS</span>
          </p>
          <p className="text-[11px] font-mono text-[#22C55E] mt-1">
            ● Onboard Edge HAR Active
          </p>
        </div>
      </section>

      {actionToast && (
        <div className="bg-[#22C55E]/10 border border-[#22C55E]/40 px-4 py-3 text-xs font-mono text-[#86EFAC]">
          {actionToast}
        </div>
      )}

      {/* 3. Architectural Tab Navigation (Hanwha Space Hub Hairline Tabs) */}
      <nav
        aria-label="Live monitoring workspaces"
        className="flex flex-wrap items-center gap-6 border-b border-[#22252E]"
      >
        {(
          [
            { id: 'dashboard', label: 'Live Mission Dashboard', icon: Camera },
            { id: 'dataset', label: 'Group Dataset Module', icon: Database },
            { id: 'system', label: 'System Telemetry & Controls', icon: Settings },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 pb-3.5 text-xs font-mono uppercase tracking-[0.14em] transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 -mb-px ${
                active
                  ? 'border-[#F37321] text-white font-semibold'
                  : 'border-transparent text-[#64748B] hover:text-[#CBD5E1]'
              }`}
            >
              <Icon className={`w-3.5 h-3.5 ${active ? 'text-[#F37321]' : ''}`} />
              {tab.label}
            </button>
          );
        })}
      </nav>

      {/* ==================== TAB 1: LIVE MISSION DASHBOARD ==================== */}
      {activeTab === 'dashboard' && (
        <div className="space-y-6">
          {/* Active Deviation / Missing Object Alert Banner */}
          {isAlertActive && (
            <div className="bg-[#EF4444]/10 border border-[#EF4444]/60 px-5 py-4 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-[#EF4444] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-[#EF4444]">
                  Sequence Deviation Alert · {alertMsg}
                </div>
                <p className="text-xs text-[#FCA5A5] mt-1">
                  Sequence validation active. Perform the required action or present the expected
                  experiment payload object within camera view.
                </p>
              </div>
            </div>
          )}

          {/* Asymmetric Operational Split: 7-col Optical Viewport + 5-col Intelligence Rail */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* LEFT 7 COLS: Live Optical Viewport (Exact 640x480 Legacy Canvas & Controls) */}
            <div className="xl:col-span-7 bg-[#0A0B0E] border border-[#22252E]">
              {/* Viewport Header Ribbon */}
              <div className="px-5 py-3.5 border-b border-[#22252E] flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Crosshair className="w-4 h-4 text-[#F37321] shrink-0" />
                  <span className="font-mono text-xs uppercase tracking-[0.12em] text-white truncate">
                    Live Monitor · {selectedGroup}
                  </span>
                </div>
                <div className="flex items-center gap-2.5 font-mono text-xs tabular-nums shrink-0 whitespace-nowrap">
                  <span className={feedActive ? 'text-[#EF4444] font-semibold' : 'text-[#64748B]'}>
                    {feedActive ? '● LIVE' : '○ OFFLINE'}
                  </span>
                  <span aria-hidden="true" className="text-[#333845]">
                    /
                  </span>
                  <span className="text-[#94A3B8]">CAM-01 · {fps.toFixed(1)} FPS</span>
                </div>
              </div>

              {/* Source Mode & Hardware Toolbar */}
              <div className="px-5 py-3 border-b border-[#22252E] bg-[#000000]/60 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="inline-flex items-center border border-[#22252E] bg-[#000000] p-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (feedActive) stopFeed();
                        setStreamMode('direct');
                        setCameraError(null);
                      }}
                      className={`px-3 py-1.5 font-mono text-[11px] uppercase tracking-[0.08em] transition-colors cursor-pointer whitespace-nowrap ${
                        streamMode === 'direct'
                          ? 'bg-[#F37321] text-black font-semibold'
                          : 'text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      Direct Camera
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (feedActive) stopFeed();
                        setStreamMode('upload');
                        setCameraError(null);
                      }}
                      className={`px-3 py-1.5 font-mono text-[11px] uppercase tracking-[0.08em] transition-colors cursor-pointer whitespace-nowrap ${
                        streamMode === 'upload'
                          ? 'bg-[#F37321] text-black font-semibold'
                          : 'text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      Uploaded Video
                    </button>
                  </div>

                  <span
                    className={`font-mono text-[11px] whitespace-nowrap ${
                      modelStatus.ready ? 'text-[#22C55E]' : 'text-[#64748B]'
                    }`}
                  >
                    {modelStatus.loading
                      ? 'Loading MediaPipe + COCO...'
                      : modelStatus.ready
                        ? '● Models pre-warmed'
                        : modelStatus.error || 'Model initializing'}
                  </span>
                </div>

                {/* Device Selector or Video File Picker */}
                {streamMode === 'direct' && videoDevices.length > 0 && (
                  <div className="flex items-center gap-3">
                    <label
                      htmlFor="camera_device_select"
                      className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#64748B] shrink-0"
                    >
                      Optical Input
                    </label>
                    <select
                      id="camera_device_select"
                      value={selectedDeviceId}
                      onChange={(e) => setSelectedDeviceId(e.target.value)}
                      disabled={feedActive}
                      className="flex-1 bg-[#000000] border border-[#22252E] px-3 py-1.5 text-xs font-mono text-white outline-none focus:border-[#F37321] disabled:opacity-50"
                    >
                      {videoDevices.map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `Camera Hardware ${idx + 1}`}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {streamMode === 'upload' && (
                  <label className="flex items-center justify-between w-full bg-[#000000] border border-[#22252E] hover:border-[#F37321] px-3.5 py-2 text-xs font-mono text-[#CBD5E1] cursor-pointer transition-colors">
                    <span className="truncate">
                      {uploadedFileName || 'Select local MP4 / WebM experiment video file...'}
                    </span>
                    <Upload className="w-4 h-4 text-[#F37321] shrink-0 ml-2" />
                    <input
                      type="file"
                      accept="video/*"
                      onChange={handleFileUpload}
                      className="hidden"
                    />
                  </label>
                )}

                {cameraError && (
                  <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 px-3.5 py-2.5 text-xs font-mono text-[#FCA5A5]">
                    {cameraError}
                  </div>
                )}
              </div>

              {/* Optical Stage: Hidden <video> + Exact Legacy 640x480 Annotated <canvas> */}
              <div className="p-4 lg:p-5 bg-[#000000]">
                <div className="relative border border-[#22252E] bg-[#050608] aspect-[4/3] w-full overflow-hidden">
                  <ViewfinderCorners active={feedActive} />
                  <video ref={videoRef} playsInline muted className="hidden" />
                  <canvas
                    ref={canvasRef}
                    width={640}
                    height={480}
                    data-testid="live-monitoring-canvas"
                    className={`w-full h-full object-contain ${feedActive ? 'block' : 'hidden'}`}
                  />

                  {!feedActive && (
                    <div className="tara-grid-bg w-full h-full flex flex-col items-center justify-center p-6 text-center">
                      <div className="w-12 h-12 border border-[#22252E] bg-[#0A0B0E] flex items-center justify-center mb-4">
                        <Camera className="w-5 h-5 text-[#F37321]" />
                      </div>
                      <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#F37321]">
                        Optical Channel Standby
                      </p>
                      <h2 className="font-display text-xl font-semibold text-white mt-1.5">
                        Mission Feed Offline
                      </h2>
                      <p className="text-xs text-[#94A3B8] mt-2 max-w-md leading-relaxed">
                        Start the live feed to activate real-time MediaPipe PoseLandmarker (33
                        keypoints), neural COCO/YOLOv8 object detection, and HSV Red/Yellow Box
                        analysis with direct canvas bounding boxes and telemetry overlays.
                      </p>
                      <div className="mt-5 font-mono text-[11px] text-[#94A3B8] border border-[#22252E] bg-[#0A0B0E] px-3.5 py-2">
                        {modelStatus.loading ? (
                          <span>Pre-warming MediaPipe Pose &amp; Object Detection models...</span>
                        ) : modelStatus.ready ? (
                          <span className="text-[#22C55E]">
                            ● AI Models Pre-Warmed &amp; Ready (0.0s Startup Delay)
                          </span>
                        ) : (
                          <span className="text-[#F59E0B]">
                            Model Status: {modelStatus.error || 'Initializing'}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* RIGHT 5 COLS: Real-Time HAR, Object Tracking, Payload Requirements, Voice Guidance */}
            <div className="xl:col-span-5 space-y-5">
              {/* Real-Time HAR & Confidence Card */}
              <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
                <div className="flex items-center justify-between border-b border-[#22252E] pb-3">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#64748B]">
                      Understand Stage · Multimodal HAR
                    </p>
                    <h2 className="font-display text-base font-medium text-white mt-0.5">
                      Real-Time Activity Recognition
                    </h2>
                  </div>
                  <span
                    className={`font-mono text-[11px] uppercase tracking-[0.1em] ${
                      isAlertActive
                        ? 'text-[#EF4444]'
                        : feedActive
                          ? 'text-[#22C55E]'
                          : 'text-[#64748B]'
                    }`}
                  >
                    {isAlertActive ? '▲ Alert' : feedActive ? '● Match Active' : 'Standby'}
                  </span>
                </div>

                <div className="mt-4 flex items-baseline justify-between gap-4">
                  <div className="font-display text-2xl font-semibold text-white tracking-tight truncate">
                    {activity}
                  </div>
                  <div className="font-mono tabular-nums text-2xl font-semibold text-[#F37321] shrink-0">
                    {confPctNum}
                    <span className="text-xs font-normal text-[#64748B] ml-0.5">%</span>
                  </div>
                </div>

                <div className="mt-3 h-1.5 w-full bg-[#14161D] overflow-hidden">
                  <div
                    className="h-full bg-[#F37321] transition-all duration-150"
                    style={{ width: `${Math.min(100, Math.max(0, confPctNum))}%` }}
                  />
                </div>

                <div className="mt-4 pt-3.5 border-t border-[#22252E] grid grid-cols-2 gap-4 text-xs">
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#64748B]">
                      Hand-Object Interaction
                    </div>
                    <div className="font-mono text-xs text-white mt-1 truncate">
                      {interactionEvent}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#64748B]">
                      Validation Status
                    </div>
                    <div
                      className={`font-mono text-xs mt-1 truncate ${
                        isAlertActive
                          ? 'text-[#EF4444]'
                          : feedActive
                            ? 'text-[#22C55E]'
                            : 'text-[#94A3B8]'
                      }`}
                    >
                      {isAlertActive
                        ? alertMsg
                        : feedActive
                          ? 'Confirmed · Nominal'
                          : 'Awaiting optical feed'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Object Tracking & Required Payload Objects */}
              <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
                <div className="flex items-center justify-between border-b border-[#22252E] pb-3">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#64748B]">
                      YOLOv8 / COCO + HSV Color AI
                    </p>
                    <h2 className="font-display text-base font-medium text-white mt-0.5">
                      Object Tracking &amp; Payload
                    </h2>
                  </div>
                  <span className="font-mono text-xs text-[#94A3B8] tabular-nums">
                    {detections.length} tracked
                  </span>
                </div>

                <div className="mt-3.5">
                  {detections.length > 0 ? (
                    <div className="divide-y divide-[#22252E] border border-[#22252E] bg-[#000000]">
                      {detections.map((d, idx) => (
                        <div
                          key={`${d.class}-${idx}`}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Box className="w-3.5 h-3.5 text-[#F37321] shrink-0" />
                            <span className="text-xs font-medium text-white truncate">
                              {d.class}
                            </span>
                            <span className="font-mono text-[10px] text-[#64748B] uppercase">
                              · {d.engine || 'YOLO'}
                            </span>
                          </div>
                          <span className="font-mono text-xs font-semibold text-[#22C55E] tabular-nums shrink-0">
                            {Math.round(d.confidence * 100)}%
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="border border-[#22252E] bg-[#000000] px-3.5 py-3 text-xs font-mono text-[#64748B]">
                      No experiment payload objects detected in current frame.
                    </div>
                  )}
                </div>

                <div className="mt-4 pt-3.5 border-t border-[#22252E]">
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#64748B]">
                    Required Payload Objects
                  </div>
                  <div className="font-mono text-xs text-[#CBD5E1] mt-1">
                    {reqObjects.length > 0
                      ? reqObjects.join('  ·  ')
                      : 'None (Body Pose Activities)'}
                  </div>
                </div>
              </div>

              {/* TARA Voice Assistant Guidance Card */}
              <div className="bg-[#0A0B0E] border border-[#22252E] p-5 space-y-3.5">
                <div className="flex items-center justify-between border-b border-[#22252E] pb-3">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#64748B]">
                      Web Speech Synthesis
                    </p>
                    <h2 className="font-display text-base font-medium text-white mt-0.5">
                      Voice Guidance Console
                    </h2>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setVoiceEnabled((prev) => {
                        const next = !prev;
                        if (!next) purgeSpeechBrowser();
                        return next;
                      });
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 border font-mono text-[11px] uppercase tracking-[0.08em] transition-colors cursor-pointer ${
                      voiceEnabled
                        ? 'border-[#22C55E]/50 text-[#22C55E] bg-[#22C55E]/10 hover:bg-[#22C55E]/20'
                        : 'border-[#22252E] text-[#64748B] bg-[#000000] hover:text-white'
                    }`}
                  >
                    {voiceEnabled ? (
                      <>
                        <Volume2 className="w-3.5 h-3.5" /> Voice On
                      </>
                    ) : (
                      <>
                        <VolumeX className="w-3.5 h-3.5" /> Muted
                      </>
                    )}
                  </button>
                </div>

                <div className="bg-[#000000] border border-[#22252E] px-3.5 py-2.5 text-xs text-[#CBD5E1]">
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#64748B] block mb-1">
                    Latest Spoken Prompt
                  </span>
                  &ldquo;{lastVoiceMsg}&rdquo;
                </div>

                <button
                  type="button"
                  onClick={handleTestVoice}
                  className="btn-hud-secondary w-full justify-center"
                >
                  <Volume2 className="w-3.5 h-3.5 text-[#F37321]" />
                  Test Voice Alert Audio
                </button>
              </div>
            </div>
          </div>

          {/* 4. Procedural Guidance & Mission Sequence Timeline */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left 5 cols: Active Step Instruction + Reset */}
            <div className="lg:col-span-5 bg-[#0A0B0E] border border-[#22252E] p-5 flex flex-col justify-between gap-5">
              <div>
                <div className="flex items-center justify-between border-b border-[#22252E] pb-3">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#F37321]">
                      {currentStep
                        ? `Active Target · Step ${String(currentStep.step).padStart(2, '0')} of ${String(steps.length).padStart(2, '0')}`
                        : 'Sequence Verification Complete'}
                    </p>
                    <h2 className="font-display text-lg font-medium text-white mt-0.5">
                      Procedural Guidance
                    </h2>
                  </div>
                  <span className="font-mono text-xs text-[#94A3B8] tabular-nums">
                    {sequenceProgressPct}%
                  </span>
                </div>

                {currentStep ? (
                  <div className="mt-4 space-y-3">
                    <div className="font-display text-xl font-semibold text-white">
                      {currentStep.activity}
                      {currentStep.required_object ? (
                        <span className="font-mono text-xs font-normal text-[#F37321] ml-2">
                          Req: {currentStep.required_object}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm text-[#CBD5E1] leading-relaxed">
                      {currentStep.instruction}
                    </p>
                    <div className="pt-3 border-t border-[#22252E] font-mono text-xs text-[#94A3B8]">
                      <span className="text-[#64748B] uppercase">Next Step:</span>{' '}
                      {nextStep
                        ? `Step ${String(nextStep.step).padStart(2, '0')} — ${nextStep.activity}`
                        : 'Final step in procedure'}
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 flex items-start gap-3">
                    <CheckCircle2 className="w-5 h-5 text-[#22C55E] shrink-0 mt-0.5" />
                    <div>
                      <div className="font-display text-lg font-semibold text-[#22C55E]">
                        All Experiment Steps Verified
                      </div>
                      <p className="text-xs text-[#94A3B8] mt-1">
                        Every step in {selectedGroup} has been completed in sequence. Generate an
                        audit report below or restart the procedure for another run.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleResetSequence}
                className="btn-hud-secondary w-full justify-center"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#F37321]" />
                Reset Experiment Sequence
              </button>
            </div>

            {/* Right 7 cols: Mission Timeline */}
            <div className="lg:col-span-7 bg-[#0A0B0E] border border-[#22252E] p-5">
              <div className="flex items-center justify-between border-b border-[#22252E] pb-3">
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#64748B]">
                    Verify Stage · Deterministic Sequence
                  </p>
                  <h2 className="font-display text-lg font-medium text-white mt-0.5">
                    Mission Timeline
                  </h2>
                </div>
                <span className="font-mono text-xs text-[#94A3B8] tabular-nums">
                  {completedStepsCount} / {steps.length} Verified
                </span>
              </div>

              <div className="mt-3 h-1 w-full bg-[#14161D] overflow-hidden">
                <div
                  className="h-full bg-[#F37321] transition-all duration-300"
                  style={{ width: `${sequenceProgressPct}%` }}
                />
              </div>

              <div className="mt-3 divide-y divide-[#22252E]">
                {steps.map((stepItem, idx) => {
                  const isCompleted = idx < currentIdx;
                  const isCurrent = idx === currentIdx;
                  return (
                    <div
                      key={stepItem.step}
                      className={`py-3 flex items-center justify-between gap-4 transition-colors ${
                        isCurrent ? 'bg-[#14161D]/75 -mx-5 px-5' : ''
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`font-mono text-xs tabular-nums shrink-0 ${
                            isCompleted
                              ? 'text-[#22C55E]'
                              : isCurrent
                                ? 'text-[#F37321] font-semibold'
                                : 'text-[#64748B]'
                          }`}
                        >
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <span
                          className={`text-sm truncate ${
                            isCurrent
                              ? 'text-white font-medium'
                              : isCompleted
                                ? 'text-[#CBD5E1]'
                                : 'text-[#64748B]'
                          }`}
                        >
                          {stepItem.activity}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 shrink-0 font-mono text-[11px]">
                        {stepItem.required_object && (
                          <span className="text-[#94A3B8] hidden sm:inline">
                            {stepItem.required_object}
                          </span>
                        )}
                        <span
                          className={`uppercase tracking-[0.08em] ${
                            isCompleted
                              ? 'text-[#22C55E]'
                              : isCurrent
                                ? 'text-[#F37321] font-semibold'
                                : 'text-[#64748B]'
                          }`}
                        >
                          {isCompleted ? '✓ Verified' : isCurrent ? '▶ Active' : 'Pending'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 5. System Event Log Terminal & Mission Audit Report */}
          <section className="bg-[#0A0B0E] border border-[#22252E] p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#22252E] pb-3.5">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#64748B]">
                  Telemetry Archive &amp; Compliance
                </p>
                <h2 className="font-display text-lg font-medium text-white mt-0.5">
                  Event Log Terminal &amp; Mission Audit Report
                </h2>
              </div>
              <span className="font-mono text-xs text-[#94A3B8] tabular-nums">
                {events.length} logged events
              </span>
            </div>

            {events.length > 0 ? (
              <div className="bg-[#000000] border border-[#22252E] p-4 font-mono text-xs text-[#CBD5E1] max-h-56 overflow-y-auto space-y-1.5 tabular-nums">
                {events.slice(-15).map((ev, i) => {
                  const ts = ev.timestamp ? ev.timestamp.slice(11, 19) || ev.timestamp : '00:00:00';
                  const ok = ev.status === 'COMPLETED';
                  return (
                    <div key={`${ev.timestamp}-${ev.step_id}-${i}`} className="flex flex-wrap gap-x-2">
                      <span className="text-[#64748B]">{ts}</span>
                      <span className={ok ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                        [{ev.status}]
                      </span>
                      <span className="text-white">
                        Step {ev.step_id}: {ev.detected_activity}
                      </span>
                      <span className="text-[#94A3B8]">
                        ({Math.round((ev.confidence || 0) * 100)}%)
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="bg-[#000000] border border-[#22252E] p-4 font-mono text-xs text-[#64748B]">
                Mission events are recorded automatically as experiment steps are verified or
                deviations occur.
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleGenerateReport}
                className="btn-hud-primary"
              >
                <FileText className="w-3.5 h-3.5" />
                {events.length > 0
                  ? 'Generate Mission Audit Report'
                  : 'Generate Initial Audit Report'}
              </button>

              <button
                type="button"
                onClick={() => {
                  const ts = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 15);
                  downloadBlob(
                    JSON.stringify(events, null, 2),
                    `tara_mission_log_${ts}.json`,
                    'application/json'
                  );
                }}
                className="btn-hud-secondary"
              >
                <Download className="w-3.5 h-3.5 text-[#F37321]" />
                Download Event Log (JSON)
              </button>
            </div>

            {generatedReportHtml && (
              <div className="space-y-3 pt-3 border-t border-[#22252E]">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      const ts = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 15);
                      downloadBlob(
                        generatedReportHtml,
                        `mission_audit_${ts}.html`,
                        'text/html'
                      );
                    }}
                    className="btn-hud-secondary border-[#22C55E]/50 text-[#86EFAC] hover:border-[#22C55E]"
                  >
                    <Download className="w-3.5 h-3.5 text-[#22C55E]" />
                    Download Audit Report (HTML)
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowReportPreview((p) => !p)}
                    className="btn-hud-secondary"
                  >
                    {showReportPreview ? (
                      <>
                        <ChevronUp className="w-3.5 h-3.5" /> Hide Preview
                      </>
                    ) : (
                      <>
                        <ChevronDown className="w-3.5 h-3.5" /> Preview Report
                      </>
                    )}
                  </button>
                </div>

                {showReportPreview && (
                  <iframe
                    title="TARA Mission Audit Report Preview"
                    srcDoc={generatedReportHtml}
                    className="w-full h-[520px] border border-[#22252E] bg-[#000000]"
                  />
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ==================== TAB 2: GROUP DATASET MODULE ==================== */}
      {activeTab === 'dataset' && (
        <div className="space-y-6">
          <div className="bg-[#0A0B0E] border border-[#22252E] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="font-mono text-[#94A3B8]">
              Dataset Directory:{' '}
              <code className="text-white">data/dataset/{normalizeGroupSlug(selectedGroup)}/</code>
            </div>
            <div className="font-mono text-[#F37321] uppercase tracking-[0.12em]">
              Active Group: {selectedGroup}
            </div>
          </div>

          {datasetNotice && (
            <div className="bg-[#F37321]/10 border border-[#F37321]/40 px-4 py-3 font-mono text-xs text-[#FDBA74]">
              {datasetNotice}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left 5 cols: Manual Sample Collector + Reset Storage */}
            <div className="lg:col-span-5 bg-[#0A0B0E] border border-[#22252E] p-5 space-y-5">
              <div className="border-b border-[#22252E] pb-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#64748B]">
                  Training Sample Capture
                </p>
                <h2 className="font-display text-lg font-medium text-white mt-0.5">
                  Manual Sample Collector
                </h2>
              </div>

              <div>
                <label
                  htmlFor="dataset_label_select"
                  className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[#94A3B8] mb-1.5"
                >
                  Target Activity Label
                </label>
                <select
                  id="dataset_label_select"
                  value={selectedCaptureLabel}
                  onChange={(e) => setSelectedCaptureLabel(e.target.value)}
                  className="w-full bg-[#000000] border border-[#22252E] px-3 py-2.5 text-xs font-mono text-white outline-none focus:border-[#F37321]"
                >
                  {uniqueGroupLabels.map((lbl) => (
                    <option key={lbl} value={lbl}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={() => void handleCaptureManualSample()}
                className="btn-hud-primary w-full justify-center"
              >
                <Camera className="w-3.5 h-3.5" />
                Capture Sample + Metadata
              </button>

              <div className="pt-4 border-t border-[#22252E] space-y-2.5">
                <h3 className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#EF4444]">
                  Reset Dataset Storage
                </h3>
                <p className="text-xs text-[#94A3B8]">
                  Remove all collected frame samples across dataset directories and reset counts to
                  zero.
                </p>
                <button
                  type="button"
                  onClick={() => void handleClearDataset()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 border border-[#EF4444]/50 bg-[#EF4444]/10 text-[#FCA5A5] hover:bg-[#EF4444]/20 font-mono text-xs uppercase tracking-[0.08em] transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear All Samples
                </button>
              </div>
            </div>

            {/* Right 7 cols: Live Dataset Statistics Table */}
            <div className="lg:col-span-7 bg-[#0A0B0E] border border-[#22252E] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#22252E] pb-3">
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#64748B]">
                    Sample Inventory
                  </p>
                  <h2 className="font-display text-lg font-medium text-white mt-0.5">
                    Dataset Statistics — {selectedGroup}
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void fetchDatasetStats(selectedGroup)}
                    className="btn-hud-secondary py-1.5 px-3 text-[11px]"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Refresh
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const slug = normalizeGroupSlug(selectedGroup);
                      downloadBlob(
                        JSON.stringify(
                          {
                            activity_group: selectedGroup,
                            folder: `data/dataset/${slug}`,
                            stats: datasetStats,
                          },
                          null,
                          2
                        ),
                        `dataset_${slug}.json`,
                        'application/json'
                      );
                    }}
                    className="btn-hud-secondary py-1.5 px-3 text-[11px]"
                  >
                    <Download className="w-3.5 h-3.5 text-[#F37321]" />
                    Export JSON
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto border border-[#22252E] bg-[#000000]">
                <table className="w-full text-xs text-left font-mono tabular-nums">
                  <thead className="bg-[#0A0B0E] text-[#64748B] uppercase text-[10px] tracking-[0.14em]">
                    <tr>
                      <th className="px-4 py-3 border-b border-[#22252E]">Activity Label</th>
                      <th className="px-4 py-3 border-b border-[#22252E] text-right">
                        Saved Samples
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#22252E]">
                    {uniqueGroupLabels.map((lbl) => (
                      <tr key={lbl} className="hover:bg-[#12141A]/60 transition-colors">
                        <td className="px-4 py-2.5 text-[#E2E8F0]">{lbl}</td>
                        <td className="px-4 py-2.5 text-right font-semibold text-[#F37321]">
                          {datasetStats[lbl] ?? 0}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 3: SYSTEM TELEMETRY & CONTROLS ==================== */}
      {activeTab === 'system' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Local Video Recording Control */}
            <div className="bg-[#0A0B0E] border border-[#22252E] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#22252E] pb-3">
                <div className="flex items-center gap-2.5">
                  <Video className="w-4 h-4 text-[#F37321]" />
                  <h2 className="font-display text-base font-medium text-white">
                    Local Video Recording
                  </h2>
                </div>
                <span
                  className={`font-mono text-[11px] uppercase ${
                    isRecording ? 'text-[#EF4444]' : 'text-[#64748B]'
                  }`}
                >
                  {isRecording ? '● Recording' : 'Standby'}
                </span>
              </div>

              {isRecording ? (
                <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 px-3.5 py-2.5 font-mono text-xs text-[#FCA5A5] tabular-nums">
                  Recording: <code>{recordingFilename}</code> · {recordingFrames} frames ·{' '}
                  {recordingDurationSec}s
                </div>
              ) : (
                <p className="font-mono text-xs text-[#94A3B8]">
                  Recording is currently inactive. Start the live feed to capture annotated WebM
                  footage.
                </p>
              )}

              {recordingNotice && (
                <div className="bg-[#22C55E]/10 border border-[#22C55E]/40 px-3.5 py-2.5 font-mono text-xs text-[#86EFAC]">
                  {recordingNotice}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={handleStartVideoRecording}
                  className="btn-hud-primary justify-center"
                >
                  Start Recording
                </button>
                <button
                  type="button"
                  onClick={handleStopVideoRecording}
                  className="btn-hud-secondary justify-center"
                >
                  Stop Recording
                </button>
              </div>

              {lastRecordingUrl && (
                <a
                  href={lastRecordingUrl}
                  download={recordingFilename.split('/').pop() || 'tara_mission_recording.webm'}
                  className="btn-hud-secondary w-full justify-center border-[#22C55E]/50 text-[#86EFAC]"
                >
                  <Download className="w-3.5 h-3.5 text-[#22C55E]" />
                  Download Last Recording (.webm)
                </a>
              )}
            </div>

            {/* Optional IP Video Streaming */}
            <div className="bg-[#0A0B0E] border border-[#22252E] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#22252E] pb-3">
                <div className="flex items-center gap-2.5">
                  <Radio className="w-4 h-4 text-[#F37321]" />
                  <h2 className="font-display text-base font-medium text-white">
                    Optional IP Video Streaming
                  </h2>
                </div>
                <span
                  className={`font-mono text-[11px] uppercase ${
                    isIpStreaming ? 'text-[#22C55E]' : 'text-[#64748B]'
                  }`}
                >
                  {isIpStreaming ? '● Streaming' : 'Disconnected'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="stream_ip_input"
                    className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[#94A3B8] mb-1.5"
                  >
                    Target Stream IP
                  </label>
                  <input
                    id="stream_ip_input"
                    type="text"
                    value={streamIp}
                    onChange={(e) => setStreamIp(e.target.value)}
                    className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white outline-none focus:border-[#F37321]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="stream_port_input"
                    className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[#94A3B8] mb-1.5"
                  >
                    Target Port
                  </label>
                  <input
                    id="stream_port_input"
                    type="number"
                    value={streamPort}
                    onChange={(e) => setStreamPort(Number(e.target.value) || 5000)}
                    className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white outline-none focus:border-[#F37321]"
                  />
                </div>
              </div>

              {isIpStreaming ? (
                <div className="bg-[#22C55E]/10 border border-[#22C55E]/40 px-3.5 py-2 font-mono text-xs text-[#86EFAC] tabular-nums">
                  ● Connected &amp; Streaming to {streamIp}:{streamPort}
                </div>
              ) : (
                <p className="font-mono text-xs text-[#94A3B8]">
                  Status: Stream relay disconnected.
                </p>
              )}

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setIsIpStreaming(true)}
                  className="btn-hud-primary justify-center"
                >
                  Start IP Stream
                </button>
                <button
                  type="button"
                  onClick={() => setIsIpStreaming(false)}
                  className="btn-hud-secondary justify-center"
                >
                  Stop IP Stream
                </button>
              </div>
            </div>
          </div>

          {/* AI Model Architecture Status & 3D HMR Interface JSON */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-[#0A0B0E] border border-[#22252E] p-5 space-y-3">
              <div className="border-b border-[#22252E] pb-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#64748B]">
                  Inference Stack Diagnostics
                </p>
                <h2 className="font-display text-base font-medium text-white mt-0.5">
                  AI Model Architecture Status
                </h2>
              </div>
              <pre className="bg-[#000000] border border-[#22252E] p-4 font-mono text-xs text-[#CBD5E1] whitespace-pre-wrap break-words">
                {JSON.stringify(modelArchitectureJson, null, 2)}
              </pre>
            </div>

            <div className="bg-[#0A0B0E] border border-[#22252E] p-5 space-y-3">
              <div className="border-b border-[#22252E] pb-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#64748B]">
                  Microgravity Pose Extension
                </p>
                <h2 className="font-display text-base font-medium text-white mt-0.5">
                  Orientation-Agnostic 3D HMR Interface
                </h2>
              </div>
              <pre className="bg-[#000000] border border-[#22252E] p-4 font-mono text-xs text-[#CBD5E1] whitespace-pre-wrap break-words">
                {JSON.stringify(pose3dStubJson, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
