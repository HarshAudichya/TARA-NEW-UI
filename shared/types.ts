export type UserRole = 'Administrator' | 'Mission Operator' | 'Researcher' | 'Viewer';

export interface UserRecord {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  callsign: string;
  active: boolean;
  createdAt: string;
  lastLoginAt?: string;
}

export type PublicUser = Omit<UserRecord, 'passwordHash'>;

export type InferenceSource = 'fastapi' | 'client-cv' | 'demo';

export type LegacyActivityCategory =
  | 'Stand'
  | 'Raise Both Hands'
  | 'Hands Together'
  | 'Raise Right Hand'
  | 'Sit'
  | 'Raise Left Hand'
  | 'Pick Up Phone'
  | 'Hold Phone'
  | 'Raise Phone'
  | 'Bring Phone Near Face'
  | 'Put Phone Down'
  | 'Pick Up Pen'
  | 'Hold Pen'
  | 'Move Pen'
  | 'Write With Pen'
  | 'Put Pen Down'
  | 'Approach Chair'
  | 'Move Toward Chair'
  | 'Stand Near Chair'
  | 'Sit On Chair'
  | 'Stand From Chair'
  | 'Approach Box'
  | 'Touch Box'
  | 'Pick Up Box'
  | 'Hold Box'
  | 'Move Box'
  | 'Put Box Down'
  | 'Pick Up Bottle'
  | 'Hold Bottle'
  | 'Raise Bottle'
  | 'Move Bottle'
  | 'Put Bottle Down'
  | 'Pick Up Book'
  | 'Hold Book'
  | 'Move Book'
  | 'Put Book Down'
  | 'Approach Outer Box'
  | 'Open Outer Box'
  | 'Extract Red Box'
  | 'Place Red Box on Rack'
  | 'Extract Yellow Box'
  | 'Place Yellow Box on Rack'
  | 'Close Outer Box'
  | 'Unknown';

export type ActivityCategory =
  | 'Standing'
  | 'Walking'
  | 'Sitting'
  | 'Reaching'
  | 'Bending'
  | 'Turning'
  | 'Manipulating equipment'
  | 'Picking up an object'
  | 'Placing an object'
  | 'Operating experimental equipment'
  | 'Interacting with a control panel'
  | 'Handling scientific instruments'
  | 'Idle / Stationary'
  | 'Uncertain'
  | LegacyActivityCategory;

export const DEFAULT_ACTIVITY_CATEGORIES: ActivityCategory[] = [
  'Standing',
  'Walking',
  'Sitting',
  'Reaching',
  'Bending',
  'Turning',
  'Manipulating equipment',
  'Picking up an object',
  'Placing an object',
  'Operating experimental equipment',
  'Interacting with a control panel',
  'Handling scientific instruments',
];

export type InteractionType =
  | 'approaching'
  | 'reaching'
  | 'touching'
  | 'picking_up'
  | 'holding'
  | 'moving'
  | 'placing'
  | 'operating_equipment'
  | 'releasing'
  | 'manipulating'
  | 'operating_panel';

export const INTERACTION_TYPES_LIST: InteractionType[] = [
  'approaching',
  'reaching',
  'touching',
  'picking_up',
  'holding',
  'moving',
  'placing',
  'operating_equipment',
  'releasing',
  'manipulating',
  'operating_panel',
];

export interface ConfidenceThresholds {
  person: number;
  object: number;
  pose: number;
  activity: number;
  interaction: number;
  stepVerification: number;
}

export const DEFAULT_CONFIDENCE_THRESHOLDS: ConfidenceThresholds = {
  person: 0.55,
  object: 0.5,
  pose: 0.45,
  activity: 0.72,
  interaction: 0.65,
  stepVerification: 0.72,
};

export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Keypoint2D {
  name: string;
  x: number;
  y: number;
  score: number;
}

export interface DetectedPerson {
  trackId: string;
  label: string;
  bbox: NormalizedBox;
  confidence: number;
  pose: Keypoint2D[];
  leftHand: Keypoint2D[];
  rightHand: Keypoint2D[];
  velocity?: { vx: number; vy: number };
}

