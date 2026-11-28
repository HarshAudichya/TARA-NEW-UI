import {
  DEFAULT_CONFIDENCE_THRESHOLDS,
  type ActivityCategory,
  type ActivityEvidence,
  type ActivityTransitionRecord,
  type AlertCategory,
  type AlertSeverity,
  type ConfidenceThresholds,
  type DatasetReadinessReport,
  type DatasetRecord,
  type DetectedObject,
  type DetectedPerson,
  type ExperimentRecord,
  type InferenceSource,
  type InteractionObservation,
  type InteractionType,
  type OperatorAuditEntry,
  type StepVerificationState,
  type StepVerificationStatus,
  type UserRole,
  type VerificationDecision,
  type VerificationEvidenceItem,
  type VerificationRunState,
} from './types';

/**
 * Multi-frame temporal activity smoothing engine with EMA + sliding-window voting,
 * minimum activity duration hysteresis (prevents rapid label flipping),
 * uncertainty gating, and structured transition records.
 */
export interface TemporalSample {
  activity: ActivityCategory;
  confidence: number;
  timestampMs: number;
  videoTimestampSec?: number;
  poseConfidence?: number;
  objectConfidence?: number;
  interactionConfidence?: number;
}

export interface TemporalWindowResult {
  activity: ActivityCategory;
  confidence: number;
  stability: number;
  windowSize: number;
  durationSec: number;
  isUncertain: boolean;
  uncertaintyReason?: string;
  changed: boolean;
  previousActivity?: ActivityCategory;
  startTimestampMs: number;
  transition?: ActivityTransitionRecord;
}

export class TemporalActivityWindow {
  private readonly maxFrames: number;
  private readonly minDurationSec: number;
  private readonly uncertaintyThreshold: number;
  private readonly switchMargin: number;
  private readonly samples: TemporalSample[] = [];
  private activeActivity: ActivityCategory | null = null;
  private activeStartMs = 0;
  private candidateActivity: ActivityCategory | null = null;
  private candidateStartMs = 0;
  private readonly transitions: ActivityTransitionRecord[] = [];

  constructor(
    maxFrames = 30,
    options?: {
      minDurationSec?: number;
      uncertaintyThreshold?: number;
      switchMargin?: number;
    }
  ) {
    this.maxFrames = Math.max(3, maxFrames);
    this.minDurationSec = options?.minDurationSec ?? 0.6;
    this.uncertaintyThreshold = options?.uncertaintyThreshold ?? 0.45;
    this.switchMargin = options?.switchMargin ?? 0.08;
  }

  push(sample: TemporalSample): TemporalWindowResult {
    this.samples.push(sample);
    if (this.samples.length > this.maxFrames) {
      this.samples.shift();
    }

    const weightsByActivity = new Map<
      ActivityCategory,
      { weightedSum: number; count: number; rawConfSum: number }
    >();
    let totalWeight = 0;

    this.samples.forEach((entry, idx) => {
      // Exponential recency weight favoring newer frames while preserving sliding-window history
      const age = this.samples.length - 1 - idx;
      const weight = Math.exp(-0.14 * age);
      totalWeight += weight;

      const current = weightsByActivity.get(entry.activity) ?? {
        weightedSum: 0,
        count: 0,
        rawConfSum: 0,
      };
      current.weightedSum += weight * entry.confidence;
      current.count += 1;
      current.rawConfSum += entry.confidence;
      weightsByActivity.set(entry.activity, current);
    });

    let bestActivity: ActivityCategory = sample.activity;
    let bestScore = -1;
    let bestCount = 0;

    for (const [act, agg] of weightsByActivity.entries()) {
      const normalizedScore = totalWeight > 0 ? agg.weightedSum / totalWeight : 0;
      if (normalizedScore > bestScore) {
        bestScore = normalizedScore;
        bestActivity = act;
        bestCount = agg.count;
      }
    }

    const stability = this.samples.length > 0 ? bestCount / this.samples.length : 0;
    const warmupFactor = Math.min(1, this.samples.length / 3);
    const temporalConfidence = Number(Math.min(0.99, Math.max(0, bestScore * warmupFactor)).toFixed(3));

    const isLowConf = temporalConfidence < this.uncertaintyThreshold;
    const isLowPose = sample.poseConfidence !== undefined && sample.poseConfidence < 0.3;
    const isUncertain = isLowConf || isLowPose;
    let uncertaintyReason: string | undefined;
    if (isLowPose) {
      uncertaintyReason = `Pose landmark visibility degraded (${Math.round((sample.poseConfidence ?? 0) * 100)}%).`;
    } else if (isLowConf) {
      uncertaintyReason = `Temporal confidence (${Math.round(temporalConfidence * 100)}%) below ${Math.round(this.uncertaintyThreshold * 100)}% certainty floor.`;
    }

    let changed = false;
    let previousActivity: ActivityCategory | undefined;
    let transition: ActivityTransitionRecord | undefined;

    if (this.activeActivity === null) {
      this.activeActivity = bestActivity;
      this.activeStartMs = sample.timestampMs;
    } else if (bestActivity !== this.activeActivity) {
      const activeAgg = weightsByActivity.get(this.activeActivity);
      const activeScore = activeAgg && totalWeight > 0 ? activeAgg.weightedSum / totalWeight : 0;

      if (this.candidateActivity !== bestActivity) {
        this.candidateActivity = bestActivity;
        this.candidateStartMs = sample.timestampMs;
      }

      const candidateHeldSec = (sample.timestampMs - this.candidateStartMs) / 1000;
      const strongMargin = bestScore >= activeScore + this.switchMargin || activeScore === 0;
      const enoughEvidence =
        candidateHeldSec >= this.minDurationSec ||
        (stability >= 0.65 && bestScore >= 0.72) ||
        this.samples.length <= 3;

      if (strongMargin && enoughEvidence) {
        previousActivity = this.activeActivity;
        const prevDur = Number(Math.max(0, (sample.timestampMs - this.activeStartMs) / 1000).toFixed(2));
        this.activeActivity = bestActivity;
        this.activeStartMs = this.candidateStartMs || sample.timestampMs;
        this.candidateActivity = null;
        changed = true;
        transition = {
          fromActivity: previousActivity,
          toActivity: bestActivity,
          timestamp: new Date(sample.timestampMs).toISOString(),
          videoTimestampSec: sample.videoTimestampSec,
          confidence: temporalConfidence,
          previousDurationSec: prevDur,
        };
        this.transitions.unshift(transition);
        if (this.transitions.length > 25) {
          this.transitions.length = 25;
        }
      }
    } else {
      this.candidateActivity = null;
    }

    const reportedActivity = this.activeActivity ?? bestActivity;
    const durationSec = Number(Math.max(0, (sample.timestampMs - this.activeStartMs) / 1000).toFixed(2));

    return {
      activity: reportedActivity,
      confidence: temporalConfidence,
      stability: Number(stability.toFixed(3)),
      windowSize: this.samples.length,
      durationSec,
      isUncertain,
      uncertaintyReason,
      changed,
      previousActivity,
      startTimestampMs: this.activeStartMs,
      transition,
    };
  }

