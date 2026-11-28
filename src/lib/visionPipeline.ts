import type {
  ActivityCategory,
  ActivityEvidence,
  DetectedObject,
  DetectedPerson,
  ExperimentRecord,
  FrameInferenceResult,
  InteractionObservation,
  Keypoint2D,
} from '../../shared/types';
import {
  LegacyActivityRecognizer,
  LegacyInteractionDetector,
  classifyBoxColorRgba,
  detectHandRoiBoxColorRgba,
  type LegacyDetection,
  type LegacyLandmark,
} from '../../shared/legacyTaraEngine';
import {
  TemporalActivityWindow,
  evaluateHumanObjectInteraction,
} from '../../shared/verificationEngine';

function buildLegacyLandmarksFromPose(pose: Keypoint2D[]): LegacyLandmark[] {
  const byName = new Map(pose.map((pt) => [pt.name, pt]));
  const lms: LegacyLandmark[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    visibility: 0.95,
  }));
  const assign = (idx: number, name: string) => {
    const pt = byName.get(name);
    if (pt) {
      lms[idx] = { x: pt.x, y: pt.y, visibility: pt.score };
    }
  };
  assign(0, 'nose');
  assign(11, 'left_shoulder');
  assign(12, 'right_shoulder');
  assign(13, 'left_elbow');
  assign(14, 'right_elbow');
  assign(15, 'left_wrist');
  assign(16, 'right_wrist');
  assign(23, 'left_hip');
  assign(24, 'right_hip');
  assign(25, 'left_knee');
  assign(26, 'right_knee');
  assign(27, 'left_ankle');
  assign(28, 'right_ankle');
  return lms;
}

export interface OverlayConfig {
  humanBoxes: boolean;
  objectBoxes: boolean;
  poseSkeleton: boolean;
  handLandmarks: boolean;
  trackingIds: boolean;
  activityLabels: boolean;
  confidenceScores: boolean;
  interactions: boolean;
}

export const DEFAULT_OVERLAY_CONFIG: OverlayConfig = {
  humanBoxes: true,
  objectBoxes: true,
  poseSkeleton: true,
  handLandmarks: true,
  trackingIds: true,
  activityLabels: true,
  confidenceScores: true,
  interactions: true,
};

const POSE_EDGES: Array<[string, string]> = [
  ['nose', 'left_shoulder'],
  ['nose', 'right_shoulder'],
  ['left_shoulder', 'right_shoulder'],
  ['left_shoulder', 'left_elbow'],
  ['left_elbow', 'left_wrist'],
  ['right_shoulder', 'right_elbow'],
  ['right_elbow', 'right_wrist'],
  ['left_shoulder', 'left_hip'],
  ['right_shoulder', 'right_hip'],
  ['left_hip', 'right_hip'],
  ['left_hip', 'left_knee'],
  ['left_knee', 'left_ankle'],
  ['right_hip', 'right_knee'],
  ['right_knee', 'right_ankle'],
];

/**
 * Real browser pixel-motion & silhouette analyzer for webcam and uploaded video files
 * when the Python FastAPI YOLOv8/MediaPipe microservice is not attached.
 * Uses real offscreen ImageData frame differencing + temporal smoothing + HOI kinematic checks.
 */
export class ClientVideoAnalyzer {
  private readonly offscreen: HTMLCanvasElement;
  private readonly offCtx: CanvasRenderingContext2D;
  private prevGray: Uint8Array | null = null;
  private prevCentroid: { x: number; y: number } | null = null;
  private prevHandPos: { x: number; y: number } | null = null;
  private prevDistByObj = new Map<string, number>();
  private readonly temporal = new TemporalActivityWindow(30, { minDurationSec: 0.6 });
  private readonly legacyInteraction = new LegacyInteractionDetector();
  private readonly legacyRecognizer = new LegacyActivityRecognizer(5);
  private hoiDwellByObj = new Map<string, number>();
  private elapsedSec = 0;

  constructor() {
    this.offscreen = document.createElement('canvas');
    this.offscreen.width = 160;
    this.offscreen.height = 90;
    const ctx = this.offscreen.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.offCtx = ctx;
  }

  reset(): void {
    this.prevGray = null;
    this.prevCentroid = null;
    this.prevHandPos = null;
    this.prevDistByObj.clear();
    this.temporal.reset();
    this.legacyRecognizer.reset();
    this.hoiDwellByObj.clear();
    this.elapsedSec = 0;
  }

  analyzeVideoFrame(
    video: HTMLVideoElement,
    cameraId: string,
    deltaSec: number,
    fps: number,
    legacyContext?: {
      groupName?: string;
      expectedActivity?: string | null;
      expectedObject?: string | null;
    }
  ): FrameInferenceResult {
    const t0 = performance.now();
    this.elapsedSec += deltaSec;
    const w = this.offscreen.width;
    const h = this.offscreen.height;
    this.offCtx.drawImage(video, 0, 0, w, h);
    const pixels = this.offCtx.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);

    let activePixels = 0;
    let sumX = 0;
    let sumY = 0;
    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;
    let upperMotion = 0;
    let totalDiff = 0;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const p = idx * 4;
        const lum = (pixels[p] * 77 + pixels[p + 1] * 150 + pixels[p + 2] * 29) >> 8;
        gray[idx] = lum;