export interface DetectedObject {
  trackId: string;
  label: string;
  category: string;
  bbox: NormalizedBox;
  confidence: number;
  velocity?: { vx: number; vy: number };
}

export interface InteractionObservation {
  id: string;
  timestamp: string;
  startTimestamp?: string;
  endTimestamp?: string;
  personTrackId: string;
  objectTrackId: string;
  objectLabel: string;
  interactionType: InteractionType;
  spatialRelation:
    | 'proximal_reach'
    | 'hand_contact'
    | 'aligned_grasp'
    | 'co_motion_carry'
    | 'surface_release';
  distanceNorm: number;
  durationSec: number;
  confidence: number;
  coMotionScore?: number;
  wristSpeed?: number;
  objectSpeed?: number;
  status: 'verified' | 'probable' | 'uncertain';
  source: InferenceSource;
}

export interface ActivityEvidence {
  poseConfidence: number;
  objectConfidence: number;
  interactionConfidence: number;
  temporalStability?: number;
  keypointVisibilityRatio?: number;
}

export interface ActivityTransitionRecord {
  fromActivity: ActivityCategory;
  toActivity: ActivityCategory;
  timestamp: string;
  videoTimestampSec?: number;
  confidence: number;
  previousDurationSec: number;
}

export interface FrameInferenceResult {
  cameraId: string;
  timestamp: string;
  videoTimestampSec?: number;
  source: InferenceSource;
  modelVersion?: string;
  modelTrained?: boolean;
  fps: number;
  latencyMs: number;
  persons: DetectedPerson[];
  objects: DetectedObject[];
  interactions: InteractionObservation[];
  rawActivity: ActivityCategory;
  rawConfidence: number;
  temporalActivity: ActivityCategory;
  temporalConfidence: number;
  temporalStability: number;
  activityDurationSec?: number;
  isUncertain?: boolean;
  uncertaintyReason?: string;
  evidence?: ActivityEvidence;
  recentTransitions?: ActivityTransitionRecord[];
  sceneNote?: string;
  legacyLandmarks?: Array<{ x: number; y: number; visibility: number }>;
  legacyDetections?: Array<{
    class: string;
    bbox: [number, number, number, number];
    confidence: number;
    engine?: string;
  }>;
}

export interface ActivityEventRecord {
  id: string;
  timestamp: string;
  startTimestamp?: string;
  endTimestamp?: string;
  videoTimestampSec?: number;
  missionId: string;
  experimentId?: string;
  cameraId: string;
  astronautTrackId: string;
  activity: ActivityCategory;
  confidence: number;
  durationSec: number;
  interactionSummary?: string;
  evidence?: ActivityEvidence;
  modelVersion?: string;
  isUncertain?: boolean;
  uncertaintyReason?: string;
  source: InferenceSource;
  summary: string;
}

export interface ExperimentStepDefinition {
  id: string;
  order: number;
  title: string;
  description: string;
  expectedActivity: ActivityCategory;
  requiredObject?: string;
  requiredInteraction?: InteractionType;
  required: boolean;
  optional: boolean;
  minConfidence: number;
  minHoldSeconds: number;
  maxDurationSeconds: number;
  waitingPeriodSeconds?: number;
  allowedGapSeconds?: number;
  allowRepeat?: boolean;
  dependsOnStepIds?: string[];
  requiresManualConfirmation?: boolean;
  recoveryInstruction?: string;
}

export interface ExperimentRecord {
  id: string;
  code: string;
  name: string;
  description: string;
  missionId: string;
  expectedDurationMinutes: number;
  assignedCameraId: string;
  requiredEquipment: string[];
  completionCriteria: string;
  steps: ExperimentStepDefinition[];
  status: 'Draft' | 'Scheduled' | 'Active' | 'Completed' | 'Aborted';
  legacyGroupName?: string;
  createdAt: string;
  updatedAt: string;
}