  getRecentTransitions(): ActivityTransitionRecord[] {
    return [...this.transitions];
  }

  reset(): void {
    this.samples.length = 0;
    this.activeActivity = null;
    this.activeStartMs = 0;
    this.candidateActivity = null;
    this.candidateStartMs = 0;
    this.transitions.length = 0;
  }
}

/**
 * Spatial + kinematic Human-Object Interaction (HOI) evaluator.
 * Explicitly rejects naive bounding-box overlap: requires valid hand/wrist keypoints,
 * distance trends, wrist & object velocity / co-motion alignment, body orientation,
 * object confidence, and temporal consistency.
 */
export function evaluateHumanObjectInteraction(params: {
  person: DetectedPerson;
  object: DetectedObject;
  previousDurationSec: number;
  previousDistanceNorm?: number;
  previousHandPos?: { x: number; y: number };
  previousObjectPos?: { x: number; y: number };
  deltaSec: number;
  source: InferenceSource;
  timestamp: string;
  startTimestamp?: string;
  minObjectConfidence?: number;
  minInteractionConfidence?: number;
}): InteractionObservation | null {
  const {
    person,
    object,
    previousDurationSec,
    previousDistanceNorm,
    previousHandPos,
    previousObjectPos,
    deltaSec,
    source,
    timestamp,
    startTimestamp,
    minObjectConfidence = 0.45,
    minInteractionConfidence = 0.65,
  } = params;

  if (object.confidence < minObjectConfidence) {
    return null;
  }

  const objCenterX = object.bbox.x + object.bbox.w / 2;
  const objCenterY = object.bbox.y + object.bbox.h / 2;

  const handPoints = [
    ...person.leftHand,
    ...person.rightHand,
    ...person.pose.filter((k) => k.name.includes('wrist')),
  ].filter((k) => k.score >= 0.35);

  if (handPoints.length === 0) {
    return null;
  }

  // Nearest valid hand/wrist keypoint to object center
  let minDistance = Number.POSITIVE_INFINITY;
  let nearestHand = handPoints[0];
  let avgHandScore = 0;
  for (const pt of handPoints) {
    const dist = Math.hypot(pt.x - objCenterX, pt.y - objCenterY);
    if (dist < minDistance) {
      minDistance = dist;
      nearestHand = pt;
    }
    avgHandScore += pt.score;
  }
  avgHandScore /= handPoints.length;

  // Normalized object radius used to distinguish contact vs reach vs approach
  const objRadius = Math.max(0.05, Math.hypot(object.bbox.w, object.bbox.h) * 0.55);
  const contactThreshold = objRadius * 1.15;
  const reachThreshold = objRadius + 0.16;
  const approachThreshold = objRadius + 0.28;

  // Estimate wrist and object kinematic velocities
  const dt = Math.max(0.05, deltaSec);
  const handVx = previousHandPos ? (nearestHand.x - previousHandPos.x) / dt : 0;
  const handVy = previousHandPos ? (nearestHand.y - previousHandPos.y) / dt : 0;
  const wristSpeed = Math.hypot(handVx, handVy);

  const objVx =
    object.velocity?.vx ?? (previousObjectPos ? (objCenterX - previousObjectPos.x) / dt : 0);
  const objVy =
    object.velocity?.vy ?? (previousObjectPos ? (objCenterY - previousObjectPos.y) / dt : 0);
  const objectSpeed = Math.hypot(objVx, objVy);

  // Co-motion score: measures if hand and object move in the same direction at similar velocity
  let coMotionScore = 0;
  if (wristSpeed > 0.015 && objectSpeed > 0.012) {
    const dot = handVx * objVx + handVy * objVy;
    const cosSim = dot / Math.max(1e-6, wristSpeed * objectSpeed);
    const speedRatio = Math.min(wristSpeed, objectSpeed) / Math.max(wristSpeed, objectSpeed);
    coMotionScore = Math.max(0, cosSim) * speedRatio;
  }

  const distDelta =
    previousDistanceNorm !== undefined ? minDistance - previousDistanceNorm : 0;
  const isClosing = distDelta < -0.012;
  const isReceding = distDelta > 0.015;

  // Body orientation factor (person facing/leaning toward object)
  const nose = person.pose.find((k) => k.name === 'nose' && k.score >= 0.35);
  const leftShoulder = person.pose.find((k) => k.name === 'left_shoulder' && k.score >= 0.35);
  const rightShoulder = person.pose.find((k) => k.name === 'right_shoulder' && k.score >= 0.35);
  let orientationBonus = 0.04;
  if (nose && leftShoulder && rightShoulder) {
    const torsoX = (leftShoulder.x + rightShoulder.x) / 2;
    const facingDir = nose.x - torsoX;
    const objDir = objCenterX - torsoX;
    if (facingDir * objDir >= 0 || Math.abs(objDir) < 0.25) {
      orientationBonus = 0.08;
    }
  }

  // Handle releasing immediately after prior contact
  if (minDistance > reachThreshold) {
    if (previousDurationSec >= 0.8 && minDistance <= approachThreshold && isReceding) {
      return {
        id: `hoi-${person.trackId}-${object.trackId}-${timestamp}-rel`,
        timestamp,
        startTimestamp: startTimestamp ?? timestamp,
        endTimestamp: timestamp,
        personTrackId: person.trackId,
        objectTrackId: object.trackId,
        objectLabel: object.label,
        interactionType: 'releasing',
        spatialRelation: 'surface_release',
        distanceNorm: Number(minDistance.toFixed(3)),
        durationSec: Number(previousDurationSec.toFixed(2)),
        confidence: Number(Math.min(0.92, 0.58 + object.confidence * 0.2 + avgHandScore * 0.14).toFixed(3)),
        coMotionScore: Number(coMotionScore.toFixed(3)),
        wristSpeed: Number(wristSpeed.toFixed(3)),
        objectSpeed: Number(objectSpeed.toFixed(3)),
        status: 'probable',
        source,
      };
    }

    if (minDistance <= approachThreshold && isClosing) {
      const approachScore = Math.max(0, 1 - minDistance / approachThreshold);
      return {
        id: `hoi-${person.trackId}-${object.trackId}-${timestamp}-app`,
        timestamp,
        startTimestamp: startTimestamp ?? timestamp,
        endTimestamp: timestamp,
        personTrackId: person.trackId,
        objectTrackId: object.trackId,
        objectLabel: object.label,
        interactionType: 'approaching',
        spatialRelation: 'proximal_reach',
        distanceNorm: Number(minDistance.toFixed(3)),
        durationSec: Number((previousDurationSec + Math.max(0, deltaSec)).toFixed(2)),
        confidence: Number(
          Math.min(0.85, approachScore * 0.45 + object.confidence * 0.3 + avgHandScore * 0.2).toFixed(3)
        ),
        coMotionScore: 0,
        wristSpeed: Number(wristSpeed.toFixed(3)),
        objectSpeed: Number(objectSpeed.toFixed(3)),
        status: 'uncertain',
        source,
      };
    }

    return null;
  }

  const durationSec = Number((previousDurationSec + Math.max(0, deltaSec)).toFixed(2));
  const proximityScore = Math.max(0, Math.min(1, 1 - minDistance / reachThreshold));
  const confidence = Number(
    Math.min(
      0.99,
      proximityScore * 0.48 +
        object.confidence * 0.24 +
        avgHandScore * 0.18 +
        coMotionScore * 0.12 +
        orientationBonus
    ).toFixed(3)
  );

  const isContact = minDistance <= contactThreshold;
  const lowerLabel = object.label.toLowerCase();
  const isPanel = lowerLabel.includes('panel') || lowerLabel.includes('console') || lowerLabel.includes('deck');
  const isEquipment =
    lowerLabel.includes('spectrometer') ||
    lowerLabel.includes('rack') ||
    lowerLabel.includes('instrument') ||
    lowerLabel.includes('scrubber');

  let interactionType: InteractionType = 'reaching';
  let spatialRelation: InteractionObservation['spatialRelation'] = 'proximal_reach';

  if (isContact) {
    if (isPanel) {
      interactionType = 'operating_panel';
      spatialRelation = 'hand_contact';
    } else if (isEquipment && durationSec >= 1.2) {
      interactionType = 'operating_equipment';
      spatialRelation = 'aligned_grasp';
    } else if (coMotionScore >= 0.45 && objVy < -0.025 && durationSec < 1.8) {
      interactionType = 'picking_up';
      spatialRelation = 'co_motion_carry';
    } else if (coMotionScore >= 0.45 && objVy > 0.025 && durationSec >= 1.0) {
      interactionType = 'placing';
      spatialRelation = 'surface_release';
    } else if (coMotionScore >= 0.45 && objectSpeed > 0.03) {
      interactionType = 'moving';
      spatialRelation = 'co_motion_carry';
    } else if (durationSec >= 2.2) {
      interactionType = 'manipulating';
      spatialRelation = 'aligned_grasp';
    } else if (durationSec >= 0.8) {
      interactionType = 'holding';
      spatialRelation = 'hand_contact';
    } else if (durationSec >= 0.25) {
      interactionType = 'touching';
      spatialRelation = 'hand_contact';
    } else {
      interactionType = 'reaching';
      spatialRelation = 'hand_contact';
    }
  } else if (isClosing) {
    interactionType = 'reaching';
    spatialRelation = 'proximal_reach';
  }

  let status: InteractionObservation['status'] = 'uncertain';
  if (isContact && (durationSec >= 1.2 || coMotionScore >= 0.55) && confidence >= minInteractionConfidence) {
    status = 'verified';
  } else if (durationSec >= 0.5 && confidence >= Math.max(0.45, minInteractionConfidence - 0.13)) {
    status = 'probable';
  }

  return {
    id: `hoi-${person.trackId}-${object.trackId}-${timestamp}-${Math.round(durationSec * 100)}`,
    timestamp,
    startTimestamp: startTimestamp ?? timestamp,
    endTimestamp: timestamp,
    personTrackId: person.trackId,
    objectTrackId: object.trackId,
    objectLabel: object.label,
    interactionType,
    spatialRelation,
    distanceNorm: Number(minDistance.toFixed(3)),
    durationSec,
    confidence,
    coMotionScore: Number(coMotionScore.toFixed(3)),
    wristSpeed: Number(wristSpeed.toFixed(3)),
    objectSpeed: Number(objectSpeed.toFixed(3)),
    status,
    source,
  };
}

