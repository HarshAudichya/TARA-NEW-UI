import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import {
  DEFAULT_ACTIVITY_CATEGORIES,
  DEFAULT_CONFIDENCE_THRESHOLDS,
  type ActivityEventRecord,
  type AlertRecord,
  type CameraRecord,
  type DatasetRecord,
  type ExperimentRecord,
  type InteractionObservation,
  type MissionRecord,
  type RecordingRecord,
  type SystemConfig,
  type UserRecord,
  type VerificationRunState,
} from '../../../shared/types';
import { createVerificationRun } from '../../../shared/verificationEngine';
import { buildLegacyExperimentRecords } from '../../../shared/legacyTaraEngine';

export interface TaraDatabaseState {
  adminClaimed: boolean;
  users: UserRecord[];
  missions: MissionRecord[];
  experiments: ExperimentRecord[];
  cameras: CameraRecord[];
  activityEvents: ActivityEventRecord[];
  interactionEvents: InteractionObservation[];
  verificationRuns: VerificationRunState[];
  alerts: AlertRecord[];
  recordings: RecordingRecord[];
  datasets: DatasetRecord[];
  config: SystemConfig;
  metrics: {
    fpsHistory: Array<{ timestamp: string; fps: number; latencyMs: number }>;
    processingFailures: number;
  };
}

const DATA_DIR = process.env.VERCEL
  ? path.join('/tmp', 'tara-data')
  : path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'tara-db.json');

function ensureLegacyExperimentsSeeded(state: TaraDatabaseState): boolean {
  const missionId = state.missions[0]?.id || 'mis-bas-01';
  const legacyExps = buildLegacyExperimentRecords(missionId);
  let mutated = false;

  for (const legacyExp of legacyExps) {
    if (!state.experiments.some((e) => e.id === legacyExp.id)) {
      state.experiments.push(legacyExp);
      mutated = true;
    }
    if (!state.verificationRuns.some((r) => r.experimentId === legacyExp.id)) {
      state.verificationRuns.push(
        createVerificationRun(legacyExp, 'demo', undefined, state.config.activeModelId)
      );
      mutated = true;
    }
  }
  return mutated;
}