export type StepVerificationStatus =
  | 'Not Started'
  | 'Pending'
  | 'In Progress'
  | 'Awaiting Verification'
  | 'Awaiting Confirmation'
  | 'Completed'
  | 'Failed'
  | 'Deviated'
  | 'Skipped';

export type VerificationOutcome = 'confirmed' | 'probable' | 'uncertain' | 'deviated';

export interface VerificationEvidenceItem {
  signal:
    | 'activity'
    | 'confidence'
    | 'object'
    | 'interaction'
    | 'duration'
    | 'sequence'
    | 'precondition'
    | 'pose_quality'
    | 'manual_override';
  passed: boolean;
  expected: string;
  observed: string;
  score?: number;
}

export interface VerificationDecision {
  experimentId: string;
  stepId: string;
  status: StepVerificationStatus;
  outcome: VerificationOutcome;
  reason: string;
  evidence: VerificationEvidenceItem[];
  timestamp: string;
  videoTimestampSec?: number;
  modelVersion: string;
}

export interface OperatorAuditEntry {
  id: string;
  stepId: string;
  stepTitle: string;
  action: 'manual_confirm' | 'override_status' | 'retry' | 'pause' | 'resume' | 'restart' | 'skip';
  operatorName: string;
  operatorRole?: UserRole;
  reason: string;
  timestamp: string;
  originalAiStatus: StepVerificationStatus;
  originalAiOutcome: VerificationOutcome;
  originalAiActivity?: ActivityCategory;
  originalAiConfidence: number;
  originalAiExplanation: string;
  newStatus: StepVerificationStatus;
}

export interface StepVerificationState {
  stepId: string;
  order: number;
  title: string;
  expectedActivity: ActivityCategory;
  status: StepVerificationStatus;
  outcome: VerificationOutcome;
  startedAt?: string;
  completedAt?: string;
  videoTimestampSec?: number;
  elapsedSeconds: number;
  accumulatedMatchSeconds: number;
  gapSeconds?: number;
  repeatCount?: number;
  observedActivity?: ActivityCategory;
  verificationConfidence: number;
  interactionVerified: boolean;
  explanation: string;
  evidence?: VerificationEvidenceItem[];
  lastDecision?: VerificationDecision;
  manualOverride?: {
    operatorName: string;
    reason: string;
    timestamp: string;
    originalAiStatus: StepVerificationStatus;
    originalAiConfidence: number;
    originalAiActivity?: ActivityCategory;
  };
  retryCount: number;
}

export interface VerificationRunState {
  id: string;
  experimentId: string;
  experimentCode: string;
  experimentName: string;
  missionId: string;
  sessionId?: string;
  source: InferenceSource;
  modelVersion?: string;
  currentStepIndex: number;
  overallCompletionPct: number;
  status: 'Not Started' | 'Running' | 'Paused' | 'Completed' | 'Deviated' | 'Failed';
  steps: StepVerificationState[];
  deviationsCount: number;
  auditLog?: OperatorAuditEntry[];
  startedAt: string;
  pausedAt?: string;
  updatedAt: string;
}

export type AlertSeverity = 'Informational' | 'Low' | 'Medium' | 'High' | 'Critical';

export type AlertCategory =
  | 'Missing step'
  | 'Incorrect sequence'
  | 'Unexpected activity'
  | 'Equipment interaction mismatch'
  | 'Experiment timeout'
  | 'Low-confidence recognition'
  | 'System / camera fault';

export interface AlertNote {
  id: string;
  authorName: string;
  authorRole: UserRole;
  text: string;
  createdAt: string;
}

export interface AlertRecord {
  id: string;
  alertCode: string;
  timestamp: string;
  missionId: string;
  experimentId?: string;
  recordingId?: string;
  videoTimestampSec?: number;
  astronautTrackId?: string;
  category: AlertCategory;
  severity: AlertSeverity;
  title: string;
  description: string;
  evidence: string;
  status: 'Open' | 'Acknowledged' | 'Resolved';
  source: InferenceSource;
  acknowledgedBy?: string;
  acknowledgedAt?: string;
  resolvedBy?: string;
  resolvedAt?: string;
  notes: AlertNote[];
}