/**
 * Checks whether an observed interaction satisfies a step's requiredInteraction
 * (supports semantic equivalence across expanded HOI verbs & legacy labels).
 */
export function isInteractionCompatible(
  required: InteractionType | undefined,
  observed: InteractionType
): boolean {
  if (!required) return true;
  if (required === observed) return true;
  const equivalences: Partial<Record<InteractionType, InteractionType[]>> = {
    holding: ['holding', 'picking_up', 'moving', 'manipulating'],
    picking_up: ['picking_up', 'holding', 'moving'],
    manipulating: ['manipulating', 'operating_equipment', 'moving', 'holding'],
    operating_equipment: ['operating_equipment', 'manipulating', 'operating_panel'],
    operating_panel: ['operating_panel', 'operating_equipment', 'touching'],
    placing: ['placing', 'releasing'],
    reaching: ['reaching', 'approaching', 'touching'],
  };
  return Boolean(equivalences[required]?.includes(observed));
}

/**
 * Initialize a VerificationRunState from an ExperimentRecord.
 */
export function createVerificationRun(
  experiment: ExperimentRecord,
  source: InferenceSource,
  sessionId?: string,
  modelVersion = 'tara-rule-validator-v2'
): VerificationRunState {
  const now = new Date().toISOString();
  const sortedSteps = [...experiment.steps].sort((a, b) => a.order - b.order);

  const steps: StepVerificationState[] = sortedSteps.map((step, index) => ({
    stepId: step.id,
    order: step.order,
    title: step.title,
    expectedActivity: step.expectedActivity,
    status: index === 0 ? 'In Progress' : 'Pending',
    outcome: 'uncertain',
    startedAt: index === 0 ? now : undefined,
    elapsedSeconds: 0,
    accumulatedMatchSeconds: 0,
    gapSeconds: 0,
    repeatCount: 0,
    verificationConfidence: 0,
    interactionVerified: !step.requiredObject,
    explanation:
      index === 0
        ? `Awaiting observed activity "${step.expectedActivity}"${step.requiredObject ? ` with ${step.requiredObject}` : ''}.`
        : 'Pending completion of preceding procedure step.',
    evidence: [],
    retryCount: 0,
  }));

  return {
    id: `ver-${experiment.code}-${Date.now()}`,
    experimentId: experiment.id,
    experimentCode: experiment.code,
    experimentName: experiment.name,
    missionId: experiment.missionId,
    sessionId,
    source,
    modelVersion,
    currentStepIndex: 0,
    overallCompletionPct: 0,
    status: 'Running',
    steps,
    deviationsCount: 0,
    auditLog: [],
    startedAt: now,
    updatedAt: now,
  };
}