function createInitialSeedState(): TaraDatabaseState {
  const now = new Date().toISOString();
  const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const threeMinAgo = new Date(Date.now() - 3 * 60 * 1000).toISOString();
  const oneMinAgo = new Date(Date.now() - 60 * 1000).toISOString();

  const mission1: MissionRecord = {
    id: 'mis-bas-01',
    code: 'BAS-EXP-01',
    name: 'Bharatiya Antariksh Station — Microgravity Lab Operations',
    stationModule: 'BAS Core Research Module (CRM-01)',
    orbitAltitudeKm: 408.4,
    inclinationDeg: 51.64,
    status: 'Active',
    activeAstronauts: ['AST-01 (Gaganyatri A. Sharma)', 'AST-02 (Gaganyatri V. Nair)'],
    activeExperimentId: 'exp-bas-01',
    startedAt: new Date(Date.now() - 4 * 3600 * 1000).toISOString(),
  };

  const mission2: MissionRecord = {
    id: 'mis-bas-02',
    code: 'BAS-ECLSS-04',
    name: 'Environmental Control & Life Support Calibration',
    stationModule: 'BAS Service Habitat (SHM-02)',
    orbitAltitudeKm: 408.4,
    inclinationDeg: 51.64,
    status: 'Standby',
    activeAstronauts: ['AST-02 (Gaganyatri V. Nair)'],
    activeExperimentId: 'exp-bas-03',
    startedAt: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
  };

  const experiments: ExperimentRecord[] = [
    {
      id: 'exp-bas-01',
      code: 'EXP-BAS-01',
      name: 'Bottle Handling Experiment',
      description:
        'Standardized microgravity fluid container handling verification protocol assessing approach, grasp stability, instrument manipulation, and secure stowage.',
      missionId: mission1.id,
      expectedDurationMinutes: 12,
      assignedCameraId: 'cam-crm-01',
      requiredEquipment: ['Bottle_01', 'Workstation_Deck', 'Status_Console'],
      completionCriteria:
        'All 5 steps verified with >= 72% temporal confidence and confirmed Bottle_01 hand-object interaction.',
      status: 'Active',
      createdAt: fiveMinAgo,
      updatedAt: now,
      steps: [
        {
          id: 'step-b1',
          order: 1,
          title: 'Approach Workstation',
          description: 'Astronaut approaches the experimental workstation deck in CRM-01.',
          expectedActivity: 'Walking',
          required: true,
          optional: false,
          minConfidence: 0.7,
          minHoldSeconds: 2.0,
          maxDurationSeconds: 45,
        },
        {
          id: 'step-b2',
          order: 2,
          title: 'Identify & Pick Up Bottle',
          description: 'Astronaut identifies Bottle_01 and executes a stabilized grasp.',
          expectedActivity: 'Picking up an object',
          requiredObject: 'Bottle_01',
          requiredInteraction: 'holding',
          required: true,
          optional: false,
          minConfidence: 0.74,
          minHoldSeconds: 2.5,
          maxDurationSeconds: 45,
        },
        {
          id: 'step-b3',
          order: 3,
          title: 'Manipulate Fluid Container',
          description: 'Astronaut tilts and inspects fluid meniscus behavior inside Bottle_01.',
          expectedActivity: 'Manipulating equipment',
          requiredObject: 'Bottle_01',
          requiredInteraction: 'manipulating',
          required: true,
          optional: false,
          minConfidence: 0.74,
          minHoldSeconds: 3.0,
          maxDurationSeconds: 60,
        },
        {
          id: 'step-b4',
          order: 4,
          title: 'Place Bottle at Designated Position',
          description: 'Astronaut returns Bottle_01 onto the magnetic retention dock.',
          expectedActivity: 'Placing an object',
          requiredObject: 'Bottle_01',
          requiredInteraction: 'placing',
          required: true,
          optional: false,
          minConfidence: 0.72,
          minHoldSeconds: 2.0,
          maxDurationSeconds: 45,
        },
        {
          id: 'step-b5',
          order: 5,
          title: 'Confirm Protocol Completion',
          description: 'Astronaut logs completion on the workstation control panel.',
          expectedActivity: 'Interacting with a control panel',
          requiredObject: 'Status_Console',
          requiredInteraction: 'operating_panel',
          required: true,
          optional: false,
          minConfidence: 0.72,
          minHoldSeconds: 1.5,
          maxDurationSeconds: 45,
          requiresManualConfirmation: true,
        },
      ],
    },
    {
      id: 'exp-bas-02',
      code: 'EXP-BAS-02',
      name: 'Microgravity Capillary Assay',
      description:
        'Optical spectrometer calibration and capillary tube transfer under zero-g conditions.',
      missionId: mission1.id,
      expectedDurationMinutes: 20,
      assignedCameraId: 'cam-crm-02',
      requiredEquipment: ['Spectrometer_Unit', 'Capillary_Rack', 'Pipette_02'],
      completionCriteria: 'Instrument handling verified across spectrometer deck with zero sequence skips.',
      status: 'Scheduled',
      createdAt: fiveMinAgo,
      updatedAt: fiveMinAgo,
      steps: [
        {
          id: 'step-c1',
          order: 1,
          title: 'Position at Optical Bench',
          description: 'Astronaut stabilizes at the CRM-01 optical bench.',
          expectedActivity: 'Standing',
          required: true,
          optional: false,
          minConfidence: 0.7,
          minHoldSeconds: 2.0,
          maxDurationSeconds: 40,
        },
        {
          id: 'step-c2',
          order: 2,
          title: 'Handle Capillary Instrument',
          description: 'Astronaut retrieves and aligns Pipette_02 over the capillary rack.',
          expectedActivity: 'Handling scientific instruments',
          requiredObject: 'Pipette_02',
          required: true,
          optional: false,
          minConfidence: 0.75,
          minHoldSeconds: 3.0,
          maxDurationSeconds: 60,
        },
        {
          id: 'step-c3',
          order: 3,
          title: 'Operate Spectrometer Unit',
          description: 'Astronaut initiates optical scan on Spectrometer_Unit.',
          expectedActivity: 'Operating experimental equipment',
          requiredObject: 'Spectrometer_Unit',
          required: true,
          optional: false,
          minConfidence: 0.75,
          minHoldSeconds: 3.0,
          maxDurationSeconds: 60,
        },
      ],
    },
    {
      id: 'exp-bas-03',
      code: 'EXP-BAS-03',
      name: 'ECLSS CO2 Scrubber Cartridge Check',
      description:
        'Routine inspection and pressure-panel readout on Service Habitat life-support rack.',
      missionId: mission2.id,
      expectedDurationMinutes: 15,
      assignedCameraId: 'cam-shm-01',
      requiredEquipment: ['Scrubber_Rack', 'ECLSS_Panel'],
      completionCriteria: 'Panel telemetry check and cartridge lock verification.',
      status: 'Scheduled',
      createdAt: fiveMinAgo,
      updatedAt: fiveMinAgo,
      steps: [
        {
          id: 'step-e1',
          order: 1,
          title: 'Reach Cartridge Latch',
          description: 'Astronaut reaches toward the upper scrubber housing latch.',
          expectedActivity: 'Reaching',
          requiredObject: 'Scrubber_Rack',
          required: true,
          optional: false,
          minConfidence: 0.72,
          minHoldSeconds: 2.0,
          maxDurationSeconds: 45,
        },
        {
          id: 'step-e2',
          order: 2,
          title: 'Verify Telemetry Console',
          description: 'Astronaut confirms pressure differential on ECLSS_Panel.',
          expectedActivity: 'Interacting with a control panel',
          requiredObject: 'ECLSS_Panel',
          required: true,
          optional: false,
          minConfidence: 0.74,
          minHoldSeconds: 2.0,
          maxDurationSeconds: 45,
        },
      ],
    },
  ];

  const cameras: CameraRecord[] = [
    {
      id: 'cam-crm-01',
      name: 'CRM-01 Overhead Optical Bay',
      moduleLocation: 'Core Research Module — Deck A',
      sourceType: 'demo',
      resolution: '1280x720',
      targetFps: 15,
      status: 'Demo',
      lastHeartbeatAt: now,
    },
    {
      id: 'cam-crm-02',
      name: 'CRM-02 Workstation Wide Angle',
      moduleLocation: 'Core Research Module — Deck B',
      sourceType: 'webcam',
      resolution: '1280x720',
      targetFps: 15,
      status: 'Offline',
      lastHeartbeatAt: fiveMinAgo,
    },
    {
      id: 'cam-shm-01',
      name: 'SHM-01 ECLSS Corridor Cam',
      moduleLocation: 'Service Habitat — Bay 04',
      sourceType: 'stream',
      streamUrl: 'rtsp://bas-internal.local/shm-01/main',
      resolution: '960x540',
      targetFps: 12,
      status: 'Offline',
      lastHeartbeatAt: fiveMinAgo,
    },
  ];

  const initialRun = createVerificationRun(experiments[0], 'demo');

  const activityEvents: ActivityEventRecord[] = [
    {
      id: 'act-seed-1',
      timestamp: fiveMinAgo,
      missionId: mission1.id,
      experimentId: experiments[0].id,
      cameraId: 'cam-crm-01',
      astronautTrackId: 'AST-01',
      activity: 'Standing',
      confidence: 0.91,
      durationSec: 4.2,
      source: 'demo',
      summary: '[DEMO] Astronaut AST-01 detected inside CRM-01 workstation field of view.',
    },
    {
      id: 'act-seed-2',
      timestamp: threeMinAgo,
      missionId: mission1.id,
      experimentId: experiments[0].id,
      cameraId: 'cam-crm-01',
      astronautTrackId: 'AST-01',
      activity: 'Walking',
      confidence: 0.87,
      durationSec: 3.1,
      source: 'demo',
      summary: '[DEMO] Approaching experimental workstation deck for EXP-BAS-01.',
    },
    {
      id: 'act-seed-3',
      timestamp: oneMinAgo,
      missionId: mission1.id,
      experimentId: experiments[0].id,
      cameraId: 'cam-crm-01',
      astronautTrackId: 'AST-01',
      activity: 'Reaching',
      confidence: 0.84,
      durationSec: 2.0,
      interactionSummary: 'Proximal reach toward Bottle_01 (0.09 norm dist)',
      source: 'demo',
      summary: '[DEMO] Hand trajectory approaching Bottle_01 retention dock.',
    },
  ];

  const alerts: AlertRecord[] = [
    {
      id: 'alt-seed-1',
      alertCode: 'TARA-ALT-1001',
      timestamp: threeMinAgo,
      missionId: mission1.id,
      experimentId: experiments[0].id,
      recordingId: 'rec-demo-01',
      videoTimestampSec: 18,
      astronautTrackId: 'AST-01',
      category: 'Low-confidence recognition',
      severity: 'Low',
      title: 'Brief Wrist Landmark Occlusion in CRM-01',
      description:
        '[DEMO] Right-hand landmark confidence dipped to 0.58 for 1.4s due to workstation bulkhead shadow.',
      evidence: 'Temporal stability 0.64; recovered automatically without procedure deviation.',
      status: 'Acknowledged',
      source: 'demo',
      acknowledgedBy: 'Mission Operations System',
      acknowledgedAt: oneMinAgo,
      notes: [
        {
          id: 'note-seed-1',
          authorName: 'Flight Telemetry Monitor',
          authorRole: 'Mission Operator',
          text: 'Verified lighting angle in CRM-01 overhead bay; no manual intervention needed.',
          createdAt: oneMinAgo,
        },
      ],
    },
    {
      id: 'alt-seed-2',
      alertCode: 'TARA-ALT-1002',
      timestamp: oneMinAgo,
      missionId: mission1.id,
      experimentId: experiments[0].id,
      recordingId: 'rec-demo-01',
      videoTimestampSec: 34,
      astronautTrackId: 'AST-01',
      category: 'Equipment interaction mismatch',
      severity: 'High',
      title: 'Unverified Grasp Duration on Bottle_01',
      description:
        '[DEMO] Expected sustained holding interaction (>= 2.5s) on Bottle_01 during Step 2; hand released after 1.1s.',
      evidence: 'HOI status: probable (1.1s < 2.5s hold threshold). Step 2 remains In Progress.',
      status: 'Open',
      source: 'demo',
      notes: [],
    },
  ];

  const recordings: RecordingRecord[] = [
    {
      id: 'rec-demo-01',
      title: 'EXP-BAS-01 Bottle Handling Calibration Run (Demo Telemetry)',
      filename: 'demo-bas-bottle-handling.synth',
      url: '/api/recordings/rec-demo-01/stream',
      missionId: mission1.id,
      experimentId: experiments[0].id,
      cameraId: 'cam-crm-01',
      durationSec: 60,
      sizeBytes: 0,
      mimeType: 'application/x-tara-demo',
      source: 'demo',
      uploadedBy: 'TARA Demo Pipeline',
      createdAt: fiveMinAgo,
      hasDetectionOverlays: true,
      markers: [
        {
          timestampSec: 4,
          type: 'activity',
          label: 'Walking — Workstation Approach',
          confidence: 0.89,
          details: 'AST-01 enters CRM-01 bay and approaches deck.',
        },
        {
          timestampSec: 18,
          type: 'alert',
          label: 'Brief Wrist Occlusion',
          severity: 'Low',
          confidence: 0.58,
          details: 'Temporary shadow across right wrist landmark.',
        },
        {
          timestampSec: 26,
          type: 'verification',
          label: 'Step 1 Verified — Approach Workstation',
          confidence: 0.91,
          details: 'Temporal hold satisfied (2.4s / 2.0s).',
        },
        {
          timestampSec: 34,
          type: 'alert',
          label: 'Premature Release on Bottle_01',
          severity: 'High',
          confidence: 0.82,
          details: 'Bottle_01 grasp duration 1.1s below 2.5s requirement.',
        },
        {
          timestampSec: 47,
          type: 'verification',
          label: 'Step 2 Verified — Pick Up Bottle',
          confidence: 0.93,
          details: 'Confirmed HOI holding on Bottle_01 after recovery.',
        },
      ],
    },
  ];

  const datasets: DatasetRecord[] = [
    {
      id: 'ds-bas-har-01',
      name: 'BAS Microgravity Lab Activity Corpus',
      description:
        'Curated astronaut manipulation & workstation procedure dataset for temporal activity recognition fine-tuning.',
      version: '0.4.2-staging',
      stage: 'Annotated',
      classes: [
        'Walking',
        'Picking up an object',
        'Manipulating equipment',
        'Placing an object',
        'Interacting with a control panel',
      ],
      createdBy: 'BAS Computer Vision Team',
      createdAt: fiveMinAgo,
      updatedAt: now,
      samples: [
        {
          id: 'smp-1',
          filename: 'crm01_bottle_pick_01.mp4',
          sizeBytes: 14_250_000,
          extractedFramesCount: 180,
          durationSec: 12,
          activityClass: 'Picking up an object',
          uploadedAt: fiveMinAgo,
          annotations: [
            {
              id: 'ann-1',
              frameIndex: 30,
              endFrameIndex: 75,
              timestampSec: 2.0,
              endTimestampSec: 5.0,
              activityClass: 'Picking up an object',
              objectLabel: 'Bottle_01',
              interactionType: 'picking_up',
              annotatedBy: 'Vision Pipeline',
              verified: true,
              createdAt: fiveMinAgo,
            },
            {
              id: 'ann-2',
              frameIndex: 85,
              endFrameIndex: 135,
              timestampSec: 5.7,
              endTimestampSec: 9.0,
              activityClass: 'Picking up an object',
              objectLabel: 'Bottle_01',
              interactionType: 'holding',
              annotatedBy: 'Vision Pipeline',
              verified: true,
              createdAt: fiveMinAgo,
            },
          ],
        },
        {
          id: 'smp-2',
          filename: 'crm01_bottle_manipulate_02.mp4',
          sizeBytes: 19_400_000,
          extractedFramesCount: 240,
          durationSec: 16,
          activityClass: 'Manipulating equipment',
          uploadedAt: fiveMinAgo,
          annotations: [
            {
              id: 'ann-3',
              frameIndex: 45,
              endFrameIndex: 120,
              timestampSec: 3.0,
              endTimestampSec: 8.0,
              activityClass: 'Manipulating equipment',
              objectLabel: 'Bottle_01',
              interactionType: 'manipulating',
              annotatedBy: 'Vision Pipeline',
              verified: true,
              createdAt: fiveMinAgo,
            },
          ],
        },
      ],
    },
  ];

  const config: SystemConfig = {
    aiServiceUrl: process.env.AI_SERVICE_URL || 'http://localhost:8000',
    inferenceResolution: '960x540',
    targetFps: 15,
    temporalWindowFrames: 30,
    minActivityConfidence: 0.72,
    thresholds: { ...DEFAULT_CONFIDENCE_THRESHOLDS },
    alertCooldownSeconds: 15,
    enableBrowserNotifications: true,
    enableVoiceAlerts: false,
    activeModelId: 'tara-skeleton-tcn-v2-baseline',
    activityCategories: [...DEFAULT_ACTIVITY_CATEGORIES],
  };

  const initialState: TaraDatabaseState = {
    adminClaimed: false,
    users: [],
    missions: [mission1, mission2],
    experiments,
    cameras,
    activityEvents,
    interactionEvents: [],
    verificationRuns: [initialRun],
    alerts,
    recordings,
    datasets,
    config,
    metrics: {
      fpsHistory: [
        { timestamp: fiveMinAgo, fps: 14.8, latencyMs: 42 },
        { timestamp: threeMinAgo, fps: 15.1, latencyMs: 39 },
        { timestamp: oneMinAgo, fps: 14.9, latencyMs: 41 },
      ],
      processingFailures: 0,
    },
  };
  ensureLegacyExperimentsSeeded(initialState);
  return initialState;
}

