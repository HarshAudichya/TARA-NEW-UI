import fs from 'fs';
import path from 'path';
import type { Server as SocketIOServer } from 'socket.io';
import {
  DEFAULT_CONFIDENCE_THRESHOLDS,
  type ActivityCategory,
  type ActivityEventRecord,
  type ActivityEvidence,
  type ActivityTransitionRecord,
  type AlertCategory,
  type AlertRecord,
  type AlertSeverity,
  type ExperimentRecord,
  type InferenceSource,
  type InteractionObservation,
  type LegacyActivityCategory,
  type ModelDescriptorInfo,
  type SystemHealthStatus,
  type VerificationDecision,
  type VerificationEvidenceItem,
  type VerificationRunState,
} from '../../../shared/types';
import {
  LEGACY_ACTIVITIES_CONFIG,
  LegacyPipelineSession,
  LegacySequenceValidator,
  type LegacyDetection,
  type LegacyEvaluateResult,
  type LegacyLandmark,
  type LegacyLogEntry,
} from '../../../shared/legacyTaraEngine';
import {
  AlertDeduplicator,
  TemporalActivityWindow,
  createVerificationRun,
  evaluateVerificationStep,
} from '../../../shared/verificationEngine';
import { taraStore } from '../config/store';

const LEGACY_DATA_ROOT = process.env.VERCEL
  ? path.join('/tmp', 'tara-data')
  : path.resolve(process.cwd(), 'data');
const LEGACY_LOGS_DIR = path.join(LEGACY_DATA_ROOT, 'logs');
const LEGACY_DATASET_DIR = path.join(LEGACY_DATA_ROOT, 'dataset');

function normalizeLegacySlug(name: string): string {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'default';
}

/**
 * Bridge between Node.js backend, Python FastAPI AI microservice,
 * and Socket.IO real-time operational broadcast layer.
 * Never transmits raw video frames over Socket.IO.
 */
class AiBridgeService {
  private io: SocketIOServer | null = null;
  private readonly startTimeMs = Date.now();
  private readonly temporalWindows = new Map<string, TemporalActivityWindow>();
  private readonly legacySessions = new Map<string, LegacyPipelineSession>();
  private readonly alertDeduplicator = new AlertDeduplicator();
  private aiServiceOnline = false;
  private aiServiceActiveModel = 'tara-skeleton-tcn-v2-baseline (Untrained Baseline — Kinematic+HOI Fallback)';
  private aiServiceModelTrained = false;
  private lastAiCheckAt = new Date().toISOString();
  private lastFps = 0;
  private lastLatencyMs = 0;
  private lastLoggedActivityByCamera = new Map<string, { activity: ActivityCategory; atMs: number }>();

  private getOrCreateLegacySession(key: string, groupName: string): LegacyPipelineSession {
    let session = this.legacySessions.get(key);
    if (!session) {
      session = new LegacyPipelineSession(groupName);
      this.legacySessions.set(key, session);
    } else if (session.experimentManager.activityManager.getCurrentGroup() !== groupName) {
      session.setGroup(groupName);
    }
    return session;
  }

  resetLegacySession(experimentIdOrKey: string): void {
    const existing = this.legacySessions.get(experimentIdOrKey);
    if (existing) {
      existing.reset();
    }
  }

  private getLegacyLogFilePath(dateStr?: string): string {
    const cleanDate =
      dateStr && /^\d{8}$/.test(dateStr)
        ? dateStr
        : new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return path.join(LEGACY_LOGS_DIR, `experiment_log_${cleanDate}.json`);
  }