export interface VerificationEvaluationOutput {
  run: VerificationRunState;
  decision?: VerificationDecision;
  events: Array<{
    type:
      | 'step.started'
      | 'step.completed'
      | 'step.deviation'
      | 'step.verification_pending'
      | 'step.skipped'
      | 'experiment.completed';
    stepId: string;
    stepTitle: string;
    explanation: string;
    decision?: VerificationDecision;
    alertCategory?: AlertCategory;
    alertSeverity?: AlertSeverity;
  }>;
}

/**
 * Deterministic Experiment Sequence Validation Engine (NO LLM).
 * Evaluates multi-signal observations (temporal activity, confidence, object + HOI,
 * pose quality, duration hold, waiting periods, preconditions, gaps, repetitions,
 * out-of-order jumps, and timeouts) and emits explainable VerificationDecision records.
 */
export function evaluateVerificationStep(params: {
  experiment: ExperimentRecord;
  run: VerificationRunState;
  observedActivity: ActivityCategory;
  temporalConfidence: number;
  interactions: InteractionObservation[];
  deltaSec: number;
  timestamp: string;
  videoTimestampSec?: number;
  activityEvidence?: ActivityEvidence;
  thresholds?: Partial<ConfidenceThresholds>;
  modelVersion?: string;
}): VerificationEvaluationOutput {
  const {
    experiment,
    observedActivity,
    temporalConfidence,
    interactions,
    deltaSec,
    timestamp,
    videoTimestampSec,
    activityEvidence,
    modelVersion = params.run.modelVersion || 'tara-rule-validator-v2',
  } = params;
  const thresholds: ConfidenceThresholds = {
    ...DEFAULT_CONFIDENCE_THRESHOLDS,
    ...(params.thresholds ?? {}),
  };

  const run: VerificationRunState = {
    ...params.run,
    modelVersion,
    steps: params.run.steps.map((s) => ({
      ...s,
      evidence: s.evidence ? [...s.evidence] : [],
    })),
    auditLog: params.run.auditLog ? [...params.run.auditLog] : [],
    updatedAt: timestamp,
  };
  const events: VerificationEvaluationOutput['events'] = [];

  if (run.status === 'Completed' || run.status === 'Paused' || run.status === 'Failed') {
    return { run, events };
  }

  const sortedDefs = [...experiment.steps].sort((a, b) => a.order - b.order);
  const idx = run.currentStepIndex;
  if (idx < 0 || idx >= sortedDefs.length) {
    run.status = 'Completed';
    run.overallCompletionPct = 100;
    return { run, events };
  }

  const def = sortedDefs[idx];
  const state = run.steps[idx];

  // Check conditional step dependencies (dependsOnStepIds)
  if (def.dependsOnStepIds && def.dependsOnStepIds.length > 0) {
    const unmetDeps = def.dependsOnStepIds.filter((depId) => {
      const depState = run.steps.find((s) => s.stepId === depId);
      return !depState || depState.status !== 'Completed';
    });
    if (unmetDeps.length > 0 && def.optional) {
      state.status = 'Skipped';
      state.outcome = 'confirmed';
      state.completedAt = timestamp;
      state.videoTimestampSec = videoTimestampSec;
      state.explanation = `Conditional optional step "${def.title}" skipped because prerequisite step(s) were not completed.`;
      events.push({
        type: 'step.skipped',
        stepId: def.id,
        stepTitle: def.title,
        explanation: state.explanation,
      });
      if (idx + 1 < sortedDefs.length) {
        run.currentStepIndex = idx + 1;
        run.steps[idx + 1].status = 'In Progress';
        run.steps[idx + 1].startedAt = timestamp;
      } else {
        run.status = 'Completed';
      }
      recomputeRunCompletion(run);
      return { run, events };
    }
  }

  if (state.status === 'Awaiting Confirmation' || state.status === 'Awaiting Verification') {
    state.explanation = `Observed criteria satisfied for "${def.title}" — awaiting manual operator sign-off.`;
    return { run, events };
  }

  if (state.status === 'Pending' || state.status === 'Not Started') {
    state.status = 'In Progress';
    state.startedAt = timestamp;
  }

  state.observedActivity = observedActivity;
  state.videoTimestampSec = videoTimestampSec ?? state.videoTimestampSec;
  state.elapsedSeconds = Number((state.elapsedSeconds + deltaSec).toFixed(2));

  // Waiting period before step action is expected
  const waitingSec = def.waitingPeriodSeconds ?? 0;
  if (waitingSec > 0 && state.elapsedSeconds < waitingSec) {
    state.outcome = 'uncertain';
    state.explanation = `Waiting period active for "${def.title}" (${state.elapsedSeconds.toFixed(1)}s / ${waitingSec.toFixed(1)}s).`;
    return { run, events };
  }

  // Evaluate multi-signal evidence
  const evidence: VerificationEvidenceItem[] = [];
  const effectiveMinConf = Math.max(def.minConfidence, thresholds.stepVerification * 0.9);
  const activityMatches = observedActivity === def.expectedActivity;
  const confidenceMet = temporalConfidence >= effectiveMinConf;

  evidence.push({
    signal: 'activity',
    passed: activityMatches,
    expected: def.expectedActivity,
    observed: observedActivity,
    score: temporalConfidence,
  });

  evidence.push({
    signal: 'confidence',
    passed: confidenceMet,
    expected: `>= ${Math.round(effectiveMinConf * 100)}%`,
    observed: `${Math.round(temporalConfidence * 100)}%`,
    score: temporalConfidence,
  });

  if (activityEvidence) {
    const poseOk = activityEvidence.poseConfidence >= thresholds.pose;
    evidence.push({
      signal: 'pose_quality',
      passed: poseOk,
      expected: `>= ${Math.round(thresholds.pose * 100)}%`,
      observed: `${Math.round(activityEvidence.poseConfidence * 100)}%`,
      score: activityEvidence.poseConfidence,
    });
  }

  // Evaluate required Human-Object Interaction if specified
  let matchingInteraction: InteractionObservation | undefined;
  let interactionSatisfied = true;
  if (def.requiredObject) {
    const reqObjLower = def.requiredObject.toLowerCase();
    matchingInteraction = interactions.find((hoi) =>
      hoi.objectLabel.toLowerCase().includes(reqObjLower)
    );
    const interactionConfOk =
      Boolean(matchingInteraction) && matchingInteraction!.confidence >= thresholds.interaction * 0.85;
    const hasVerifiedObj =
      Boolean(matchingInteraction) &&
      interactionConfOk &&
      (matchingInteraction!.status === 'verified' || matchingInteraction!.status === 'probable') &&
      isInteractionCompatible(def.requiredInteraction, matchingInteraction!.interactionType);

    interactionSatisfied = hasVerifiedObj;
    state.interactionVerified = hasVerifiedObj;

    evidence.push({
      signal: 'object',
      passed: Boolean(matchingInteraction),
      expected: def.requiredObject,
      observed: matchingInteraction ? matchingInteraction.objectLabel : 'Not detected in HOI',
      score: matchingInteraction?.confidence,
    });
    evidence.push({
      signal: 'interaction',
      passed: hasVerifiedObj,
      expected: def.requiredInteraction || 'verified/probable contact',
      observed: matchingInteraction
        ? `${matchingInteraction.interactionType} (${matchingInteraction.status}, ${Math.round(matchingInteraction.confidence * 100)}%)`
        : 'None',
      score: matchingInteraction?.confidence,
    });
  } else {
    state.interactionVerified = true;
  }

  // Check if astronaut jumped ahead to a future required step (out-of-order / missing step)
  const futureMatchIndex = sortedDefs.findIndex(
    (candidate, candidateIdx) =>
      candidateIdx > idx &&
      candidate.expectedActivity === observedActivity &&
      candidate.expectedActivity !== def.expectedActivity &&
      temporalConfidence >= candidate.minConfidence
  );

  // Check for equipment mismatch (interacting with wrong object while expected object is required)
  const wrongObjectInteraction =
    def.requiredObject &&
    !matchingInteraction &&
    interactions.find(
      (hoi) =>
        hoi.status === 'verified' &&
        !hoi.objectLabel.toLowerCase().includes(def.requiredObject!.toLowerCase())
    );

  // Check repeated action on already-completed previous step
  const prevStep = idx > 0 ? sortedDefs[idx - 1] : undefined;
  const isRepeatedPreviousStep =
    Boolean(prevStep) &&
    prevStep!.expectedActivity === observedActivity &&
    prevStep!.expectedActivity !== def.expectedActivity &&
    temporalConfidence >= prevStep!.minConfidence &&
    state.accumulatedMatchSeconds === 0;

  if (activityMatches && confidenceMet && interactionSatisfied) {
    state.gapSeconds = 0;
    state.accumulatedMatchSeconds = Number((state.accumulatedMatchSeconds + deltaSec).toFixed(2));
    state.verificationConfidence = Number(
      Math.min(
        0.99,
        matchingInteraction
          ? temporalConfidence * 0.6 + matchingInteraction.confidence * 0.4
          : temporalConfidence
      ).toFixed(3)
    );

    evidence.push({
      signal: 'duration',
      passed: state.accumulatedMatchSeconds >= def.minHoldSeconds,
      expected: `>= ${def.minHoldSeconds.toFixed(1)}s`,
      observed: `${state.accumulatedMatchSeconds.toFixed(1)}s`,
    });

    if (state.accumulatedMatchSeconds >= def.minHoldSeconds) {
      if (def.requiresManualConfirmation) {
        state.status = 'Awaiting Confirmation';
        state.outcome = 'probable';
        state.explanation = `Multi-signal criteria satisfied for "${def.expectedActivity}" (${state.accumulatedMatchSeconds.toFixed(1)}s, ${Math.round(state.verificationConfidence * 100)}% conf) — awaiting authorized operator confirmation.`;
        const decision = buildDecision(experiment.id, def.id, state, evidence, timestamp, videoTimestampSec, modelVersion);
        state.evidence = evidence;
        state.lastDecision = decision;
        events.push({
          type: 'step.verification_pending',
          stepId: def.id,
          stepTitle: def.title,
          explanation: state.explanation,
          decision,
        });
      } else {
        state.status = 'Completed';
        state.outcome = 'confirmed';
        state.completedAt = timestamp;
        state.explanation = `Confirmed: "${def.expectedActivity}" sustained for ${state.accumulatedMatchSeconds.toFixed(1)}s${matchingInteraction ? ` with ${matchingInteraction.status} ${matchingInteraction.interactionType} on ${matchingInteraction.objectLabel}` : ''} (${Math.round(state.verificationConfidence * 100)}% confidence).`;
        const decision = buildDecision(experiment.id, def.id, state, evidence, timestamp, videoTimestampSec, modelVersion);
        state.evidence = evidence;
        state.lastDecision = decision;

        events.push({
          type: 'step.completed',
          stepId: def.id,
          stepTitle: def.title,
          explanation: state.explanation,
          decision,
        });

        advanceToNextStep(run, sortedDefs, idx, timestamp, experiment.code, def, events);
      }
    } else {
      state.status = 'In Progress';
      state.outcome = 'probable';
      state.explanation = `Potentially satisfied — "${observedActivity}" observed${matchingInteraction ? ` with ${matchingInteraction.objectLabel}` : ''}; awaiting temporal hold (${state.accumulatedMatchSeconds.toFixed(1)}s / ${def.minHoldSeconds.toFixed(1)}s).`;
      state.evidence = evidence;
      state.lastDecision = buildDecision(experiment.id, def.id, state, evidence, timestamp, videoTimestampSec, modelVersion);
    }
  } else if (activityMatches && !confidenceMet) {
    state.outcome = 'uncertain';
    state.verificationConfidence = temporalConfidence;
    state.explanation = `Uncertain observation: "${observedActivity}" confidence (${Math.round(temporalConfidence * 100)}%) is below step verification threshold (${Math.round(effectiveMinConf * 100)}%).`;
    state.evidence = evidence;
    state.lastDecision = buildDecision(experiment.id, def.id, state, evidence, timestamp, videoTimestampSec, modelVersion);
  } else if (activityMatches && !interactionSatisfied) {
    state.outcome = 'uncertain';
    state.verificationConfidence = Number((temporalConfidence * 0.65).toFixed(3));
    if (wrongObjectInteraction) {
      state.status = 'Deviated';
      state.outcome = 'deviated';
      run.deviationsCount += 1;
      state.explanation = `Equipment mismatch: expected interaction with "${def.requiredObject}", but verified interaction detected on "${wrongObjectInteraction.objectLabel}".`;
      const decision = buildDecision(experiment.id, def.id, state, evidence, timestamp, videoTimestampSec, modelVersion);
      state.evidence = evidence;
      state.lastDecision = decision;
      events.push({
        type: 'step.deviation',
        stepId: def.id,
        stepTitle: def.title,
        explanation: state.explanation,
        decision,
        alertCategory: 'Equipment interaction mismatch',
        alertSeverity: 'High',
      });
    } else {
      state.explanation = `Activity "${observedActivity}" detected, awaiting verified hand-object interaction with "${def.requiredObject}".`;
      state.evidence = evidence;
      state.lastDecision = buildDecision(experiment.id, def.id, state, evidence, timestamp, videoTimestampSec, modelVersion);
    }
  } else if (wrongObjectInteraction) {
    state.status = 'Deviated';
    state.outcome = 'deviated';
    run.deviationsCount += 1;
    state.explanation = `Equipment interaction mismatch: astronaut engaged "${wrongObjectInteraction.objectLabel}" instead of required "${def.requiredObject}".`;
    const decision = buildDecision(experiment.id, def.id, state, evidence, timestamp, videoTimestampSec, modelVersion);
    state.evidence = evidence;
    state.lastDecision = decision;
    events.push({
      type: 'step.deviation',
      stepId: def.id,
      stepTitle: def.title,
      explanation: state.explanation,
      decision,
      alertCategory: 'Equipment interaction mismatch',
      alertSeverity: 'High',
    });
  } else if (futureMatchIndex !== -1) {
    if (def.optional) {
      // Optional step can be cleanly skipped when astronaut proceeds to the next step
      state.status = 'Skipped';
      state.outcome = 'confirmed';
      state.completedAt = timestamp;
      state.explanation = `Optional step "${def.title}" skipped as astronaut proceeded to Step ${sortedDefs[futureMatchIndex].order}.`;
      state.evidence = evidence;
      state.lastDecision = buildDecision(experiment.id, def.id, state, evidence, timestamp, videoTimestampSec, modelVersion);
      events.push({
        type: 'step.skipped',
        stepId: def.id,
        stepTitle: def.title,
        explanation: state.explanation,
      });
      advanceToNextStep(run, sortedDefs, idx, timestamp, experiment.code, def, events);
    } else {
      state.status = 'Deviated';
      state.outcome = 'deviated';
      run.deviationsCount += 1;
      const jumpedStep = sortedDefs[futureMatchIndex];
      evidence.push({
        signal: 'sequence',
        passed: false,
        expected: `Step ${def.order}: ${def.title}`,
        observed: `Out-of-order jump to Step ${jumpedStep.order}: ${jumpedStep.title}`,
      });
      state.explanation = `Incorrect sequence: observed "${observedActivity}" (Step ${jumpedStep.order}: ${jumpedStep.title}) before completing required Step ${def.order} ("${def.title}").`;
      const decision = buildDecision(experiment.id, def.id, state, evidence, timestamp, videoTimestampSec, modelVersion);
      state.evidence = evidence;
      state.lastDecision = decision;
      events.push({
        type: 'step.deviation',
        stepId: def.id,
        stepTitle: def.title,
        explanation: state.explanation,
        decision,
        alertCategory: 'Incorrect sequence',
        alertSeverity: 'High',
      });
    }
  } else if (state.elapsedSeconds > def.maxDurationSeconds) {
    if (def.optional) {
      state.status = 'Skipped';
      state.outcome = 'uncertain';
      state.completedAt = timestamp;
      state.explanation = `Optional step "${def.title}" exceeded ${def.maxDurationSeconds}s window and was skipped.`;
      state.evidence = evidence;
      state.lastDecision = buildDecision(experiment.id, def.id, state, evidence, timestamp, videoTimestampSec, modelVersion);
      events.push({
        type: 'step.skipped',
        stepId: def.id,
        stepTitle: def.title,
        explanation: state.explanation,
      });
      advanceToNextStep(run, sortedDefs, idx, timestamp, experiment.code, def, events);
    } else {
      state.status = 'Deviated';
      state.outcome = 'deviated';
      run.deviationsCount += 1;
      state.explanation = `Experiment step timeout: "${def.title}" exceeded ${def.maxDurationSeconds}s without verified "${def.expectedActivity}".`;
      const decision = buildDecision(experiment.id, def.id, state, evidence, timestamp, videoTimestampSec, modelVersion);
      state.evidence = evidence;
      state.lastDecision = decision;
      events.push({
        type: 'step.deviation',
        stepId: def.id,
        stepTitle: def.title,
        explanation: state.explanation,
        decision,
        alertCategory: 'Experiment timeout',
        alertSeverity: 'Medium',
      });
    }
  } else {
    // Track inter-step gap / repeated action without spurious deviations
    if (state.accumulatedMatchSeconds > 0 && def.allowedGapSeconds !== undefined) {
      state.gapSeconds = Number(((state.gapSeconds ?? 0) + deltaSec).toFixed(2));
      if (state.gapSeconds > def.allowedGapSeconds) {
        state.accumulatedMatchSeconds = 0;
        state.gapSeconds = 0;
      }
    }
    if (isRepeatedPreviousStep && prevStep) {
      run.steps[idx - 1].repeatCount = (run.steps[idx - 1].repeatCount ?? 0) + 1;
      state.outcome = 'uncertain';
      state.explanation = `Repeated action from Step ${prevStep.order} ("${prevStep.expectedActivity}") observed; awaiting Step ${def.order} ("${def.expectedActivity}").`;
    } else {
      state.outcome = 'uncertain';
      state.explanation = `Expected "${def.expectedActivity}", currently observing "${observedActivity}" (${Math.round(temporalConfidence * 100)}% conf).`;
    }
    state.evidence = evidence;
    state.lastDecision = buildDecision(experiment.id, def.id, state, evidence, timestamp, videoTimestampSec, modelVersion);
  }

  recomputeRunCompletion(run);

  return { run, decision: state.lastDecision, events };
}