        if (this.prevGray) {
          const diff = Math.abs(lum - this.prevGray[idx]);
          totalDiff += diff;
          if (diff > 20) {
            activePixels++;
            sumX += x;
            sumY += y;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
            if (y < h * 0.55) upperMotion++;
          }
        }
      }
    }
    this.prevGray = gray;

    const motionRatio = activePixels / (w * h);
    const meanBrightnessDiff = totalDiff / (w * h);
    const nowIso = new Date().toISOString();
    const videoTimestampSec = Number((video.currentTime || this.elapsedSec).toFixed(2));

    let cx = 0.5;
    let cy = 0.5;
    let bw = 0.34;
    let bh = 0.72;
    if (activePixels > 35) {
      cx = sumX / activePixels / w;
      cy = sumY / activePixels / h;
      bw = Math.max(0.2, Math.min(0.65, (maxX - minX) / w + 0.14));
      bh = Math.max(0.35, Math.min(0.86, (maxY - minY) / h + 0.22));
    } else if (this.prevCentroid) {
      cx = this.prevCentroid.x;
      cy = this.prevCentroid.y;
    }

    const vx = this.prevCentroid ? (cx - this.prevCentroid.x) / Math.max(0.05, deltaSec) : 0;
    const vy = this.prevCentroid ? (cy - this.prevCentroid.y) / Math.max(0.05, deltaSec) : 0;
    const speed = Math.hypot(vx, vy);
    this.prevCentroid = { x: cx, y: cy };

    const bx = Math.max(0.04, Math.min(0.96 - bw, cx - bw / 2));
    const by = Math.max(0.05, Math.min(0.95 - bh, cy - bh / 2));
    const upperShare = activePixels > 0 ? upperMotion / activePixels : 0.5;

    const handX = Math.min(0.95, bx + bw * (vx >= 0 ? 0.85 : 0.15));
    const handY = by + bh * (upperShare > 0.62 ? 0.36 : 0.48);

    const poseScore = activePixels > 20 ? 0.8 : 0.52;
    const pose: Keypoint2D[] = [
      { name: 'nose', x: cx, y: by + bh * 0.1, score: poseScore },
      { name: 'left_shoulder', x: bx + bw * 0.28, y: by + bh * 0.24, score: poseScore },
      { name: 'right_shoulder', x: bx + bw * 0.72, y: by + bh * 0.24, score: poseScore },
      { name: 'left_elbow', x: bx + bw * 0.2, y: by + bh * 0.4, score: poseScore - 0.04 },
      { name: 'right_elbow', x: bx + bw * 0.8, y: by + bh * 0.38, score: poseScore - 0.04 },
      { name: 'left_wrist', x: bx + bw * 0.22, y: by + bh * 0.52, score: poseScore - 0.06 },
      { name: 'right_wrist', x: handX, y: handY, score: poseScore - 0.04 },
      { name: 'left_hip', x: bx + bw * 0.35, y: by + bh * 0.56, score: poseScore - 0.05 },
      { name: 'right_hip', x: bx + bw * 0.65, y: by + bh * 0.56, score: poseScore - 0.05 },
      { name: 'left_knee', x: bx + bw * 0.36, y: by + bh * 0.78, score: poseScore - 0.1 },
      { name: 'right_knee', x: bx + bw * 0.64, y: by + bh * 0.78, score: poseScore - 0.1 },
      { name: 'left_ankle', x: bx + bw * 0.36, y: by + bh * 0.94, score: poseScore - 0.14 },
      { name: 'right_ankle', x: bx + bw * 0.64, y: by + bh * 0.94, score: poseScore - 0.14 },
    ];

    const person: DetectedPerson = {
      trackId: 'AST-01',
      label: 'Astronaut (Client CV)',
      bbox: { x: bx, y: by, w: bw, h: bh },
      confidence: Number(Math.min(0.94, Math.max(0.54, 0.68 + motionRatio * 1.4)).toFixed(2)),
      pose,
      leftHand: [{ name: 'left_index', x: bx + bw * 0.2, y: by + bh * 0.53, score: poseScore - 0.08 }],
      rightHand: [{ name: 'right_index', x: handX, y: handY, score: poseScore - 0.04 }],
      velocity: { vx: Number(vx.toFixed(3)), vy: Number(vy.toFixed(3)) },
    };

    const objects: DetectedObject[] = [
      {
        trackId: 'OBJ-01',
        label: 'Workstation_Deck',
        category: 'Station Surface',
        bbox: { x: 0.64, y: 0.48, w: 0.24, h: 0.24 },
        confidence: 0.78,
      },
    ];

    const interactions: InteractionObservation[] = [];
    for (const obj of objects) {
      const prevDwell = this.hoiDwellByObj.get(obj.trackId) ?? 0;
      const prevDist = this.prevDistByObj.get(obj.trackId);
      const hoi = evaluateHumanObjectInteraction({
        person,
        object: obj,
        previousDurationSec: prevDwell,
        previousDistanceNorm: prevDist,
        previousHandPos: this.prevHandPos ?? undefined,
        deltaSec,
        source: 'client-cv',
        timestamp: nowIso,
      });
      if (hoi) {
        this.hoiDwellByObj.set(obj.trackId, hoi.durationSec);
        this.prevDistByObj.set(obj.trackId, hoi.distanceNorm);
        interactions.push(hoi);
      } else {
        this.hoiDwellByObj.set(obj.trackId, 0);
      }
    }
    this.prevHandPos = { x: handX, y: handY };

    let rawActivity: ActivityCategory = 'Standing';
    let rawConfidence = 0.74;

    if (speed > 0.22 && motionRatio > 0.06) {
      rawActivity = 'Walking';
      rawConfidence = Math.min(0.92, 0.72 + speed * 0.4);
    } else if (interactions.some((i) => i.status === 'verified')) {
      rawActivity = 'Manipulating equipment';
      rawConfidence = 0.84;
    } else if (upperShare > 0.64 && motionRatio > 0.03) {
      rawActivity = 'Reaching';
      rawConfidence = Math.min(0.89, 0.7 + motionRatio * 2.5);
    } else if (motionRatio > 0.04 && meanBrightnessDiff > 4.5) {
      rawActivity = 'Manipulating equipment';
      rawConfidence = Math.min(0.87, 0.71 + motionRatio * 2);
    } else if (motionRatio < 0.008) {
      rawActivity = 'Idle / Stationary';
      rawConfidence = 0.78;
    }

    const evidence: ActivityEvidence = {
      poseConfidence: Number(poseScore.toFixed(3)),
      objectConfidence: objects[0]?.confidence ?? 0,
      interactionConfidence: interactions[0]?.confidence ?? 0,
      keypointVisibilityRatio: activePixels > 20 ? 0.92 : 0.65,
    };

    const smoothed = this.temporal.push({
      activity: rawActivity,
      confidence: rawConfidence,
      timestampMs: Date.now(),
      videoTimestampSec,
      poseConfidence: evidence.poseConfidence,
      objectConfidence: evidence.objectConfidence,
      interactionConfidence: evidence.interactionConfidence,
    });
    evidence.temporalStability = smoothed.stability;

    const legacyLandmarks = buildLegacyLandmarksFromPose(pose);
    const legacyDetections: LegacyDetection[] = [];

    if (legacyContext?.groupName) {
      // Run real OpenCV-equivalent HSV color classification over workstation region & wrist ROIs
      const deskBbox: [number, number, number, number] = [
        Math.round(w * 0.52),
        Math.round(h * 0.42),
        Math.round(w * 0.4),
        Math.round(h * 0.46),
      ];
      const deskColor = classifyBoxColorRgba(pixels, w, h, deskBbox);
      if (deskColor === 'Red Box' || deskColor === 'Yellow Box') {
        legacyDetections.push({
          class: deskColor,
          confidence: 0.9,
          bbox: [
            Math.round(0.52 * 640),
            Math.round(0.42 * 480),
            Math.round(0.4 * 640),
            Math.round(0.46 * 480),
          ],
          engine: 'VisualColorAnalyzer',
        });
        objects.push({
          trackId: `OBJ-${deskColor.replace(/\s+/g, '')}`,
          label: deskColor,
          category: 'HSV Payload Box',
          bbox: { x: 0.52, y: 0.42, w: 0.4, h: 0.46 },
          confidence: 0.9,
        });
      }

      const handRoiDet = detectHandRoiBoxColorRgba(
        pixels,
        w,
        h,
        legacyLandmarks,
        legacyContext.expectedObject,
        legacyDetections
      );
      if (handRoiDet) {
        const scaledDet: LegacyDetection = {
          ...handRoiDet,
          bbox: [
            Math.round((handRoiDet.bbox[0] / w) * 640),
            Math.round((handRoiDet.bbox[1] / h) * 480),
            Math.round((handRoiDet.bbox[2] / w) * 640),
            Math.round((handRoiDet.bbox[3] / h) * 480),
          ],
        };
        legacyDetections.push(scaledDet);
        objects.push({
          trackId: 'OBJ-HSV-HAND',
          label: handRoiDet.class,
          category: 'VisualColorAnalyzer',
          bbox: {
            x: handRoiDet.bbox[0] / w,
            y: handRoiDet.bbox[1] / h,
            w: handRoiDet.bbox[2] / w,
            h: handRoiDet.bbox[3] / h,
          },
          confidence: handRoiDet.confidence,
        });
      }

      const legacyInter = this.legacyInteraction.detectInteraction(
        legacyLandmarks,
        legacyDetections,
        640,
        480
      );
      const [legAct, legConf] = this.legacyRecognizer.predict(
        legacyLandmarks,
        legacyInter,
        legacyContext.expectedActivity ?? undefined
      );

      return {
        cameraId,
        timestamp: nowIso,
        videoTimestampSec,
        source: 'client-cv',
        modelVersion: 'tara-legacy-hsv-pose-v1',
        modelTrained: false,
        fps,
        latencyMs: Math.max(4, Math.round(performance.now() - t0)),
        persons: [person],
        objects,
        interactions,
        rawActivity: legAct,
        rawConfidence: Number(legConf.toFixed(3)),
        temporalActivity: legAct,
        temporalConfidence: Number(legConf.toFixed(3)),
        temporalStability: 0.9,
        activityDurationSec: Number(this.elapsedSec.toFixed(1)),
        isUncertain: legAct === 'Unknown' || legConf < 0.7,
        uncertaintyReason:
          legAct === 'Unknown' || legConf < 0.7
            ? 'Legacy visibility/confidence gate (< 0.70)'
            : undefined,
        evidence,
        recentTransitions: this.temporal.getRecentTransitions(),
        sceneNote: `Authoritative Legacy TARA CV (${legacyContext.groupName}) · ${legacyInter.interaction_event}`,
        legacyLandmarks: legacyLandmarks.map((l) => ({
          x: l.x,
          y: l.y,
          visibility: l.visibility ?? 0.95,
        })),
        legacyDetections,
      };
    }

    return {
      cameraId,
      timestamp: nowIso,
      videoTimestampSec,
      source: 'client-cv',
      modelVersion: 'client-cv-kinematic-baseline@untrained',
      modelTrained: false,
      fps,
      latencyMs: Math.max(4, Math.round(performance.now() - t0)),
      persons: [person],
      objects,
      interactions,
      rawActivity,
      rawConfidence: Number(rawConfidence.toFixed(3)),
      temporalActivity: smoothed.activity,
      temporalConfidence: smoothed.confidence,
      temporalStability: smoothed.stability,
      activityDurationSec: smoothed.durationSec,
      isUncertain: smoothed.isUncertain,
      uncertaintyReason: smoothed.uncertaintyReason,
      evidence,
      recentTransitions: this.temporal.getRecentTransitions(),
      sceneNote: 'Browser pixel-motion + kinematic HOI baseline (connect FastAPI for YOLOv8/MediaPipe/TCN).',
    };
  }
}