class TaraStore {
  private state: TaraDatabaseState;
  public dbMode: 'MongoDB' | 'Embedded JSON Store' = 'Embedded JSON Store';
  public dbConnected = true;

  constructor() {
    this.state = this.loadFromDisk();
  }

  async initDatabase(): Promise<void> {
    const uri = process.env.MONGODB_URI?.trim();
    if (!uri) {
      this.dbMode = 'Embedded JSON Store';
      this.dbConnected = true;
      return;
    }
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 3000 });
      this.dbMode = 'MongoDB';
      this.dbConnected = true;
      console.log('[TARA Store] Connected to MongoDB.');
    } catch (err) {
      console.warn(
        '[TARA Store] MongoDB unreachable, falling back to durable embedded JSON store:',
        err instanceof Error ? err.message : String(err)
      );
      this.dbMode = 'Embedded JSON Store';
      this.dbConnected = true;
    }
  }

  private loadFromDisk(): TaraDatabaseState {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (fs.existsSync(STORE_PATH)) {
        const raw = fs.readFileSync(STORE_PATH, 'utf-8');
        const parsed = JSON.parse(raw) as TaraDatabaseState;
        if (parsed && Array.isArray(parsed.experiments) && Array.isArray(parsed.missions)) {
          if (!parsed.config.thresholds) {
            parsed.config.thresholds = {
              ...DEFAULT_CONFIDENCE_THRESHOLDS,
              activity: parsed.config.minActivityConfidence || DEFAULT_CONFIDENCE_THRESHOLDS.activity,
              stepVerification: parsed.config.minActivityConfidence || DEFAULT_CONFIDENCE_THRESHOLDS.stepVerification,
            };
          }
          if (ensureLegacyExperimentsSeeded(parsed)) {
            this.persist(parsed);
          }
          return parsed;
        }
      }
    } catch (err) {
      console.warn('[TARA Store] Failed reading local store, re-seeding:', err);
    }
    const seed = createInitialSeedState();
    this.persist(seed);
    return seed;
  }

  private persist(nextState?: TaraDatabaseState): void {
    const target = nextState ?? this.state;
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const tempPath = `${STORE_PATH}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(target, null, 2), 'utf-8');
      fs.renameSync(tempPath, STORE_PATH);
    } catch (err) {
      console.error('[TARA Store] Persist error:', err);
    }
  }

  getState(): TaraDatabaseState {
    return this.state;
  }

  save(): void {
    this.persist();
  }
}

export const taraStore = new TaraStore();