function buildDecision(
  experimentId: string,
  stepId: string,
  state: StepVerificationState,
  evidence: VerificationEvidenceItem[],
  timestamp: string,
  videoTimestampSec: number | undefined,
  modelVersion: string
): VerificationDecision {
  return {
    experimentId,
    stepId,
    status: state.status,
    outcome: state.outcome,
    reason: state.explanation,
    evidence,
    timestamp,
    videoTimestampSec,
    modelVersion,
  };
}

function advanceToNextStep(
  run: VerificationRunState,
  sortedDefs: ExperimentRecord['steps'],
  idx: number,
  timestamp: string,
  experimentCode: string,
  completedDef: ExperimentRecord['steps'][number],
  events: VerificationEvaluationOutput['events']
): void {
  const nextIdx = idx + 1;
  if (nextIdx < sortedDefs.length) {
    run.currentStepIndex = nextIdx;
    run.steps[nextIdx].status = 'In Progress';
    run.steps[nextIdx].startedAt = timestamp;
    run.steps[nextIdx].explanation = `Active step: awaiting "${sortedDefs[nextIdx].expectedActivity}"${sortedDefs[nextIdx].requiredObject ? ` with ${sortedDefs[nextIdx].requiredObject}` : ''}.`;
    events.push({
      type: 'step.started',
      stepId: sortedDefs[nextIdx].id,
      stepTitle: sortedDefs[nextIdx].title,
      explanation: run.steps[nextIdx].explanation,
    });
  } else {
    run.status = 'Completed';
    events.push({
      type: 'experiment.completed',
      stepId: completedDef.id,
      stepTitle: completedDef.title,
      explanation: `All ${sortedDefs.length} experiment procedure steps verified for ${experimentCode}.`,
    });
  }
}

