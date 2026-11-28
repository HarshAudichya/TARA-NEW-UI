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
  type InferenceSource,
  type InteractionObservation,
  type ModelDescriptorInfo,
  type SystemHealthStatus,
  type VerificationDecision,
  type VerificationRunState,
} from '../../../shared/types';
import {
  AlertDeduplicator,
  TemporalActivityWindow,
  createVerificationRun,
  evaluateVerificationStep,
} from '../../../shared/verificationEngine';
import { taraStore } from '../config/store';

/**
 * Bridge between Node.js backend, Python FastAPI AI microservice,
 * and Socket.IO real-time operational broadcast layer.
 * Never transmits raw video frames over Socket.IO.
 */
class AiBridgeService {
  private io: SocketIOServer | null = null;
  private readonly startTimeMs = Date.now();
  private readonly temporalWindows = new Map<string, TemporalActivityWindow>();
  private readonly alertDeduplicator = new AlertDeduplicator();
  private aiServiceOnline = false;
  private aiServiceActiveModel = 'tara-skeleton-tcn-v2-baseline (Untrained Baseline — Kinematic+HOI Fallback)';
  private aiServiceModelTrained = false;
  private lastAiCheckAt = new Date().toISOString();
  private lastFps = 0;
  private lastLatencyMs = 0;
  private lastLoggedActivityByCamera = new Map<string, { activity: ActivityCategory; atMs: number }>();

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

    if (experiment) {
      let runIdx = state.verificationRuns.findIndex((r) => r.experimentId === experiment.id);
      if (runIdx === -1) {
        const created = createVerificationRun(experiment, input.source, undefined, modelVersion);
        state.verificationRuns.unshift(created);
        runIdx = 0;
      }

      const currentRun = state.verificationRuns[runIdx];
      currentRun.source = input.source;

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
      temporalActivity: smoothed.activity,
      temporalConfidence: smoothed.confidence,
      temporalStability: smoothed.stability,
      durationSec: smoothed.durationSec,
      isUncertain: smoothed.isUncertain,
      uncertaintyReason: smoothed.uncertaintyReason,
      transition: smoothed.transition,
      decision: latestDecision,
      verificationRun: activeRun,
      generatedAlerts,
    };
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