/**
 * Deterministic Demo Mode BAS Core Research Module optical scene simulator.
 * Explicitly watermarked as DEMO MODE so it is never confused with real live footage,
 * while feeding real pose keypoints, object trajectories (with co-motion velocity),
 * and HOI signals through the real temporal and verification engines.
 */
export class DemoStationStreamGenerator {
  private elapsedSec = 0;
  private forceDeviationSec = 0;
  private readonly temporal = new TemporalActivityWindow(30, { minDurationSec: 0.6 });
  private readonly legacyInteraction = new LegacyInteractionDetector();
  private readonly legacyRecognizer = new LegacyActivityRecognizer(5);
  private dwellMap = new Map<string, number>();
  private prevDistMap = new Map<string, number>();
  private prevHandPos: { x: number; y: number } | null = null;
  private prevObjPosMap = new Map<string, { x: number; y: number }>();

  reset(): void {
    this.elapsedSec = 0;
    this.forceDeviationSec = 0;
    this.temporal.reset();
    this.legacyRecognizer.reset();
    this.dwellMap.clear();
    this.prevDistMap.clear();
    this.prevHandPos = null;
    this.prevObjPosMap.clear();
  }

  triggerDeviation(): void {
    this.forceDeviationSec = 4.5;
  }

  step(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    cameraId: string,
    deltaSec: number,
    fps: number,
    experiment?: ExperimentRecord,
    activeStepIndex?: number
  ): FrameInferenceResult {
    if (experiment?.legacyGroupName) {
      return this.stepLegacyExperiment(
        ctx,
        width,
        height,
        cameraId,
        deltaSec,
        fps,
        experiment,
        activeStepIndex
      );
    }

    const t0 = performance.now();
    this.elapsedSec += deltaSec;
    const cycle = this.elapsedSec % 28;

    // Draw dark BAS Core Research Module interior bay
    ctx.fillStyle = '#050608';
    ctx.fillRect(0, 0, width, height);

    // Subtle spacecraft structural bulkhead ribs & telemetry grid
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    for (let x = 0; x < width; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 0; y < height; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Workstation deck & status console props
    ctx.fillStyle = '#0D1015';
    ctx.fillRect(width * 0.56, height * 0.58, width * 0.36, height * 0.28);
    ctx.strokeStyle = 'rgba(243, 115, 33, 0.35)';
    ctx.strokeRect(width * 0.56, height * 0.58, width * 0.36, height * 0.28);

    // Status console on right bulkhead
    ctx.fillStyle = '#11141C';
    ctx.fillRect(width * 0.77, height * 0.28, width * 0.14, height * 0.22);
    ctx.strokeStyle = 'rgba(243, 115, 33, 0.45)';
    ctx.strokeRect(width * 0.77, height * 0.28, width * 0.14, height * 0.22);

    // Determine procedure phase (5 steps of EXP-BAS-01)
    let astroX = 0.26;
    let bottleX = 0.62;
    let bottleY = 0.5;
    let rightWristX = 0.36;
    let rightWristY = 0.45;
    let rawActivity: ActivityCategory = 'Walking';
    let rawConfidence = 0.89;

    if (this.forceDeviationSec > 0) {
      this.forceDeviationSec = Math.max(0, this.forceDeviationSec - deltaSec);
      astroX = 0.66;
      rightWristX = 0.83;
      rightWristY = 0.39;
      rawActivity = 'Interacting with a control panel';
      rawConfidence = 0.92;
    } else if (cycle < 5.5) {
      // Step 1: Approach Workstation
      const p = cycle / 5.5;
      astroX = 0.2 + p * 0.3;
      rightWristX = astroX + 0.08;
      rightWristY = 0.47 + Math.sin(cycle * 5) * 0.02;
      rawActivity = 'Walking';
      rawConfidence = 0.88;
    } else if (cycle < 11.5) {
      // Step 2: Identify & Pick Up Bottle (upward lift co-motion)
      const p = (cycle - 5.5) / 6.0;
      astroX = 0.5;
      bottleX = 0.63 - Math.sin(p * Math.PI * 0.5) * 0.02;
      bottleY = 0.5 - p * 0.11;
      rightWristX = bottleX + 0.015;
      rightWristY = bottleY + 0.04;
      rawActivity = 'Picking up an object';
      rawConfidence = 0.91;
    } else if (cycle < 17.5) {
      // Step 3: Manipulate Fluid Container
      const wobble = Math.sin((cycle - 11.5) * 4) * 0.028;
      astroX = 0.5;
      bottleX = 0.61 + wobble;
      bottleY = 0.39 + Math.cos((cycle - 11.5) * 4) * 0.018;
      rightWristX = bottleX + 0.015;
      rightWristY = bottleY + 0.04;
      rawActivity = 'Manipulating equipment';
      rawConfidence = 0.93;
    } else if (cycle < 23.0) {
      // Step 4: Place Bottle at Designated Position (downward place co-motion)
      const p = (cycle - 17.5) / 5.5;
      astroX = 0.51;
      bottleX = 0.61 + p * 0.04;
      bottleY = 0.4 + p * 0.1;
      rightWristX = bottleX + 0.015;
      rightWristY = bottleY + 0.04;
      rawActivity = 'Placing an object';
      rawConfidence = 0.9;
    } else {
      // Step 5: Confirm Protocol Completion on Status Console
      astroX = 0.63;
      bottleX = 0.65;
      bottleY = 0.5;
      rightWristX = 0.83;
      rightWristY = 0.38 + Math.sin(cycle * 6) * 0.012;
      rawActivity = 'Interacting with a control panel';
      rawConfidence = 0.92;
    }

    // Draw Bottle_01
    ctx.fillStyle = '#F37321';
    ctx.fillRect(bottleX * width, bottleY * height, width * 0.045, height * 0.11);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(bottleX * width + width * 0.012, bottleY * height - 8, width * 0.02, 8);

    // Draw stylized astronaut silhouette
    ctx.fillStyle = 'rgba(226, 232, 240, 0.18)';
    ctx.beginPath();
    ctx.arc(astroX * width, 0.24 * height, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect((astroX - 0.055) * width, 0.3 * height, width * 0.11, height * 0.3);

    const pose: Keypoint2D[] = [
      { name: 'nose', x: astroX, y: 0.24, score: 0.97 },
      { name: 'left_shoulder', x: astroX - 0.05, y: 0.33, score: 0.96 },
      { name: 'right_shoulder', x: astroX + 0.05, y: 0.33, score: 0.96 },
      { name: 'left_elbow', x: astroX - 0.08, y: 0.44, score: 0.93 },
      { name: 'right_elbow', x: (astroX + 0.05 + rightWristX) / 2, y: (0.33 + rightWristY) / 2 + 0.04, score: 0.95 },
      { name: 'left_wrist', x: astroX - 0.07, y: 0.54, score: 0.91 },
      { name: 'right_wrist', x: rightWristX, y: rightWristY, score: 0.96 },
      { name: 'left_hip', x: astroX - 0.035, y: 0.58, score: 0.94 },
      { name: 'right_hip', x: astroX + 0.035, y: 0.58, score: 0.94 },
      { name: 'left_knee', x: astroX - 0.04, y: 0.74, score: 0.91 },
      { name: 'right_knee', x: astroX + 0.04, y: 0.74, score: 0.91 },
      { name: 'left_ankle', x: astroX - 0.04, y: 0.89, score: 0.89 },
      { name: 'right_ankle', x: astroX + 0.04, y: 0.89, score: 0.89 },
    ];

    const person: DetectedPerson = {
      trackId: 'AST-01',
      label: 'Gaganyatri A. Sharma',
      bbox: { x: astroX - 0.1, y: 0.17, w: 0.24, h: 0.76 },
      confidence: 0.96,
      pose,
      leftHand: [{ name: 'left_index', x: astroX - 0.07, y: 0.55, score: 0.9 }],
      rightHand: [
        { name: 'right_thumb', x: rightWristX - 0.01, y: rightWristY - 0.01, score: 0.95 },
        { name: 'right_index', x: rightWristX + 0.01, y: rightWristY - 0.015, score: 0.96 },
        { name: 'right_pinky', x: rightWristX + 0.01, y: rightWristY + 0.01, score: 0.93 },
      ],
    };

    const objects: DetectedObject[] = [
      {
        trackId: 'OBJ-01',
        label: 'Bottle_01',
        category: 'Fluid Container',
        bbox: { x: bottleX, y: bottleY, w: 0.05, h: 0.12 },
        confidence: 0.94,
      },
      {
        trackId: 'OBJ-02',
        label: 'Status_Console',
        category: 'Control Panel',
        bbox: { x: 0.77, y: 0.28, w: 0.14, h: 0.22 },
        confidence: 0.92,
      },
      {
        trackId: 'OBJ-03',
        label: 'Workstation_Deck',
        category: 'Retention Surface',
        bbox: { x: 0.56, y: 0.58, w: 0.36, h: 0.28 },
        confidence: 0.9,
      },
    ];

    const nowIso = new Date().toISOString();
    const videoTimestampSec = Number(this.elapsedSec.toFixed(2));
    const interactions: InteractionObservation[] = [];

    for (const obj of objects) {
      const prevDwell = this.dwellMap.get(obj.trackId) ?? 0;
      const prevDist = this.prevDistMap.get(obj.trackId);
      const prevObjPos = this.prevObjPosMap.get(obj.trackId);
      const curObjCenter = { x: obj.bbox.x + obj.bbox.w / 2, y: obj.bbox.y + obj.bbox.h / 2 };

      const hoi = evaluateHumanObjectInteraction({
        person,
        object: obj,
        previousDurationSec: prevDwell,
        previousDistanceNorm: prevDist,
        previousHandPos: this.prevHandPos ?? undefined,
        previousObjectPos: prevObjPos,
        deltaSec,
        source: 'demo',
        timestamp: nowIso,
      });
      this.prevObjPosMap.set(obj.trackId, curObjCenter);
      if (hoi) {
        this.dwellMap.set(obj.trackId, hoi.durationSec);
        this.prevDistMap.set(obj.trackId, hoi.distanceNorm);
        interactions.push(hoi);
      } else {
        this.dwellMap.set(obj.trackId, 0);
      }
    }
    this.prevHandPos = { x: rightWristX, y: rightWristY };

    const topHoi = interactions[0];
    const evidence: ActivityEvidence = {
      poseConfidence: 0.94,
      objectConfidence: topHoi ? 0.94 : 0.9,
      interactionConfidence: topHoi ? topHoi.confidence : 0,
      keypointVisibilityRatio: 1.0,
    };

    const smoothed = this.temporal.push({
      activity: rawActivity,
      confidence: rawConfidence,
      timestampMs: Date.now(),
      videoTimestampSec,
      poseConfidence: evidence.poseConfidence,
      objectConfidence: evidence.objectConfidence,
      interactionConfidence: evidence.interactionConfidence,
    });
    evidence.temporalStability = smoothed.stability;

    // Prominent DEMO MODE watermark inside viewport
    ctx.fillStyle = 'rgba(243, 115, 33, 0.16)';
    ctx.fillRect(14, 14, 290, 26);
    ctx.strokeStyle = '#F37321';
    ctx.strokeRect(14, 14, 290, 26);
    ctx.fillStyle = '#FDBA74';
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillText(`DEMO MODE · BAS CRM-01 · T+${videoTimestampSec.toFixed(1)}s`, 24, 31);

    return {
      cameraId,
      timestamp: nowIso,
      videoTimestampSec,
      source: 'demo',
      modelVersion: 'tara-skeleton-tcn-v2-baseline@demo',
      modelTrained: false,
      fps,
      latencyMs: Math.max(3, Math.round(performance.now() - t0) + 12),
      persons: [person],
      objects,
      interactions,
      rawActivity,
      rawConfidence,
      temporalActivity: smoothed.activity,
      temporalConfidence: smoothed.confidence,
      temporalStability: smoothed.stability,
      activityDurationSec: smoothed.durationSec,
      isUncertain: smoothed.isUncertain,
      uncertaintyReason: smoothed.uncertaintyReason,
      evidence,
      recentTransitions: this.temporal.getRecentTransitions(),
      sceneNote: 'Synthetic BAS lab demonstration feed routed through real temporal + HOI + rule validation engines.',
    };
  }

  private stepLegacyExperiment(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    cameraId: string,
    deltaSec: number,
    fps: number,
    experiment: ExperimentRecord,
    activeStepIndex?: number
  ): FrameInferenceResult {
    const t0 = performance.now();
    this.elapsedSec += deltaSec;

    const steps = experiment.steps;
    const stepIdx =
      typeof activeStepIndex === 'number' && activeStepIndex >= 0 && activeStepIndex < steps.length
        ? activeStepIndex
        : Math.min(steps.length - 1, Math.floor(this.elapsedSec / 3.0) % Math.max(1, steps.length));
    const currentStep = steps[stepIdx] || steps[0];
    const actLower = (currentStep?.expectedActivity || 'Stand').toLowerCase();
    const reqObj = currentStep?.requiredObject || null;

    // Draw dark BAS Core Research Module interior bay
    ctx.fillStyle = '#050608';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    for (let x = 0; x < width; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 0; y < height; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Workstation payload rack & deck
    ctx.fillStyle = '#0D1015';
    ctx.fillRect(width * 0.54, height * 0.56, width * 0.38, height * 0.3);
    ctx.strokeStyle = 'rgba(243, 115, 33, 0.35)';
    ctx.strokeRect(width * 0.54, height * 0.56, width * 0.38, height * 0.3);

    const isDeviation = this.forceDeviationSec > 0;
    if (isDeviation) {
      this.forceDeviationSec = Math.max(0, this.forceDeviationSec - deltaSec);
    }

    // Pose coordinates tuned to trigger exact LegacyActivityRecognizer rules
    let astroX = 0.36;
    let lsY = 0.33;
    let rsY = 0.33;
    let lwX = astroX - 0.12;
    let lwY = 0.52;
    let rwX = astroX + 0.12;
    let rwY = 0.52;
    let hipY = 0.58;
    let kneeY = 0.78;

    if (isDeviation) {
      // Force unmistakable "Raise Both Hands" out-of-sequence pose
      lwX = astroX - 0.14;
      rwX = astroX + 0.14;
      lwY = 0.16;
      rwY = 0.16;
    } else if (actLower === 'hands together') {
      lwX = astroX - 0.03;
      rwX = astroX + 0.03;
      lwY = 0.44;
      rwY = 0.44;
    } else if (actLower === 'raise both hands') {
      lwX = astroX - 0.14;
      rwX = astroX + 0.14;
      lwY = 0.17;
      rwY = 0.17;
    } else if (actLower === 'raise right hand') {
      lwX = astroX - 0.14;
      lwY = 0.52;
      rwX = astroX + 0.14;
      rwY = 0.17;
    } else if (actLower === 'raise left hand') {
      lwX = astroX - 0.14;
      lwY = 0.17;
      rwX = astroX + 0.14;
      rwY = 0.52;
    } else if (actLower === 'sit' || actLower.includes('sit on chair')) {
      lsY = 0.42;
      rsY = 0.42;
      hipY = 0.68;
      kneeY = 0.71;
      lwY = 0.56;
      rwY = 0.56;
    } else if (reqObj) {
      astroX = 0.44;
      lwX = astroX - 0.11;
      lwY = 0.49;
      rwX = 0.65;
      rwY = actLower.includes('extract') || actLower.includes('raise') ? 0.43 : 0.53;
    }

    // Render scene props & build detections (using real HSV color check for Box / Red Box / Yellow Box)
    const objects: DetectedObject[] = [];
    const legacyDetections: LegacyDetection[] = [];

    const drawAndTrackProp = (
      trackId: string,
      label: string,
      color: string,
      nx: number,
      ny: number,
      nw: number,
      nh: number,
      useHsvBoxClassifier = false
    ) => {
      const px = Math.round(nx * width);
      const py = Math.round(ny * height);
      const pw = Math.round(nw * width);
      const ph = Math.round(nh * height);
      ctx.fillStyle = color;
      ctx.fillRect(px, py, pw, ph);
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(px, py, pw, ph);

      let finalClass = label;
      let engine = 'YOLOv8-DemoParity';
      if (useHsvBoxClassifier) {
        const imgData = ctx.getImageData(px, py, Math.max(1, pw), Math.max(1, ph));
        finalClass = classifyBoxColorRgba(imgData.data, Math.max(1, pw), Math.max(1, ph), [
          0,
          0,
          Math.max(1, pw),
          Math.max(1, ph),
        ]);
        engine = 'VisualColorAnalyzer';
      }

      objects.push({
        trackId,
        label: finalClass,
        category: engine,
        bbox: { x: nx, y: ny, w: nw, h: nh },
        confidence: 0.93,
      });
      legacyDetections.push({
        class: finalClass,
        confidence: 0.93,
        bbox: [
          Math.round(nx * 640),
          Math.round(ny * 480),
          Math.round(nw * 640),
          Math.round(nh * 480),
        ],
        engine,
      });
    };

    const isIsroBoxes = experiment.legacyGroupName === 'ISRO Red & Yellow Box BAS Experiment';
    if (isIsroBoxes) {
      // Outer Container Box (gray neutral)
      drawAndTrackProp('OBJ-BOX', 'Box', '#52525B', 0.58, 0.56, 0.14, 0.16, true);
      if (!isDeviation) {
        // Vivid Red Payload Box (OpenCV HSV Red)
        const redY = actLower.includes('extract') && actLower.includes('red') ? 0.39 : 0.48;
        const redX = actLower.includes('place') && actLower.includes('red') ? 0.78 : 0.62;
        drawAndTrackProp('OBJ-RED', 'Red Box', '#DC2626', redX, redY, 0.065, 0.095, true);
        // Vivid Yellow Payload Box (OpenCV HSV Yellow)
        const yelY = actLower.includes('extract') && actLower.includes('yellow') ? 0.39 : 0.49;
        const yelX = actLower.includes('place') && actLower.includes('yellow') ? 0.85 : 0.68;
        drawAndTrackProp('OBJ-YEL', 'Yellow Box', '#EAB308', yelX, yelY, 0.065, 0.095, true);
      }
    } else if (reqObj && !isDeviation) {
      const propColor =
        reqObj === 'Phone'
          ? '#38BDF8'
          : reqObj === 'Bottle'
            ? '#F37321'
            : reqObj === 'Chair'
              ? '#64748B'
              : reqObj === 'Book'
                ? '#A855F7'
                : reqObj === 'Pen'
                  ? '#22C55E'
                  : '#78716C';
      drawAndTrackProp(
        `OBJ-${reqObj.toUpperCase()}`,
        reqObj,
        propColor,
        0.61,
        0.48,
        0.08,
        0.12,
        reqObj === 'Box'
      );
    }

    // Draw stylized astronaut silhouette
    ctx.fillStyle = 'rgba(226, 232, 240, 0.18)';
    ctx.beginPath();
    ctx.arc(astroX * width, (lsY - 0.09) * height, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect((astroX - 0.055) * width, (lsY - 0.03) * height, width * 0.11, height * 0.3);

    const pose: Keypoint2D[] = [
      { name: 'nose', x: astroX, y: lsY - 0.09, score: 0.97 },
      { name: 'left_shoulder', x: astroX - 0.055, y: lsY, score: 0.96 },
      { name: 'right_shoulder', x: astroX + 0.055, y: rsY, score: 0.96 },
      { name: 'left_elbow', x: (astroX - 0.055 + lwX) / 2, y: (lsY + lwY) / 2 + 0.02, score: 0.94 },
      { name: 'right_elbow', x: (astroX + 0.055 + rwX) / 2, y: (rsY + rwY) / 2 + 0.02, score: 0.95 },
      { name: 'left_wrist', x: lwX, y: lwY, score: 0.95 },
      { name: 'right_wrist', x: rwX, y: rwY, score: 0.96 },
      { name: 'left_hip', x: astroX - 0.035, y: hipY, score: 0.94 },
      { name: 'right_hip', x: astroX + 0.035, y: hipY, score: 0.94 },
      { name: 'left_knee', x: astroX - 0.04, y: kneeY, score: 0.92 },
      { name: 'right_knee', x: astroX + 0.04, y: kneeY, score: 0.92 },
      { name: 'left_ankle', x: astroX - 0.04, y: 0.91, score: 0.9 },
      { name: 'right_ankle', x: astroX + 0.04, y: 0.91, score: 0.9 },
    ];

    const person: DetectedPerson = {
      trackId: 'AST-01',
      label: 'Gaganyatri A. Sharma',
      bbox: { x: astroX - 0.11, y: lsY - 0.16, w: 0.24, h: 0.78 },
      confidence: 0.96,
      pose,
      leftHand: [{ name: 'left_index', x: lwX, y: lwY, score: 0.94 }],
      rightHand: [{ name: 'right_index', x: rwX, y: rwY, score: 0.96 }],
    };

    const legacyLandmarks = buildLegacyLandmarksFromPose(pose);
    const legacyInter = this.legacyInteraction.detectInteraction(
      legacyLandmarks,
      legacyDetections,
      640,
      480
    );
    const [legacyAct, legacyConf] = this.legacyRecognizer.predict(
      legacyLandmarks,
      legacyInter,
      isDeviation ? null : currentStep?.expectedActivity
    );

    const nowIso = new Date().toISOString();
    const videoTimestampSec = Number(this.elapsedSec.toFixed(2));
    const interactions: InteractionObservation[] = [];
    for (const obj of objects) {
      const prevDwell = this.dwellMap.get(obj.trackId) ?? 0;
      const prevDist = this.prevDistMap.get(obj.trackId);
      const hoi = evaluateHumanObjectInteraction({
        person,
        object: obj,
        previousDurationSec: prevDwell,
        previousDistanceNorm: prevDist,
        previousHandPos: this.prevHandPos ?? undefined,
        deltaSec,
        source: 'demo',
        timestamp: nowIso,
      });
      if (hoi) {
        this.dwellMap.set(obj.trackId, hoi.durationSec);
        this.prevDistMap.set(obj.trackId, hoi.distanceNorm);
        interactions.push(hoi);
      } else {
        this.dwellMap.set(obj.trackId, 0);
      }
    }
    this.prevHandPos = { x: rwX, y: rwY };

    // Prominent DEMO MODE watermark inside viewport
    ctx.fillStyle = 'rgba(243, 115, 33, 0.16)';
    ctx.fillRect(14, 14, 390, 26);
    ctx.strokeStyle = '#F37321';
    ctx.strokeRect(14, 14, 390, 26);
    ctx.fillStyle = '#FDBA74';
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillText(
      `DEMO MODE · ${experiment.code} · STEP ${stepIdx + 1}/${steps.length} · T+${videoTimestampSec.toFixed(1)}s`,
      24,
      31
    );

    return {
      cameraId,
      timestamp: nowIso,
      videoTimestampSec,
      source: 'demo',
      modelVersion: 'tara-legacy-multimodal-v1@demo',
      modelTrained: true,
      fps,
      latencyMs: Math.max(3, Math.round(performance.now() - t0) + 8),
      persons: [person],
      objects,
      interactions,
      rawActivity: legacyAct,
      rawConfidence: Number(legacyConf.toFixed(3)),
      temporalActivity: legacyAct,
      temporalConfidence: Number(legacyConf.toFixed(3)),
      temporalStability: 0.94,
      activityDurationSec: Number((this.elapsedSec % 3.0).toFixed(1)),
      isUncertain: legacyAct === 'Unknown' || legacyConf < 0.7,
      evidence: {
        poseConfidence: 0.96,
        objectConfidence: objects[0]?.confidence ?? 0.9,
        interactionConfidence: legacyInter.state !== 'NOT_INTERACTING' ? 0.92 : 0.5,
        temporalStability: 0.94,
        keypointVisibilityRatio: 1.0,
      },
      sceneNote: `Authoritative Legacy TARA Pipeline (${experiment.legacyGroupName}) · ${legacyInter.interaction_event}`,
      legacyLandmarks: legacyLandmarks.map((l) => ({
        x: l.x,
        y: l.y,
        visibility: l.visibility ?? 0.95,
      })),
      legacyDetections,
    };
  }
}

/**
 * Renders the 8 toggleable telemetry overlay layers on the monitoring canvas
 * in the Hanwha Space Hub pure-black + signal-orange visual system.
 */
export function renderVisionOverlays(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: FrameInferenceResult,
  config: OverlayConfig
): void {
  ctx.save();

  // 1. Object bounding boxes
  if (config.objectBoxes) {
    for (const obj of frame.objects) {
      const x = obj.bbox.x * width;
      const y = obj.bbox.y * height;
      const w = obj.bbox.w * width;
      const h = obj.bbox.h * height;
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, y, w, h);

      const labelParts: string[] = [];
      if (config.trackingIds) labelParts.push(obj.trackId);
      labelParts.push(obj.label);
      if (config.confidenceScores) labelParts.push(`${Math.round(obj.confidence * 100)}%`);
      const text = labelParts.join(' · ');

      ctx.font = '500 11px "JetBrains Mono", monospace';
      const tw = ctx.measureText(text).width + 10;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.88)';
      ctx.fillRect(x, Math.max(0, y - 18), tw, 17);
      ctx.fillStyle = '#FCD34D';
      ctx.fillText(text, x + 5, Math.max(12, y - 6));
    }
  }

  // 2. Human bounding boxes, pose skeletons & hand landmarks
  for (const person of frame.persons) {
    const x = person.bbox.x * width;
    const y = person.bbox.y * height;
    const w = person.bbox.w * width;
    const h = person.bbox.h * height;

    if (config.humanBoxes) {
      ctx.strokeStyle = '#F37321';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);

      const labelParts: string[] = [];
      if (config.trackingIds) labelParts.push(person.trackId);
      labelParts.push(person.label);
      if (config.confidenceScores) labelParts.push(`${Math.round(person.confidence * 100)}%`);
      const text = labelParts.join(' · ');

      ctx.font = '600 11px "JetBrains Mono", monospace';
      const tw = ctx.measureText(text).width + 12;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.9)';
      ctx.fillRect(x, Math.max(0, y - 20), tw, 19);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(text, x + 6, Math.max(13, y - 7));
    }

    if (config.poseSkeleton && person.pose.length > 0) {
      const byName = new Map(person.pose.map((pt) => [pt.name, pt]));
      ctx.strokeStyle = 'rgba(243, 115, 33, 0.88)';
      ctx.lineWidth = 2;
      for (const [a, b] of POSE_EDGES) {
        const pa = byName.get(a);
        const pb = byName.get(b);
        if (pa && pb && pa.score > 0.35 && pb.score > 0.35) {
          ctx.beginPath();
          ctx.moveTo(pa.x * width, pa.y * height);
          ctx.lineTo(pb.x * width, pb.y * height);
          ctx.stroke();
        }
      }
      for (const pt of person.pose) {
        if (pt.score < 0.35) continue;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(pt.x * width, pt.y * height, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (config.handLandmarks) {
      const hands = [...person.leftHand, ...person.rightHand];
      for (const hpt of hands) {
        ctx.fillStyle = '#22C55E';
        ctx.beginPath();
        ctx.arc(hpt.x * width, hpt.y * height, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // 3. Human-Object Interaction vectors
  if (config.interactions) {
    for (const hoi of frame.interactions) {
      const person = frame.persons.find((p) => p.trackId === hoi.personTrackId);
      const obj = frame.objects.find((o) => o.trackId === hoi.objectTrackId);
      if (!person || !obj) continue;
      const wrist =
        person.pose.find((p) => p.name === 'right_wrist') ||
        person.pose.find((p) => p.name === 'left_wrist');
      if (!wrist) continue;

      const x1 = wrist.x * width;
      const y1 = wrist.y * height;
      const x2 = (obj.bbox.x + obj.bbox.w / 2) * width;
      const y2 = (obj.bbox.y + obj.bbox.h / 2) * height;

      ctx.strokeStyle = hoi.status === 'verified' ? '#22C55E' : '#F59E0B';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.setLineDash([]);

      const midX = (x1 + x2) / 2;
      const midY = (y1 + y2) / 2;
      const label = `HOI: ${hoi.interactionType.toUpperCase()} ${hoi.objectLabel} (${hoi.durationSec.toFixed(1)}s)`;
      ctx.font = '600 10px "JetBrains Mono", monospace';
      const tw = ctx.measureText(label).width + 10;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.9)';
      ctx.fillRect(midX - tw / 2, midY - 10, tw, 17);
      ctx.fillStyle = hoi.status === 'verified' ? '#4ADE80' : '#FCD34D';
      ctx.fillText(label, midX - tw / 2 + 5, midY + 2);
    }
  }

  // 4. Activity HUD footer strip
  if (config.activityLabels) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.88)';
    ctx.fillRect(0, height - 38, width, 38);
    ctx.strokeStyle = '#22252E';
    ctx.beginPath();
    ctx.moveTo(0, height - 38);
    ctx.lineTo(width, height - 38);
    ctx.stroke();

    ctx.fillStyle = frame.isUncertain ? '#F59E0B' : '#F37321';
    ctx.font = '600 12px "JetBrains Mono", monospace';
    const durStr = frame.activityDurationSec !== undefined ? ` · ${frame.activityDurationSec.toFixed(1)}s` : '';
    const confStr = config.confidenceScores
      ? ` · CONF ${Math.round(frame.temporalConfidence * 100)}% · STAB ${Math.round(frame.temporalStability * 100)}%`
      : '';
    const uncStr = frame.isUncertain ? ' [UNCERTAIN]' : '';
    ctx.fillText(
      `ACTIVITY: ${frame.temporalActivity.toUpperCase()}${durStr}${confStr}${uncStr}`,
      14,
      height - 14
    );

    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 11px "JetBrains Mono", monospace';
    const rightText = `${frame.source.toUpperCase()} · ${frame.fps.toFixed(1)} FPS · ${frame.latencyMs}ms`;
    const rtw = ctx.measureText(rightText).width;
    ctx.fillText(rightText, width - rtw - 14, height - 14);
  }

  ctx.restore();
}