function recomputeRunCompletion(run: VerificationRunState): void {
  const completedCount = run.steps.filter(
    (s) => s.status === 'Completed' || s.status === 'Skipped'
  ).length;
  run.overallCompletionPct =
    run.steps.length > 0 ? Math.round((completedCount / run.steps.length) * 100) : 0;

  if (run.steps.every((s) => s.status === 'Completed' || s.status === 'Skipped')) {
    run.status = 'Completed';
  } else if (run.steps.some((s) => s.status === 'Failed')) {
    run.status = 'Failed';
  } else if (run.steps.some((s) => s.status === 'Deviated')) {
    run.status = 'Deviated';
  } else if (run.status !== 'Paused') {
    run.status = 'Running';
  }
}

/**
 * Manual operator confirmation preserving original AI prediction in immutable audit log.
 */
export function confirmVerificationStep(
  run: VerificationRunState,
  stepId: string,
  operatorName: string,
  timestamp: string,
  reason = 'Operator verified physical execution visually.',
  operatorRole?: UserRole
): VerificationRunState {
  return overrideVerificationStep({
    run,
    stepId,
    newStatus: 'Completed',
    operatorName,
    operatorRole,
    reason,
    timestamp,
    action: 'manual_confirm',
  });
}

/**
 * Authorized operator override / correction with full audit trail preserving original AI prediction.
 */