export interface CameraRecord {
  id: string;
  name: string;
  moduleLocation: string;
  sourceType: 'webcam' | 'stream' | 'upload' | 'demo';
  streamUrl?: string;
  resolution: string;
  targetFps: number;
  status: 'Online' | 'Offline' | 'Degraded' | 'Demo';
  lastHeartbeatAt: string;
}

export interface MissionRecord {
  id: string;
  code: string;
  name: string;
  stationModule: string;
  orbitAltitudeKm: number;
  inclinationDeg: number;
  status: 'Active' | 'Standby' | 'Completed';
  activeAstronauts: string[];
  activeExperimentId?: string;
  startedAt: string;
}

export interface RecordingMarker {
  timestampSec: number;
  type: 'activity' | 'alert' | 'verification';
  label: string;
  severity?: AlertSeverity;
  confidence?: number;
  details: string;
}

export interface RecordingRecord {
  id: string;
  title: string;
  filename: string;
  url: string;
  missionId: string;
  experimentId?: string;
  cameraId: string;
  durationSec: number;
  sizeBytes: number;
  mimeType: string;
  source: InferenceSource;
  uploadedBy: string;
  createdAt: string;
  markers: RecordingMarker[];
  hasDetectionOverlays: boolean;
}

export interface DatasetAnnotation {
  id: string;
  frameIndex: number;
  endFrameIndex?: number;
  timestampSec: number;
  endTimestampSec?: number;
  activityClass: ActivityCategory;
  objectLabel?: string;
  interactionType?: InteractionType;
  notes?: string;
  annotatedBy: string;
  verified: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface DatasetSample {
  id: string;
  filename: string;
  sessionId?: string;
  url?: string;
  sizeBytes: number;
  extractedFramesCount: number;
  durationSec: number;
  activityClass: ActivityCategory;
  split?: 'train' | 'validation' | 'test' | 'unassigned';
  annotations: DatasetAnnotation[];
  uploadedAt: string;
}

export interface DatasetRecord {
  id: string;
  name: string;
  description: string;
  version: string;
  stage: 'Raw Footage' | 'Extracted Frames' | 'Annotated' | 'Model-Ready';
  classes: ActivityCategory[];
  samples: DatasetSample[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetReadinessReport {
  isReady: boolean;
  scorePct: number;
  totalSamples: number;
  totalAnnotations: number;
  totalExtractedFrames: number;
  classCounts: Record<string, number>;
  blockers: string[];
  warnings: string[];
}

export interface ModelDescriptorInfo {
  modelId: string;
  name: string;
  architecture: 'tcn' | 'stgcn' | 'lstm' | 'heuristic_baseline' | 'detector' | 'pose';
  version: string;
  trained: boolean;
  loaded: boolean;
  windowFrames?: number;
  notes: string;
}

export interface SystemConfig {
  aiServiceUrl: string;
  inferenceResolution: '640x360' | '960x540' | '1280x720';
  targetFps: number;
  temporalWindowFrames: number;
  minActivityConfidence: number;
  thresholds: ConfidenceThresholds;
  alertCooldownSeconds: number;
  enableBrowserNotifications: boolean;
  enableVoiceAlerts: boolean;
  activeModelId: string;
  activityCategories: ActivityCategory[];
}

export interface SystemHealthStatus {
  backend: 'Operational' | 'Degraded';
  database: {
    mode: 'MongoDB' | 'Embedded JSON Store';
    status: 'Connected' | 'Disconnected';
  };
  aiService: {
    url: string;
    status: 'Online' | 'Offline (Fallback/Demo Available)';
    activeModel: string;
    modelTrained?: boolean;
    lastCheckedAt: string;
  };
  activeCameras: number;
  activeStreams: number;
  processingFps: number;
  inferenceLatencyMs: number;
  uptimeSec: number;
}