  private appendLegacyLogToDisk(entry: LegacyLogEntry): void {
    try {
      fs.mkdirSync(LEGACY_LOGS_DIR, { recursive: true });
      const filePath = this.getLegacyLogFilePath();
      let events: LegacyLogEntry[] = [];
      if (fs.existsSync(filePath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
          if (Array.isArray(parsed)) events = parsed;
        } catch {
          events = [];
        }
      }
      events.push(entry);
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(events, null, 4), 'utf-8');
      fs.renameSync(tmp, filePath);
    } catch (err) {
      console.warn('[TARA Legacy Log] Failed persisting log entry:', err);
    }
  }

  getLegacyLogs(dateStr?: string): LegacyLogEntry[] {
    try {
      const filePath = this.getLegacyLogFilePath(dateStr);
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        if (Array.isArray(parsed)) return parsed as LegacyLogEntry[];
      }
    } catch {
      // fall through
    }
    return [];
  }

  appendLegacyLog(entry: LegacyLogEntry): LegacyLogEntry {
    this.appendLegacyLogToDisk(entry);
    return entry;
  }

  saveLegacyDatasetSample(params: {
    groupName: string;
    label: string;
    imageBase64?: string;
    metadata?: Record<string, unknown>;
  }): { saved: boolean; folder: string; imageFile: string; stats: Record<string, number> } {
    const groupSlug = normalizeLegacySlug(params.groupName);
    const labelSlug = normalizeLegacySlug(params.label);
    const targetDir = path.join(LEGACY_DATASET_DIR, groupSlug, labelSlug);
    fs.mkdirSync(targetDir, { recursive: true });

    const ts = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 17);
    const imgFilename = `${labelSlug}_${ts}.jpg`;
    const jsonFilename = `${labelSlug}_${ts}.json`;
    const imgPath = path.join(targetDir, imgFilename);
    const jsonPath = path.join(targetDir, jsonFilename);

    if (params.imageBase64) {
      const cleaned = params.imageBase64.replace(/^data:image\/\w+;base64,/, '');
      fs.writeFileSync(imgPath, Buffer.from(cleaned, 'base64'));
    } else {
      fs.writeFileSync(imgPath, Buffer.alloc(0));
    }

    const metaContent = {
      timestamp: new Date().toISOString(),
      activity_group: params.groupName,
      activity_label: params.label,
      normalized_label: labelSlug,
      image_file: imgFilename,
      metadata: params.metadata || {},
    };
    fs.writeFileSync(jsonPath, JSON.stringify(metaContent, null, 2), 'utf-8');

    return {
      saved: true,
      folder: `data/dataset/${groupSlug}/`,
      imageFile: imgFilename,
      stats: this.getLegacyDatasetStats(params.groupName),
    };
  }

  getLegacyDatasetStats(groupName: string): Record<string, number> {
    const groupCfg = LEGACY_ACTIVITIES_CONFIG[groupName];
    const labels = groupCfg
      ? Array.from(new Set(groupCfg.sequence.map((s) => s.activity)))
      : ['Stand', 'Sit', 'Raise Both Hands', 'Raise Right Hand', 'Raise Left Hand', 'Hands Together'];
    const groupSlug = normalizeLegacySlug(groupName);
    const groupDir = path.join(LEGACY_DATASET_DIR, groupSlug);

    const stats: Record<string, number> = {};
    for (const lbl of labels) {
      const lblSlug = normalizeLegacySlug(lbl);
      const lblDir = path.join(groupDir, lblSlug);
      let cnt = 0;
      if (fs.existsSync(lblDir)) {
        try {
          cnt = fs.readdirSync(lblDir).filter((f) => f.endsWith('.jpg')).length;
        } catch {
          cnt = 0;
        }
      }
      stats[lbl] = cnt;
    }
    return stats;
  }

  clearLegacyDataset(groupName?: string, groupOnly = false): { cleared: boolean; stats: Record<string, number> } {
    try {
      const targetPath =
        groupOnly && groupName
          ? path.join(LEGACY_DATASET_DIR, normalizeLegacySlug(groupName))
          : LEGACY_DATASET_DIR;
      if (fs.existsSync(targetPath)) {
        fs.rmSync(targetPath, { recursive: true, force: true });
      }
      fs.mkdirSync(LEGACY_DATASET_DIR, { recursive: true });
      if (groupName) {
        fs.mkdirSync(path.join(LEGACY_DATASET_DIR, normalizeLegacySlug(groupName)), { recursive: true });
      }
      return {
        cleared: true,
        stats: groupName ? this.getLegacyDatasetStats(groupName) : {},
      };
    } catch {
      return {
        cleared: false,
        stats: groupName ? this.getLegacyDatasetStats(groupName) : {},
      };
    }
  }

  async proxyLegacyFrameToPython(params: {
    imageBase64: string;
    groupName: string;
  }): Promise<{ online: boolean; data?: unknown }> {
    if (!this.aiServiceOnline) {
      return { online: false };
    }
    try {
      const state = taraStore.getState();
      const baseUrl = state.config.aiServiceUrl.replace(/\/$/, '');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1800);
      const res = await fetch(`${baseUrl}/api/v1/legacy/process-frame`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          image_base64: params.imageBase64,
          group_name: params.groupName,
          return_annotated: false,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        return { online: true, data };
      }
    } catch {
      // Python service unavailable
    }
    return { online: false };
  }

  getLegacyGroups(): Record<string, (typeof LEGACY_ACTIVITIES_CONFIG)[string]> {
    return LEGACY_ACTIVITIES_CONFIG;
  }

  getLegacyStatus(experimentId?: string): {
    experimentId: string;
    group: string;
    progress: ReturnType<LegacyPipelineSession['experimentManager']['getProgressInfo']>;
    activity: string;
    confidence: number;
    interactionEvent: string;
    interactionState: string;
    alertMessage: string;
    telemetry: ReturnType<LegacyPipelineSession['telemetryTracker']['computeTelemetry']>;
    pythonServiceOnline: boolean;
  } {
    const state = taraStore.getState();
    const exp =
      (experimentId ? state.experiments.find((e) => e.id === experimentId) : null) ||
      state.experiments.find((e) => e.legacyGroupName === 'ISRO Red & Yellow Box BAS Experiment') ||
      state.experiments.find((e) => Boolean(e.legacyGroupName));
    const key = exp?.id || 'default-legacy';
    const groupName = exp?.legacyGroupName || 'ISRO Red & Yellow Box BAS Experiment';
    const session = this.getOrCreateLegacySession(key, groupName);
    return {
      experimentId: key,
      group: groupName,
      progress: session.experimentManager.getProgressInfo(),
      activity: session.activity,
      confidence: session.confidence,
      interactionEvent: session.interactionEvent,
      interactionState: session.interactionState,
      alertMessage: session.alertMsg,
      telemetry: session.telemetryTracker.computeTelemetry(640, 480, this.lastFps || 30),
      pythonServiceOnline: this.aiServiceOnline,
    };
  }

  async evaluateLegacyPayload(params: {
    experimentId?: string;
    groupName?: string;
    landmarks?: LegacyLandmark[];
    detections: LegacyDetection[];
    overrideActivity?: LegacyActivityCategory;
    overrideConfidence?: number;
    width?: number;
    height?: number;
    fps?: number;
  }): Promise<LegacyEvaluateResult & { engine: 'python-fastapi' | 'ts-parity' }> {
    const state = taraStore.getState();
    const exp = params.experimentId
      ? state.experiments.find((e) => e.id === params.experimentId)
      : state.experiments.find((e) => e.legacyGroupName === params.groupName);
    const groupName =
      params.groupName || exp?.legacyGroupName || 'ISRO Red & Yellow Box BAS Experiment';
    const key = exp?.id || groupName;

    // Prefer Python FastAPI legacy endpoint when online and landmarks are supplied
    if (this.aiServiceOnline && params.landmarks && params.landmarks.length >= 17) {
      try {
        const baseUrl = state.config.aiServiceUrl.replace(/\/$/, '');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1500);
        const res = await fetch(`${baseUrl}/api/v1/legacy/evaluate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            group_name: groupName,
            landmarks: params.landmarks,
            detections: params.detections,
            width: params.width ?? 640,
            height: params.height ?? 480,
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (res.ok) {
          const pyOut = (await res.json()) as LegacyEvaluateResult;
          if (pyOut.log_entry) this.appendLegacyLogToDisk(pyOut.log_entry);
          if (pyOut.voice_event) {
            this.emitEvent('legacy:voice_alert', {
              experimentId: key,
              group: groupName,
              ...pyOut.voice_event,
            });
          }
          return { ...pyOut, engine: 'python-fastapi' };
        }
      } catch {
        // Fallback seamlessly to exact TS parity session below
      }
    }

    const session = this.getOrCreateLegacySession(key, groupName);
    const result = session.evaluate({
      landmarks: params.landmarks,
      detections: params.detections,
      overrideActivity: params.overrideActivity,
      overrideConfidence: params.overrideConfidence,
      width: params.width,
      height: params.height,
      fps: params.fps,
    });
    if (result.log_entry) {
      this.appendLegacyLogToDisk(result.log_entry);
    }
    if (result.voice_event) {
      this.emitEvent('legacy:voice_alert', {
        experimentId: key,
        group: groupName,
        ...result.voice_event,
      });
    }
    return { ...result, engine: 'ts-parity' };
  }

  generateLegacyHtmlReport(experimentId: string, operatorName?: string): string {
    const state = taraStore.getState();
    const exp =
      state.experiments.find((e) => e.id === experimentId) ||
      state.experiments.find((e) => e.legacyGroupName === experimentId);
    const groupName = exp?.legacyGroupName || 'ISRO Red & Yellow Box BAS Experiment';
    const key = exp?.id || groupName;
    const session = this.getOrCreateLegacySession(key, groupName);
    return session.generateHtmlReport(operatorName, exp?.code);
  }

  attachSocketServer(io: SocketIOServer): void {
    this.io = io;
  }

  emitEvent(eventName: string, payload: unknown): void {
    if (this.io) {
      this.io.emit(eventName, payload);
    }
  }

  getModelCatalog(): ModelDescriptorInfo[] {
    const state = taraStore.getState();
    return [
      {
        modelId: 'tara-skeleton-tcn-v2-baseline',
        name: 'TARA Skeleton TCN v2 (Dilated Residual TCN)',
        architecture: 'tcn',
        version: this.aiServiceModelTrained ? '2.0.0-trained' : '2.0.0-untrained-baseline',
        trained: this.aiServiceModelTrained,
        loaded: true,
        windowFrames: state.config.temporalWindowFrames || 30,
        notes: this.aiServiceModelTrained
          ? 'Trained PyTorch TCN weights loaded in FastAPI service.'
          : 'Untrained baseline architecture slot: running deterministic pose-kinematic + HOI fusion until custom BAS weights are trained.',
      },
      {
        modelId: 'tara-stgcn-custom-slot',
        name: 'TARA ST-GCN Spatio-Temporal Graph Network',
        architecture: 'stgcn',
        version: '2.0.0-untrained-slot',
        trained: false,
        loaded: false,
        windowFrames: state.config.temporalWindowFrames || 30,
        notes: 'Drop-in PyTorch ST-GCN architecture slot for custom station-trained weights via ai-service/app/training/train_tcn.py --arch stgcn.',
      },
      {
        modelId: 'fastapi-yolov8-mediapipe',
        name: 'FastAPI YOLOv8n + MediaPipe Pose & Hands',
        architecture: 'detector',
        version: '8.3.49 / 0.10.18',
        trained: true,
        loaded: this.aiServiceOnline,
        windowFrames: 1,
        notes: this.aiServiceOnline
          ? 'External Python FastAPI microservice online for YOLOv8 detection and MediaPipe landmark extraction.'
          : 'External Python FastAPI microservice offline — browser CV & explicitly labelled Demo Mode available.',
      },
    ];
  }

  async checkFastApiHealth(): Promise<SystemHealthStatus['aiService']> {
    const url = taraStore.getState().config.aiServiceUrl;
    this.lastAiCheckAt = new Date().toISOString();

    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Invalid AI service URL protocol');
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1200);
      const res = await fetch(`${url.replace(/\/$/, '')}/api/v1/health`, {
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.ok) {
        const data = (await res.json()) as { active_model?: string; model_trained?: boolean };
        this.aiServiceOnline = true;
        this.aiServiceModelTrained = Boolean(data.model_trained);
        this.aiServiceActiveModel =
          data.active_model || 'tara-skeleton-tcn-v2-baseline';
      } else {
        this.aiServiceOnline = false;
        this.aiServiceModelTrained = false;
        this.aiServiceActiveModel = 'Offline (HTTP error)';
      }
    } catch {
      this.aiServiceOnline = false;
      this.aiServiceModelTrained = false;
      this.aiServiceActiveModel = 'Offline — Local CV / Demo Baseline Active';
    }

    const aiStatus: SystemHealthStatus['aiService'] = {
      url,
      status: this.aiServiceOnline ? 'Online' : 'Offline (Fallback/Demo Available)',
      activeModel: this.aiServiceActiveModel,
      modelTrained: this.aiServiceModelTrained,
      lastCheckedAt: this.lastAiCheckAt,
    };
    this.emitEvent('system.health.updated', this.getSystemHealth());
    return aiStatus;
  }

  getSystemHealth(): SystemHealthStatus {
    const state = taraStore.getState();
    const activeCameras = state.cameras.filter(
      (c) => c.status === 'Online' || c.status === 'Demo'
    ).length;

    return {
      backend: 'Operational',
      database: {
        mode: taraStore.dbMode,
        status: taraStore.dbConnected ? 'Connected' : 'Disconnected',
      },
      aiService: {
        url: state.config.aiServiceUrl,
        status: this.aiServiceOnline ? 'Online' : 'Offline (Fallback/Demo Available)',
        activeModel: this.aiServiceActiveModel,
        modelTrained: this.aiServiceModelTrained,
        lastCheckedAt: this.lastAiCheckAt,
      },
      activeCameras,
      activeStreams: activeCameras,
      processingFps:
        this.lastFps || state.metrics.fpsHistory[state.metrics.fpsHistory.length - 1]?.fps || 0,
      inferenceLatencyMs:
        this.lastLatencyMs ||
        state.metrics.fpsHistory[state.metrics.fpsHistory.length - 1]?.latencyMs ||
        0,
      uptimeSec: Math.floor((Date.now() - this.startTimeMs) / 1000),
    };
  }

  /**
   * Processes incoming inference metadata (from FastAPI, real client CV frame analyzer,
   * or explicitly labelled Demo Mode), runs server-authoritative temporal smoothing,
   * deterministic experiment sequence validation, and cooldown-gated alerts.
   */
  ingestFrameObservation(input: {
    cameraId: string;
    experimentId?: string;
    source: InferenceSource;
    fps: number;
    latencyMs: number;
    rawActivity: ActivityCategory;
    rawConfidence: number;
    astronautTrackId: string;
    personsCount: number;
    objectsDetected: string[];
    interactions: InteractionObservation[];
    deltaSec: number;
    videoTimestampSec?: number;
    evidence?: ActivityEvidence;
    modelVersion?: string;
    legacyLandmarks?: LegacyLandmark[];
    legacyDetections?: LegacyDetection[];
  }): {
    temporalActivity: ActivityCategory;
    temporalConfidence: number;
    temporalStability: number;
    durationSec: number;
    isUncertain: boolean;
    uncertaintyReason?: string;
    transition?: ActivityTransitionRecord;
    decision?: VerificationDecision;
    verificationRun?: VerificationRunState;
    generatedAlerts: AlertRecord[];
    legacyEvaluation?: LegacyEvaluateResult;
  } {
    const state = taraStore.getState();
    const thresholds = state.config.thresholds || DEFAULT_CONFIDENCE_THRESHOLDS;
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const modelVersion =
      input.modelVersion ||
      `${state.config.activeModelId}@${this.aiServiceModelTrained ? 'trained' : 'untrained-baseline'}`;

    this.lastFps = Number(input.fps.toFixed(1));
    this.lastLatencyMs = Math.round(input.latencyMs);

    const lastHist = state.metrics.fpsHistory[state.metrics.fpsHistory.length - 1];
    if (!lastHist || nowMs - new Date(lastHist.timestamp).getTime() > 4000) {
      state.metrics.fpsHistory.push({
        timestamp: nowIso,
        fps: this.lastFps,
        latencyMs: this.lastLatencyMs,
      });
      if (state.metrics.fpsHistory.length > 60) {
        state.metrics.fpsHistory.shift();
      }
    }

    const cam = state.cameras.find((c) => c.id === input.cameraId);
    if (cam) {
      cam.lastHeartbeatAt = nowIso;
      cam.status = input.source === 'demo' ? 'Demo' : 'Online';
    }

    // Multi-frame temporal smoothing with hysteresis & uncertainty gating
    let win = this.temporalWindows.get(input.cameraId);
    if (!win) {
      win = new TemporalActivityWindow(state.config.temporalWindowFrames || 30, {
        minDurationSec: 0.6,
        uncertaintyThreshold: Math.max(0.35, thresholds.activity - 0.22),
      });
      this.temporalWindows.set(input.cameraId, win);
    }

    const topHoi = input.interactions[0];
    const resolvedEvidence: ActivityEvidence = input.evidence ?? {
      poseConfidence: input.personsCount > 0 ? 0.86 : 0.0,
      objectConfidence: topHoi ? topHoi.confidence : input.objectsDetected.length > 0 ? 0.82 : 0.0,
      interactionConfidence: topHoi ? topHoi.confidence : 0.0,
      keypointVisibilityRatio: input.personsCount > 0 ? 0.92 : 0.0,
    };

    const smoothed = win.push({
      activity: input.rawActivity,
      confidence: input.rawConfidence,
      timestampMs: nowMs,
      videoTimestampSec: input.videoTimestampSec,
      poseConfidence: resolvedEvidence.poseConfidence,
      objectConfidence: resolvedEvidence.objectConfidence,
      interactionConfidence: resolvedEvidence.interactionConfidence,
    });
    resolvedEvidence.temporalStability = smoothed.stability;

    // Persist interaction observations (keep latest 120) & emit both legacy + colon events
    if (input.interactions.length > 0) {
      for (const hoi of input.interactions) {
        state.interactionEvents.unshift(hoi);
        this.emitEvent('interaction.detected', hoi);
        this.emitEvent('interaction:detected', hoi);
      }
      if (state.interactionEvents.length > 120) {
        state.interactionEvents.length = 120;
      }
    }

    const activeMission = state.missions.find((m) => m.status === 'Active') || state.missions[0];
    const experiment =
      state.experiments.find((e) => e.id === input.experimentId) ||
      state.experiments.find((e) => e.id === activeMission?.activeExperimentId) ||
      state.experiments[0];

    const prevLogged = this.lastLoggedActivityByCamera.get(input.cameraId);
    const shouldPersistActivity =
      !prevLogged ||
      smoothed.changed ||
      prevLogged.activity !== smoothed.activity ||
      nowMs - prevLogged.atMs >= 5000;

    if (shouldPersistActivity) {
      this.lastLoggedActivityByCamera.set(input.cameraId, {
        activity: smoothed.activity,
        atMs: nowMs,
      });
      const prefix = input.source === 'demo' ? '[DEMO] ' : input.source === 'client-cv' ? '[CV] ' : '';
      const actRecord: ActivityEventRecord = {
        id: `act-${nowMs}-${Math.floor(Math.random() * 999)}`,
        timestamp: nowIso,
        startTimestamp: new Date(smoothed.startTimestampMs || nowMs).toISOString(),
        endTimestamp: nowIso,
        videoTimestampSec: input.videoTimestampSec,
        missionId: activeMission?.id || 'mis-bas-01',
        experimentId: experiment?.id,
        cameraId: input.cameraId,
        astronautTrackId: input.astronautTrackId,
        activity: smoothed.activity,
        confidence: smoothed.confidence,
        durationSec: Number(Math.max(0.5, smoothed.durationSec || input.deltaSec).toFixed(1)),
        interactionSummary: topHoi
          ? `${topHoi.interactionType} ${topHoi.objectLabel} (${topHoi.status})`
          : undefined,
        evidence: resolvedEvidence,
        modelVersion,
        isUncertain: smoothed.isUncertain,
        uncertaintyReason: smoothed.uncertaintyReason,
        source: input.source,
        summary: `${prefix}${smoothed.activity} (${Math.round(smoothed.confidence * 100)}% conf)${topHoi ? ` — ${topHoi.interactionType} ${topHoi.objectLabel}` : ''}`,
      };
      state.activityEvents.unshift(actRecord);
      if (state.activityEvents.length > 250) {
        state.activityEvents.length = 250;
      }
      this.emitEvent('activity.recognized', actRecord);
      this.emitEvent('activity:recognized', actRecord);

      if (smoothed.changed && smoothed.transition) {
        this.emitEvent('activity:changed', {
          cameraId: input.cameraId,
          astronautTrackId: input.astronautTrackId,
          transition: smoothed.transition,
          event: actRecord,
        });
      }
      if (smoothed.isUncertain) {
        this.emitEvent('activity:uncertain', {
          cameraId: input.cameraId,
          astronautTrackId: input.astronautTrackId,
          activity: smoothed.activity,
          confidence: smoothed.confidence,
          reason: smoothed.uncertaintyReason,
          timestamp: nowIso,
        });
      }
    }

    // Run deterministic Experiment Sequence Validation Engine
    const generatedAlerts: AlertRecord[] = [];
    let activeRun: VerificationRunState | undefined;
    let latestDecision: VerificationDecision | undefined;
    let legacyEvaluation: LegacyEvaluateResult | undefined;

    if (experiment) {
      let runIdx = state.verificationRuns.findIndex((r) => r.experimentId === experiment.id);
      if (runIdx === -1) {
        const created = createVerificationRun(experiment, input.source, undefined, modelVersion);
        state.verificationRuns.unshift(created);
        runIdx = 0;
      }

      const currentRun = state.verificationRuns[runIdx];
      currentRun.source = input.source;

      if (experiment.legacyGroupName) {
        // Authoritative legacy TARA SequenceValidator + DirectCameraPipeline execution
        const session = this.getOrCreateLegacySession(experiment.id, experiment.legacyGroupName);

        // Keep session index synced if operator manually confirmed/overrode/reset steps
        const firstIncompleteIdx = currentRun.steps.findIndex(
          (s) => s.status !== 'Completed' && s.status !== 'Skipped'
        );
        const syncedIdx = firstIncompleteIdx === -1 ? currentRun.steps.length : firstIncompleteIdx;
        if (syncedIdx !== session.experimentManager.currentIdx && currentRun.status !== 'Paused') {
          session.experimentManager.currentIdx = syncedIdx;
        }

        if (currentRun.status !== 'Paused') {
          const detections: LegacyDetection[] =
            input.legacyDetections && input.legacyDetections.length > 0
              ? input.legacyDetections
              : input.objectsDetected.map((cls) => ({
                  class: cls,
                  confidence: 0.9,
                  bbox: [240, 180, 160, 140] as [number, number, number, number],
                  engine: 'ObservationPayload',
                }));

          const evalRes = session.evaluate({
            landmarks: input.legacyLandmarks,
            detections,
            overrideActivity:
              !input.legacyLandmarks || input.legacyLandmarks.length < 17
                ? (input.rawActivity as LegacyActivityCategory)
                : undefined,
            overrideConfidence:
              !input.legacyLandmarks || input.legacyLandmarks.length < 17
                ? input.rawConfidence
                : undefined,
            fps: input.fps,
          });
          legacyEvaluation = evalRes;

          if (evalRes.log_entry) {
            this.appendLegacyLogToDisk(evalRes.log_entry);
          }
          if (evalRes.voice_event) {
            this.emitEvent('legacy:voice_alert', {
              experimentId: experiment.id,
              group: experiment.legacyGroupName,
              ...evalRes.voice_event,
            });
          }

          const synced = this.syncLegacyEvaluationToRun({
            experiment,
            run: currentRun,
            evalRes,
            nowIso,
            videoTimestampSec: input.videoTimestampSec,
            deltaSec: input.deltaSec,
            modelVersion: 'tara-legacy-multimodal-v1',
          });
          state.verificationRuns[runIdx] = synced.run;
          activeRun = synced.run;
          latestDecision = synced.decision;

          const payload = {
            experimentId: experiment.id,
            run: activeRun,
            decision: latestDecision,
            legacyEvaluation: evalRes,
          };

          if (evalRes.step_advanced) {
            session.activityRecognizer.reset();
            this.emitEvent('experiment.step.completed', payload);
            this.emitEvent('experiment:step_completed', payload);
            if (evalRes.progress.completed) {
              this.emitEvent('experiment:completed', payload);
            }
          } else if (evalRes.validation.status === LegacySequenceValidator.COMPLETED) {
            this.emitEvent('experiment:completed', payload);
          } else if (
            Boolean(evalRes.alert_message) &&
            (evalRes.validation.status === LegacySequenceValidator.OBJECT_MISSING ||
              evalRes.validation.status === LegacySequenceValidator.WRONG_ACTIVITY)
          ) {
            this.emitEvent('experiment.deviation.detected', payload);
            this.emitEvent('experiment:step_deviated', payload);
            const alert = this.createAlertWithCooldown({
              missionId: experiment.missionId,
              experimentId: experiment.id,
              astronautTrackId: input.astronautTrackId,
              category:
                evalRes.validation.status === LegacySequenceValidator.OBJECT_MISSING
                  ? 'Equipment interaction mismatch'
                  : 'Incorrect sequence',
              severity: 'High',
              title:
                evalRes.validation.status === LegacySequenceValidator.OBJECT_MISSING
                  ? `Required Object Missing: ${evalRes.progress.expected_object || 'Payload'}`
                  : `Sequence Deviation: ${evalRes.progress.expected_activity}`,
              description: evalRes.alert_message || evalRes.validation.message,
              evidence: `Legacy TARA Validator [${evalRes.validation.status}] — Activity "${evalRes.activity}" (${Math.round(evalRes.confidence * 100)}%), Objects: [${detections.map((d) => d.class).join(', ') || 'None'}].`,
              source: input.source,
              videoTimestampSec: input.videoTimestampSec,
            });
            if (alert) generatedAlerts.push(alert);
          } else {
            this.emitEvent('experiment.step.started', payload);
            this.emitEvent('experiment:step_started', payload);
          }
        } else {
          activeRun = currentRun;
        }
      } else {
        const evalOut = evaluateVerificationStep({
          experiment,
          run: currentRun,
          observedActivity: smoothed.activity,
          temporalConfidence: smoothed.confidence,
          interactions: input.interactions,
          deltaSec: input.deltaSec,
          timestamp: nowIso,
          videoTimestampSec: input.videoTimestampSec,
          activityEvidence: resolvedEvidence,
          thresholds,
          modelVersion,
        });

        state.verificationRuns[runIdx] = evalOut.run;
        activeRun = evalOut.run;
        latestDecision = evalOut.decision;

        for (const ev of evalOut.events) {
          const payload = {
            experimentId: experiment.id,
            run: activeRun,
            event: ev,
            decision: ev.decision,
          };
          if (ev.type === 'step.started') {
            this.emitEvent('experiment.step.started', payload);
            this.emitEvent('experiment:step_started', payload);
          } else if (ev.type === 'step.verification_pending') {
            this.emitEvent('experiment:verification_pending', payload);
          } else if (ev.type === 'step.completed') {
            this.emitEvent('experiment.step.completed', payload);
            this.emitEvent('experiment:step_completed', payload);
          } else if (ev.type === 'experiment.completed') {
            this.emitEvent('experiment.step.completed', payload);
            this.emitEvent('experiment:completed', payload);
          } else if (ev.type === 'step.deviation') {
            this.emitEvent('experiment.deviation.detected', payload);
            this.emitEvent('experiment:step_deviated', payload);
            const alert = this.createAlertWithCooldown({
              missionId: experiment.missionId,
              experimentId: experiment.id,
              astronautTrackId: input.astronautTrackId,
              category: ev.alertCategory || 'Unexpected activity',
              severity: ev.alertSeverity || 'High',
              title: `Procedure Deviation: ${ev.stepTitle}`,
              description: ev.explanation,
              evidence: `Observed "${smoothed.activity}" (${Math.round(smoothed.confidence * 100)}% conf) during ${experiment.code} ${ev.stepTitle}.`,
              source: input.source,
              videoTimestampSec: input.videoTimestampSec,
            });
            if (alert) generatedAlerts.push(alert);
          }
        }
      }
    }

    // Low-confidence / occlusion alert gate
    if (smoothed.isUncertain) {
      const lowConfAlert = this.createAlertWithCooldown({
        missionId: activeMission?.id || 'mis-bas-01',
        experimentId: experiment?.id,
        astronautTrackId: input.astronautTrackId,
        category: 'Low-confidence recognition',
        severity: 'Low',
        title: `Uncertain Activity Recognition on ${input.cameraId}`,
        description:
          smoothed.uncertaintyReason ||
          `Temporal confidence dropped to ${Math.round(smoothed.confidence * 100)}% for "${smoothed.activity}".`,
        evidence: `Window stability ${Math.round(smoothed.stability * 100)}%; inspect lighting or subject occlusion.`,
        source: input.source,
        videoTimestampSec: input.videoTimestampSec,
      });
      if (lowConfAlert) generatedAlerts.push(lowConfAlert);
    }

    taraStore.save();

    return {
      temporalActivity: legacyEvaluation ? legacyEvaluation.activity : smoothed.activity,
      temporalConfidence: legacyEvaluation ? legacyEvaluation.confidence : smoothed.confidence,
      temporalStability: smoothed.stability,
      durationSec: smoothed.durationSec,
      isUncertain: smoothed.isUncertain,
      uncertaintyReason: smoothed.uncertaintyReason,
      transition: smoothed.transition,
      decision: latestDecision,
      verificationRun: activeRun,
      generatedAlerts,
      legacyEvaluation,
    };
  }

  private syncLegacyEvaluationToRun(params: {
    experiment: ExperimentRecord;
    run: VerificationRunState;
    evalRes: LegacyEvaluateResult;
    nowIso: string;
    videoTimestampSec?: number;
    deltaSec: number;
    modelVersion: string;
  }): { run: VerificationRunState; decision: VerificationDecision } {
    const { experiment, run, evalRes, nowIso, videoTimestampSec, deltaSec, modelVersion } = params;
    const steps = run.steps.map((s) => ({ ...s }));
    const progress = evalRes.progress;
    const completedIdxLimit = progress.completed ? steps.length : Math.max(0, progress.current_step_num - 1);

    for (let i = 0; i < steps.length; i++) {
      if (i < completedIdxLimit) {
        if (steps[i].status !== 'Completed' && steps[i].status !== 'Skipped') {
          steps[i].status = 'Completed';
          steps[i].outcome = 'confirmed';
          steps[i].completedAt = nowIso;
          steps[i].observedActivity = evalRes.activity;
          steps[i].verificationConfidence = evalRes.confidence;
          steps[i].accumulatedMatchSeconds = Math.max(steps[i].accumulatedMatchSeconds, 1.2);
          steps[i].interactionVerified = true;
          steps[i].videoTimestampSec = videoTimestampSec ?? steps[i].videoTimestampSec;
          steps[i].explanation = `Legacy SequenceValidator: ${evalRes.validation.message}`;
        }
      }
    }

    const activeIdx = Math.min(completedIdxLimit, Math.max(0, steps.length - 1));
    const targetStep = steps[activeIdx];
    const stepDef = experiment.steps[activeIdx];
    const detectedClasses = evalRes.detections.map((d) => d.class);
    const reqObj = stepDef?.requiredObject;
    const objPresent = !reqObj || detectedClasses.includes(reqObj);

    const evidence: VerificationEvidenceItem[] = [
      {
        signal: 'activity',
        passed: evalRes.activity === (stepDef?.expectedActivity ?? evalRes.progress.expected_activity),
        expected: stepDef?.expectedActivity ?? evalRes.progress.expected_activity,
        observed: evalRes.activity,
        score: evalRes.confidence,
      },
      {
        signal: 'confidence',
        passed: evalRes.confidence >= 0.7,
        expected: '>= 70%',
        observed: `${Math.round(evalRes.confidence * 100)}%`,
        score: evalRes.confidence,
      },
      {
        signal: 'object',
        passed: objPresent,
        expected: reqObj || 'None',
        observed: detectedClasses.length > 0 ? detectedClasses.join(', ') : 'None',
      },
      {
        signal: 'interaction',
        passed: evalRes.interaction.state !== 'NOT_INTERACTING' || !reqObj,
        expected: reqObj ? `Interact with ${reqObj}` : 'Pose only',
        observed: `${evalRes.interaction.interaction_event} (${evalRes.interaction.state})`,
      },
    ];

    let deviationsCount = run.deviationsCount;
    if (!progress.completed && targetStep) {
      targetStep.startedAt = targetStep.startedAt || nowIso;
      targetStep.elapsedSeconds = Number((targetStep.elapsedSeconds + deltaSec).toFixed(1));
      targetStep.observedActivity = evalRes.activity;
      targetStep.verificationConfidence = evalRes.confidence;
      targetStep.interactionVerified = objPresent;
      targetStep.videoTimestampSec = videoTimestampSec ?? targetStep.videoTimestampSec;
      targetStep.evidence = evidence;
      targetStep.explanation = evalRes.alert_message || evalRes.validation.message;

      if (
        Boolean(evalRes.alert_message) &&
        (evalRes.validation.status === LegacySequenceValidator.OBJECT_MISSING ||
          evalRes.validation.status === LegacySequenceValidator.WRONG_ACTIVITY)
      ) {
        if (targetStep.status !== 'Deviated') {
          deviationsCount += 1;
        }
        targetStep.status = 'Deviated';
        targetStep.outcome = 'deviated';
      } else if (evalRes.validation.status === LegacySequenceValidator.CORRECT) {
        targetStep.status = 'In Progress';
        targetStep.outcome = 'probable';
        targetStep.accumulatedMatchSeconds = Number(
          (targetStep.accumulatedMatchSeconds + deltaSec).toFixed(1)
        );
      } else {
        targetStep.status = 'In Progress';
        targetStep.outcome = 'uncertain';
      }
    }

    const decision: VerificationDecision = {
      experimentId: experiment.id,
      stepId: targetStep?.stepId || '',
      status: progress.completed ? 'Completed' : targetStep?.status || 'In Progress',
      outcome: progress.completed ? 'confirmed' : targetStep?.outcome || 'uncertain',
      reason: evalRes.alert_message || evalRes.validation.message,
      evidence,
      timestamp: nowIso,
      videoTimestampSec,
      modelVersion,
    };

    if (targetStep) {
      targetStep.lastDecision = decision;
    }

    const completedCount = steps.filter((s) => s.status === 'Completed' || s.status === 'Skipped').length;
    const overallCompletionPct =
      steps.length > 0 ? Math.round((completedCount / steps.length) * 100) : 0;

    const updatedRun: VerificationRunState = {
      ...run,
      modelVersion,
      currentStepIndex: progress.completed ? Math.max(0, steps.length - 1) : activeIdx,
      overallCompletionPct,
      status: progress.completed
        ? 'Completed'
        : targetStep?.status === 'Deviated'
          ? 'Deviated'
          : 'Running',
      steps,
      deviationsCount,
      updatedAt: nowIso,
    };

    return { run: updatedRun, decision };
  }

  createAlertWithCooldown(params: {
    missionId: string;
    experimentId?: string;
    astronautTrackId?: string;
    category: AlertCategory;
    severity: AlertSeverity;
    title: string;
    description: string;
    evidence: string;
    source: InferenceSource;
    recordingId?: string;
    videoTimestampSec?: number;
  }): AlertRecord | null {
    const state = taraStore.getState();
    const dedupKey = `${params.experimentId || params.missionId}:${params.category}`;
    const allowed = this.alertDeduplicator.shouldEmit(
      dedupKey,
      Date.now(),
      state.config.alertCooldownSeconds
    );
    if (!allowed) {
      return null;
    }

    const alertNumber = 1001 + state.alerts.length;
    const alert: AlertRecord = {
      id: `alt-${Date.now()}-${Math.floor(Math.random() * 999)}`,
      alertCode: `TARA-ALT-${alertNumber}`,
      timestamp: new Date().toISOString(),
      missionId: params.missionId,
      experimentId: params.experimentId,
      recordingId: params.recordingId || state.recordings[0]?.id,
      videoTimestampSec: params.videoTimestampSec ?? Math.floor((Date.now() / 1000) % 55),
      astronautTrackId: params.astronautTrackId,
      category: params.category,
      severity: params.severity,
      title: params.title,
      description:
        params.source === 'demo' && !params.description.startsWith('[DEMO]')
          ? `[DEMO] ${params.description}`
          : params.description,
      evidence: params.evidence,
      status: 'Open',
      source: params.source,
      notes: [],
    };

    state.alerts.unshift(alert);
    if (state.alerts.length > 200) {
      state.alerts.length = 200;
    }
    taraStore.save();
    this.emitEvent('alert.generated', alert);
    return alert;
  }

  resetCameraWindow(cameraId: string): void {
    this.temporalWindows.delete(cameraId);
  }
}

export const aiBridge = new AiBridgeService();