export function overrideVerificationStep(params: {
  run: VerificationRunState;
  stepId: string;
  newStatus: StepVerificationStatus;
  operatorName: string;
  operatorRole?: UserRole;
  reason: string;
  timestamp: string;
  action?: OperatorAuditEntry['action'];
}): VerificationRunState {
  const {
    run,
    stepId,
    newStatus,
    operatorName,
    operatorRole,
    reason,
    timestamp,
    action = 'override_status',
  } = params;

  const next: VerificationRunState = {
    ...run,
    steps: run.steps.map((s) => ({ ...s, evidence: s.evidence ? [...s.evidence] : [] })),
    auditLog: run.auditLog ? [...run.auditLog] : [],
    updatedAt: timestamp,
  };
  const idx = next.steps.findIndex((s) => s.stepId === stepId);
  if (idx === -1) return next;

  const step = next.steps[idx];
  const originalAiStatus = step.manualOverride?.originalAiStatus ?? step.status;
  const originalAiConfidence = step.manualOverride?.originalAiConfidence ?? step.verificationConfidence;
  const originalAiActivity = step.manualOverride?.originalAiActivity ?? step.observedActivity;
  const originalAiOutcome = step.outcome;
  const originalAiExplanation = step.explanation;

  const auditEntry: OperatorAuditEntry = {
    id: `aud-${Date.now()}-${Math.floor(Math.random() * 999)}`,
    stepId: step.stepId,
    stepTitle: step.title,
    action,
    operatorName,
    operatorRole,
    reason: reason.trim() || 'Manual operator decision.',
    timestamp,
    originalAiStatus,
    originalAiOutcome,
    originalAiActivity,
    originalAiConfidence,
    originalAiExplanation,
    newStatus,
  };
  next.auditLog!.unshift(auditEntry);

  step.manualOverride = {
    operatorName,
    reason: auditEntry.reason,
    timestamp,
    originalAiStatus,
    originalAiConfidence,
    originalAiActivity,
  };
  step.status = newStatus;
  step.outcome =
    newStatus === 'Completed' || newStatus === 'Skipped'
      ? 'confirmed'
      : newStatus === 'Deviated' || newStatus === 'Failed'
        ? 'deviated'
        : 'uncertain';
  if (newStatus === 'Completed' || newStatus === 'Skipped') {
    step.completedAt = timestamp;
  }
  step.explanation = `[OPERATOR ${action === 'manual_confirm' ? 'CONFIRMED' : 'OVERRIDE'} by ${operatorName}] ${auditEntry.reason} (Preserved AI state: ${originalAiStatus}, ${Math.round(originalAiConfidence * 100)}% conf).`;
  step.evidence = [
    ...(step.evidence ?? []),
    {
      signal: 'manual_override',
      passed: newStatus === 'Completed' || newStatus === 'Skipped',
      expected: `AI status: ${originalAiStatus}`,
      observed: `Operator set ${newStatus}: ${auditEntry.reason}`,
    },
  ];

  if (
    (newStatus === 'Completed' || newStatus === 'Skipped') &&
    idx === next.currentStepIndex &&
    idx + 1 < next.steps.length
  ) {
    next.currentStepIndex = idx + 1;
    if (next.steps[idx + 1].status === 'Pending' || next.steps[idx + 1].status === 'Not Started') {
      next.steps[idx + 1].status = 'In Progress';
      next.steps[idx + 1].startedAt = timestamp;
    }
  }

  recomputeRunCompletion(next);
  return next;
}

export function pauseVerificationRun(
  run: VerificationRunState,
  operatorName: string,
  timestamp: string,
  reason = 'Verification paused by operator.'
): VerificationRunState {
  const next: VerificationRunState = {
    ...run,
    steps: run.steps.map((s) => ({ ...s })),
    auditLog: run.auditLog ? [...run.auditLog] : [],
    status: 'Paused',
    pausedAt: timestamp,
    updatedAt: timestamp,
  };
  const current = next.steps[next.currentStepIndex];
  if (current) {
    next.auditLog!.unshift({
      id: `aud-${Date.now()}-pause`,
      stepId: current.stepId,
      stepTitle: current.title,
      action: 'pause',
      operatorName,
      reason,
      timestamp,
      originalAiStatus: current.status,
      originalAiOutcome: current.outcome,
      originalAiActivity: current.observedActivity,
      originalAiConfidence: current.verificationConfidence,
      originalAiExplanation: current.explanation,
      newStatus: current.status,
    });
  }
  return next;
}

