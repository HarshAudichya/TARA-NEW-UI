import mongoose, { Schema } from 'mongoose';

/**
 * Production MongoDB / Mongoose Schemas for TARA.
 * Stores structured metadata, temporal activity events, HOI records,
 * explainable verification states, and operator override audit logs.
 * NEVER stores raw video frames or raw video binaries in MongoDB.
 */

const UserSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, index: true },
    passwordHash: { type: String, required: true },
    role: {
      type: String,
      enum: ['Administrator', 'Mission Operator', 'Researcher', 'Viewer'],
      default: 'Mission Operator',
    },
    callsign: { type: String, required: true },
    active: { type: Boolean, default: true },
    lastLoginAt: { type: Date },
  },
  { timestamps: true }
);

const MissionSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    code: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    stationModule: { type: String, required: true },
    orbitAltitudeKm: { type: Number, default: 405 },
    inclinationDeg: { type: Number, default: 51.6 },
    status: { type: String, enum: ['Active', 'Standby', 'Completed'], default: 'Active' },
    activeAstronauts: [{ type: String }],
    activeExperimentId: { type: String },
    startedAt: { type: String },
  },
  { timestamps: true }
);

const ExperimentStepSubSchema = new Schema(
  {
    id: { type: String, required: true },
    order: { type: Number, required: true },
    title: { type: String, required: true },
    description: { type: String, required: true },
    expectedActivity: { type: String, required: true },
    requiredObject: { type: String },
    requiredInteraction: { type: String },
    required: { type: Boolean, default: true },
    optional: { type: Boolean, default: false },
    minConfidence: { type: Number, default: 0.72 },
    minHoldSeconds: { type: Number, default: 2 },
    maxDurationSeconds: { type: Number, default: 60 },
    waitingPeriodSeconds: { type: Number, default: 0 },
    allowedGapSeconds: { type: Number },
    allowRepeat: { type: Boolean, default: false },
    dependsOnStepIds: [{ type: String }],
    requiresManualConfirmation: { type: Boolean, default: false },
    recoveryInstruction: { type: String },
  },
  { _id: false }
);

const ExperimentSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    code: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    description: { type: String, required: true },
    missionId: { type: String, required: true, index: true },
    expectedDurationMinutes: { type: Number, default: 15 },
    assignedCameraId: { type: String, required: true },
    requiredEquipment: [{ type: String }],
    completionCriteria: { type: String },
    steps: [ExperimentStepSubSchema],
    status: {
      type: String,
      enum: ['Draft', 'Scheduled', 'Active', 'Completed', 'Aborted'],
      default: 'Scheduled',
    },
  },
  { timestamps: true }
);

const CameraSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true },
    moduleLocation: { type: String, required: true },
    sourceType: { type: String, enum: ['webcam', 'stream', 'upload', 'demo'], default: 'webcam' },
    streamUrl: { type: String },
    resolution: { type: String, default: '1280x720' },
    targetFps: { type: Number, default: 15 },
    status: { type: String, enum: ['Online', 'Offline', 'Degraded', 'Demo'], default: 'Offline' },
    lastHeartbeatAt: { type: String },
  },
  { timestamps: true }
);

const ActivityEventSchema = new Schema(
  {
    id: { type: String, required: true, unique: true },
    timestamp: { type: String, required: true, index: true },
    startTimestamp: { type: String },
    endTimestamp: { type: String },
    videoTimestampSec: { type: Number },
    missionId: { type: String, required: true, index: true },
    experimentId: { type: String, index: true },
    cameraId: { type: String, required: true },
    astronautTrackId: { type: String, required: true },
    activity: { type: String, required: true, index: true },
    confidence: { type: Number, required: true },
    durationSec: { type: Number, default: 1 },
    interactionSummary: { type: String },
    evidence: {
      poseConfidence: Number,
      objectConfidence: Number,
      interactionConfidence: Number,
      temporalStability: Number,
      keypointVisibilityRatio: Number,
    },
    modelVersion: { type: String },
    isUncertain: { type: Boolean, default: false },
    uncertaintyReason: { type: String },
    source: { type: String, enum: ['fastapi', 'client-cv', 'demo'], required: true },
    summary: { type: String, required: true },
  },
  { timestamps: true }
);
ActivityEventSchema.index({ missionId: 1, timestamp: -1 });

const VerificationRunSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    experimentId: { type: String, required: true, index: true },
    experimentCode: { type: String, required: true },
    experimentName: { type: String, required: true },
    missionId: { type: String, required: true, index: true },
    source: { type: String, enum: ['fastapi', 'client-cv', 'demo'], required: true },
    modelVersion: { type: String },
    currentStepIndex: { type: Number, default: 0 },
    overallCompletionPct: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['Not Started', 'Running', 'Paused', 'Completed', 'Deviated', 'Failed'],
      default: 'Running',
    },
    deviationsCount: { type: Number, default: 0 },
    steps: [{ type: Schema.Types.Mixed }],
    auditLog: [{ type: Schema.Types.Mixed }],
    startedAt: { type: String },
    pausedAt: { type: String },
    updatedAt: { type: String },
  },
  { timestamps: true }
);

const AlertSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    alertCode: { type: String, required: true },
    timestamp: { type: String, required: true, index: true },
    missionId: { type: String, required: true, index: true },
    experimentId: { type: String, index: true },
    recordingId: { type: String },
    videoTimestampSec: { type: Number },
    astronautTrackId: { type: String },
    category: { type: String, required: true, index: true },
    severity: {
      type: String,
      enum: ['Informational', 'Low', 'Medium', 'High', 'Critical'],
      required: true,
      index: true,
    },
    title: { type: String, required: true },
    description: { type: String, required: true },
    evidence: { type: String, required: true },
    status: { type: String, enum: ['Open', 'Acknowledged', 'Resolved'], default: 'Open', index: true },
    source: { type: String, enum: ['fastapi', 'client-cv', 'demo'], required: true },
    acknowledgedBy: { type: String },
    acknowledgedAt: { type: String },
    resolvedBy: { type: String },
    resolvedAt: { type: String },
    notes: [
      {
        id: String,
        authorName: String,
        authorRole: String,
        text: String,
        createdAt: String,
      },
    ],
  },
  { timestamps: true }
);
AlertSchema.index({ severity: 1, status: 1, timestamp: -1 });

const RecordingSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    title: { type: String, required: true },
    filename: { type: String, required: true },
    url: { type: String, required: true },
    missionId: { type: String, required: true, index: true },
    experimentId: { type: String },
    cameraId: { type: String, required: true },
    durationSec: { type: Number, default: 0 },
    sizeBytes: { type: Number, default: 0 },
    mimeType: { type: String, default: 'video/mp4' },
    source: { type: String, enum: ['fastapi', 'client-cv', 'demo'], required: true },
    uploadedBy: { type: String, required: true },
    markers: [{ type: Schema.Types.Mixed }],
    hasDetectionOverlays: { type: Boolean, default: true },
  },
  { timestamps: true }
);

const DatasetSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true },
    description: { type: String },
    version: { type: String, default: '1.0.0' },
    stage: {
      type: String,
      enum: ['Raw Footage', 'Extracted Frames', 'Annotated', 'Model-Ready'],
      default: 'Raw Footage',
    },
    classes: [{ type: String }],
    samples: [{ type: Schema.Types.Mixed }],
    createdBy: { type: String, required: true },
  },
  { timestamps: true }
);

export const UserModel = mongoose.models.User || mongoose.model('User', UserSchema);
export const MissionModel = mongoose.models.Mission || mongoose.model('Mission', MissionSchema);
export const ExperimentModel = mongoose.models.Experiment || mongoose.model('Experiment', ExperimentSchema);
export const CameraModel = mongoose.models.Camera || mongoose.model('Camera', CameraSchema);
export const ActivityEventModel = mongoose.models.ActivityEvent || mongoose.model('ActivityEvent', ActivityEventSchema);
export const VerificationRunModel = mongoose.models.VerificationRun || mongoose.model('VerificationRun', VerificationRunSchema);
export const AlertModel = mongoose.models.Alert || mongoose.model('Alert', AlertSchema);
export const RecordingModel = mongoose.models.Recording || mongoose.model('Recording', RecordingSchema);
export const DatasetModel = mongoose.models.Dataset || mongoose.model('Dataset', DatasetSchema);