export function resumeVerificationRun(
  run: VerificationRunState,
  operatorName: string,
  timestamp: string
): VerificationRunState {
  const next: VerificationRunState = {
    ...run,
    steps: run.steps.map((s) => ({ ...s })),
    auditLog: run.auditLog ? [...run.auditLog] : [],
    pausedAt: undefined,
    updatedAt: timestamp,
  };
  recomputeRunCompletion(next);
  if (next.status === 'Paused') {
    next.status = 'Running';
  }
  const current = next.steps[next.currentStepIndex];
  if (current) {
    next.auditLog!.unshift({
      id: `aud-${Date.now()}-resume`,
      stepId: current.stepId,
      stepTitle: current.title,
      action: 'resume',
      operatorName,
      reason: 'Verification resumed by operator.',
      timestamp,
      originalAiStatus: current.status,
      originalAiOutcome: current.outcome,
      originalAiActivity: current.observedActivity,
      originalAiConfidence: current.verificationConfidence,
      originalAiExplanation: current.explanation,
      newStatus: current.status,
    });
  }
  return next;
}

export function retryVerificationStep(
  run: VerificationRunState,
  stepId: string,
  timestamp: string,
  operatorName = 'Operator'
): VerificationRunState {
  const next: VerificationRunState = {
    ...run,
    steps: run.steps.map((s) => ({ ...s })),
    auditLog: run.auditLog ? [...run.auditLog] : [],
    updatedAt: timestamp,
  };
  const idx = next.steps.findIndex((s) => s.stepId === stepId);
  if (idx === -1) return next;

  const prevStep = next.steps[idx];
  next.auditLog!.unshift({
    id: `aud-${Date.now()}-retry`,
    stepId: prevStep.stepId,
    stepTitle: prevStep.title,
    action: 'retry',
    operatorName,
    reason: `Recovery retry #${prevStep.retryCount + 1} initiated.`,
    timestamp,
    originalAiStatus: prevStep.status,
    originalAiOutcome: prevStep.outcome,
    originalAiActivity: prevStep.observedActivity,
    originalAiConfidence: prevStep.verificationConfidence,
    originalAiExplanation: prevStep.explanation,
    newStatus: 'In Progress',
  });

  next.currentStepIndex = idx;
  next.steps[idx].status = 'In Progress';
  next.steps[idx].outcome = 'uncertain';
  next.steps[idx].elapsedSeconds = 0;
  next.steps[idx].accumulatedMatchSeconds = 0;
  next.steps[idx].gapSeconds = 0;
  next.steps[idx].retryCount += 1;
  next.steps[idx].startedAt = timestamp;
  next.steps[idx].explanation = `Recovery retry #${next.steps[idx].retryCount} initiated — awaiting verified activity.`;
  next.status = 'Running';
  return next;
}

/**
 * Alert deduplication & cooldown gate to prevent repetitive alerts for the same continuous event.
 */
export class AlertDeduplicator {
  private readonly lastEmittedMs = new Map<string, number>();

  shouldEmit(key: string, nowMs: number, cooldownSeconds: number): boolean {
    const prev = this.lastEmittedMs.get(key);
    if (prev !== undefined && nowMs - prev < cooldownSeconds * 1000) {
      return false;
    }
    this.lastEmittedMs.set(key, nowMs);
    return true;
  }

  clear(): void {
    this.lastEmittedMs.clear();
  }
}

/**
 * Honest Dataset Training-Readiness Validator.
 * Refuses to mark a dataset as model-ready unless structural, sequence-annotation,
 * and class-balance criteria are genuinely satisfied.
 */
export function validateDatasetReadiness(dataset: DatasetRecord): DatasetReadinessReport {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const classCounts: Record<string, number> = {};

  for (const cls of dataset.classes) {
    classCounts[cls] = 0;
  }

  let totalAnnotations = 0;
  let totalExtractedFrames = 0;
  let unannotatedSamples = 0;
  let sequenceAnnotations = 0;

  for (const sample of dataset.samples) {
    totalExtractedFrames += sample.extractedFramesCount;
    totalAnnotations += sample.annotations.length;
    classCounts[sample.activityClass] = (classCounts[sample.activityClass] ?? 0) + 1;
    if (sample.annotations.length === 0) {
      unannotatedSamples += 1;
    }
    for (const ann of sample.annotations) {
      if (ann.endFrameIndex !== undefined && ann.endFrameIndex > ann.frameIndex) {
        sequenceAnnotations += 1;
      }
    }
  }

  if (dataset.samples.length < 3) {
    blockers.push(`Requires at least 3 video samples for train/val/test video-level split (currently ${dataset.samples.length}).`);
  }
  if (totalExtractedFrames < 30) {
    blockers.push(`Requires at least 30 extracted frames for temporal windowing (currently ${totalExtractedFrames}).`);
  }
  if (totalAnnotations < 5) {
    blockers.push(`Requires at least 5 verified sequence/frame annotations (currently ${totalAnnotations}).`);
  }
  if (unannotatedSamples > 0) {
    warnings.push(`${unannotatedSamples} sample(s) have zero sequence annotations.`);
  }
  if (totalAnnotations > 0 && sequenceAnnotations === 0) {
    warnings.push('No multi-frame start/end sequence ranges annotated yet; add start/end frame intervals for TCN training.');
  }

  const emptyClasses = dataset.classes.filter((cls) => (classCounts[cls] ?? 0) === 0);
  if (emptyClasses.length > 0) {
    blockers.push(
      `Declared activity classes missing samples: ${emptyClasses.slice(0, 3).join(', ')}${emptyClasses.length > 3 ? ` (+${emptyClasses.length - 3} more)` : ''}.`
    );
  }

  const nonZeroCounts = Object.values(classCounts).filter((n) => n > 0);
  if (nonZeroCounts.length >= 2) {
    const maxC = Math.max(...nonZeroCounts);
    const minC = Math.min(...nonZeroCounts);
    if (maxC / Math.max(1, minC) > 3) {
      warnings.push(`Class imbalance detected (${maxC}:${minC} ratio across active classes).`);
    }
  }

  const checksPassed =
    (dataset.samples.length >= 3 ? 25 : Math.round((dataset.samples.length / 3) * 25)) +
    (totalExtractedFrames >= 30 ? 25 : Math.round((totalExtractedFrames / 30) * 25)) +
    (totalAnnotations >= 5 ? 25 : Math.round((totalAnnotations / 5) * 25)) +
    (emptyClasses.length === 0 && dataset.classes.length > 0 ? 25 : 0);

  return {
    isReady: blockers.length === 0,
    scorePct: Math.min(100, checksPassed),
    totalSamples: dataset.samples.length,
    totalAnnotations,
    totalExtractedFrames,
    classCounts,
    blockers,
    warnings,
  };
}
