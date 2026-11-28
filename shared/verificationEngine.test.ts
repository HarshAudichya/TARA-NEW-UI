import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AlertDeduplicator,
  TemporalActivityWindow,
  confirmVerificationStep,
  createVerificationRun,
  evaluateHumanObjectInteraction,
  evaluateVerificationStep,
  overrideVerificationStep,
  pauseVerificationRun,
  resumeVerificationRun,
  retryVerificationStep,
  validateDatasetReadiness,
} from './verificationEngine';
import type { DatasetRecord, DetectedObject, DetectedPerson, ExperimentRecord } from './types';

const sampleExperiment: ExperimentRecord = {
  id: 'exp-1',
  code: 'EXP-BAS-01',
  name: 'Bottle Handling Experiment',
  description: 'Verify microgravity fluid container handling sequence.',
  missionId: 'mis-1',
  expectedDurationMinutes: 15,
  assignedCameraId: 'cam-1',
  requiredEquipment: ['Bottle_01', 'Workstation_Deck'],
  completionCriteria: 'All required steps verified with >= 75% temporal confidence.',
  status: 'Active',
  createdAt: '2026-11-27T10:00:00Z',
  updatedAt: '2026-11-27T10:00:00Z',
  steps: [
    {
      id: 'st-1',
      order: 1,
      title: 'Approach Workstation',
      description: 'Astronaut approaches the experimental workstation.',
      expectedActivity: 'Walking',
      required: true,
      optional: false,
      minConfidence: 0.7,
      minHoldSeconds: 2,
      maxDurationSeconds: 20,
    },
    {
      id: 'st-2',
      order: 2,
      title: 'Pick Up Bottle',
      description: 'Astronaut picks up Bottle_01 with verified hand contact.',
      expectedActivity: 'Picking up an object',
      requiredObject: 'Bottle_01',
      requiredInteraction: 'holding',
      required: true,
      optional: false,
      minConfidence: 0.75,
      minHoldSeconds: 2,
      maxDurationSeconds: 25,
    },
    {
      id: 'st-3',
      order: 3,
      title: 'Operator Sign-Off',
      description: 'Place bottle and confirm completion.',
      expectedActivity: 'Placing an object',
      requiredObject: 'Bottle_01',
      required: true,
      optional: false,
      minConfidence: 0.72,
      minHoldSeconds: 1,
      maxDurationSeconds: 20,
      requiresManualConfirmation: true,
    },
  ],
};

test('TemporalActivityWindow smooths single-frame glitches, enforces hysteresis, and flags uncertainty', () => {
  const win = new TemporalActivityWindow(10, { minDurationSec: 0.6, uncertaintyThreshold: 0.45 });
  win.push({ activity: 'Walking', confidence: 0.9, timestampMs: 1000, poseConfidence: 0.9 });
  win.push({ activity: 'Walking', confidence: 0.88, timestampMs: 1200, poseConfidence: 0.9 });
  win.push({ activity: 'Walking', confidence: 0.91, timestampMs: 1400, poseConfidence: 0.9 });

  // Single noisy frame should not flip the temporal classification
  const glitch = win.push({ activity: 'Bending', confidence: 0.65, timestampMs: 1600, poseConfidence: 0.9 });
  assert.equal(glitch.activity, 'Walking');
  assert.equal(glitch.changed, false);
  assert.ok(glitch.stability >= 0.7);

  // Sustained Picking up an object transitions cleanly after hysteresis
  let transitioned = false;
  for (let i = 0; i < 8; i++) {
    const res = win.push({
      activity: 'Picking up an object',
      confidence: 0.93,
      timestampMs: 1800 + i * 250,
      videoTimestampSec: 1.8 + i * 0.25,
      poseConfidence: 0.9,
    });
    if (res.changed) {
      transitioned = true;
      assert.equal(res.previousActivity, 'Walking');
      assert.equal(res.activity, 'Picking up an object');
      assert.ok(res.transition);
    }
  }
  assert.equal(transitioned, true);
  assert.ok(win.getRecentTransitions().length >= 1);

  // Low pose landmark visibility triggers honest uncertainty
  const unc = win.push({
    activity: 'Picking up an object',
    confidence: 0.85,
    timestampMs: 4000,
    poseConfidence: 0.15,
  });
  assert.equal(unc.isUncertain, true);
  assert.match(unc.uncertaintyReason ?? '', /visibility/i);
});

test('evaluateHumanObjectInteraction requires valid hands, supports co-motion picking_up/placing/releasing, and rejects bbox-only overlap', () => {
  const bottle: DetectedObject = {
    trackId: 'OBJ-01',
    label: 'Bottle_01',
    category: 'Container',
    bbox: { x: 0.46, y: 0.44, w: 0.1, h: 0.14 },
    confidence: 0.91,
  };

  // Occluded / missing hands must return null even with overlapping person bbox
  const noHandPerson: DetectedPerson = {
    trackId: 'AST-02',
    label: 'Astronaut',
    bbox: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 },
    confidence: 0.95,
    pose: [{ name: 'nose', x: 0.5, y: 0.45, score: 0.9 }],
    leftHand: [],
    rightHand: [],
  };
  assert.equal(
    evaluateHumanObjectInteraction({
      person: noHandPerson,
      object: bottle,
      previousDurationSec: 1.5,
      deltaSec: 0.5,
      source: 'demo',
      timestamp: '2026-11-27T10:00:00Z',
    }),
    null
  );

  const person: DetectedPerson = {
    trackId: 'AST-01',
    label: 'Astronaut',
    bbox: { x: 0.2, y: 0.1, w: 0.4, h: 0.8 },
    confidence: 0.94,
    pose: [{ name: 'right_wrist', x: 0.51, y: 0.51, score: 0.92 }],
    leftHand: [],
    rightHand: [{ name: 'index_tip', x: 0.51, y: 0.51, score: 0.9 }],
  };

  // Initial short touch should not immediately be verified
  const first = evaluateHumanObjectInteraction({
    person,
    object: bottle,
    previousDurationSec: 0,
    deltaSec: 0.3,
    source: 'demo',
    timestamp: '2026-11-27T10:00:01Z',
  });
  assert.ok(first);
  assert.equal(first.status, 'uncertain');

  // Upward co-motion (hand + object lifting together) -> verified picking_up
  const lifting = evaluateHumanObjectInteraction({
    person: {
      ...person,
      pose: [{ name: 'right_wrist', x: 0.51, y: 0.43, score: 0.94 }],
      rightHand: [{ name: 'index_tip', x: 0.51, y: 0.43, score: 0.94 }],
    },
    object: {
      ...bottle,
      bbox: { x: 0.46, y: 0.36, w: 0.1, h: 0.14 },
    },
    previousDurationSec: 0.6,
    previousHandPos: { x: 0.51, y: 0.51 },
    previousObjectPos: { x: 0.51, y: 0.51 },
    deltaSec: 0.4,
    source: 'demo',
    timestamp: '2026-11-27T10:00:02Z',
  });
  assert.ok(lifting);
  assert.equal(lifting.interactionType, 'picking_up');
  assert.equal(lifting.status, 'verified');
  assert.ok((lifting.coMotionScore ?? 0) > 0.8);

  // Sustained stationary contact >= 1.2s promotes to verified holding
  const holding = evaluateHumanObjectInteraction({
    person,
    object: bottle,
    previousDurationSec: 1.0,
    deltaSec: 0.5,
    source: 'demo',
    timestamp: '2026-11-27T10:00:03Z',
  });
  assert.ok(holding);
  assert.equal(holding.status, 'verified');
  assert.equal(holding.interactionType, 'holding');

  // Pulling hand back outside reach threshold after holding -> releasing
  const releasing = evaluateHumanObjectInteraction({
    person: {
      ...person,
      pose: [{ name: 'right_wrist', x: 0.24, y: 0.51, score: 0.92 }],
      rightHand: [{ name: 'index_tip', x: 0.24, y: 0.51, score: 0.92 }],
    },
    object: bottle,
    previousDurationSec: 1.5,
    previousDistanceNorm: 0.05,
    deltaSec: 0.4,
    source: 'demo',
    timestamp: '2026-11-27T10:00:04Z',
  });
  assert.ok(releasing);
  assert.equal(releasing.interactionType, 'releasing');
});

test('ExperimentVerificationEngine enforces temporal hold, HOI, sequence deviation, manual confirmation, pause/resume & audited override', () => {
  let run = createVerificationRun(sampleExperiment, 'demo');
  assert.equal(run.currentStepIndex, 0);
  assert.equal(run.steps[0].status, 'In Progress');

  // 1s of Walking is probable but not yet confirmed (minHoldSeconds = 2)
  let out = evaluateVerificationStep({
    experiment: sampleExperiment,
    run,
    observedActivity: 'Walking',
    temporalConfidence: 0.85,
    interactions: [],
    deltaSec: 1.0,
    timestamp: '2026-11-27T10:00:01Z',
    videoTimestampSec: 1.0,
  });
  run = out.run;
  assert.equal(run.steps[0].status, 'In Progress');
  assert.equal(run.steps[0].outcome, 'probable');
  assert.ok(out.decision);
  assert.ok(run.steps[0].evidence && run.steps[0].evidence.length >= 3);

  // Another 1.2s completes Step 1 and starts Step 2
  out = evaluateVerificationStep({
    experiment: sampleExperiment,
    run,
    observedActivity: 'Walking',
    temporalConfidence: 0.86,
    interactions: [],
    deltaSec: 1.2,
    timestamp: '2026-11-27T10:00:02Z',
    videoTimestampSec: 2.2,
  });
  run = out.run;
  assert.equal(run.steps[0].status, 'Completed');
  assert.equal(run.currentStepIndex, 1);
  assert.equal(out.events.some((e) => e.type === 'step.completed'), true);

  // Pause freezes evaluation completely
  run = pauseVerificationRun(run, 'Cmdr. Rao', '2026-11-27T10:00:03Z', 'Comms handover');
  assert.equal(run.status, 'Paused');
  const pausedOut = evaluateVerificationStep({
    experiment: sampleExperiment,
    run,
    observedActivity: 'Placing an object',
    temporalConfidence: 0.95,
    interactions: [],
    deltaSec: 5.0,
    timestamp: '2026-11-27T10:00:08Z',
  });
  assert.equal(pausedOut.run.steps[1].elapsedSeconds, 0);
  run = resumeVerificationRun(run, 'Cmdr. Rao', '2026-11-27T10:00:09Z');
  assert.equal(run.status, 'Running');

  // Step 2 without required Bottle_01 HOI must remain uncertain
  out = evaluateVerificationStep({
    experiment: sampleExperiment,
    run,
    observedActivity: 'Picking up an object',
    temporalConfidence: 0.88,
    interactions: [],
    deltaSec: 2.5,
    timestamp: '2026-11-27T10:00:11Z',
  });
  run = out.run;
  assert.equal(run.steps[1].status, 'In Progress');
  assert.equal(run.steps[1].interactionVerified, false);

  // Jumping straight to Step 3 triggers sequence deviation
  out = evaluateVerificationStep({
    experiment: sampleExperiment,
    run,
    observedActivity: 'Placing an object',
    temporalConfidence: 0.88,
    interactions: [],
    deltaSec: 1.0,
    timestamp: '2026-11-27T10:00:12Z',
  });
  run = out.run;
  assert.equal(run.steps[1].status, 'Deviated');
  assert.equal(out.events[0]?.alertCategory, 'Incorrect sequence');

  // Retry recovery resets Step 2 cleanly
  run = retryVerificationStep(run, 'st-2', '2026-11-27T10:00:13Z', 'Cmdr. Rao');
  assert.equal(run.steps[1].status, 'In Progress');
  assert.equal(run.steps[1].retryCount, 1);

  // Complete Step 2 with verified Bottle_01 HOI (picking_up satisfies holding compatibility)
  out = evaluateVerificationStep({
    experiment: sampleExperiment,
    run,
    observedActivity: 'Picking up an object',
    temporalConfidence: 0.9,
    interactions: [
      {
        id: 'hoi-1',
        timestamp: '2026-11-27T10:00:15Z',
        personTrackId: 'AST-01',
        objectTrackId: 'OBJ-01',
        objectLabel: 'Bottle_01',
        interactionType: 'picking_up',
        spatialRelation: 'co_motion_carry',
        distanceNorm: 0.04,
        durationSec: 2.1,
        confidence: 0.91,
        status: 'verified',
        source: 'demo',
      },
    ],
    deltaSec: 2.2,
    timestamp: '2026-11-27T10:00:15Z',
  });
  run = out.run;
  assert.equal(run.steps[1].status, 'Completed');
  assert.equal(run.currentStepIndex, 2);

  // Step 3 requires manual confirmation
  out = evaluateVerificationStep({
    experiment: sampleExperiment,
    run,
    observedActivity: 'Placing an object',
    temporalConfidence: 0.85,
    interactions: [
      {
        id: 'hoi-2',
        timestamp: '2026-11-27T10:00:17Z',
        personTrackId: 'AST-01',
        objectTrackId: 'OBJ-01',
        objectLabel: 'Bottle_01',
        interactionType: 'placing',
        spatialRelation: 'surface_release',
        distanceNorm: 0.05,
        durationSec: 1.5,
        confidence: 0.88,
        status: 'verified',
        source: 'demo',
      },
    ],
    deltaSec: 1.5,
    timestamp: '2026-11-27T10:00:17Z',
  });
  run = out.run;
  assert.equal(run.steps[2].status, 'Awaiting Confirmation');

  // Operator manually confirms Step 3 -> audit trail preserves original AI status
  run = confirmVerificationStep(
    run,
    'st-3',
    'Cmdr. Rao',
    '2026-11-27T10:00:18Z',
    'Visually confirmed bottle latched.',
    'Administrator'
  );
  assert.equal(run.steps[2].status, 'Completed');
  assert.equal(run.overallCompletionPct, 100);
  assert.equal(run.status, 'Completed');
  assert.ok(run.auditLog && run.auditLog.length >= 1);
  assert.equal(run.auditLog[0].originalAiStatus, 'Awaiting Confirmation');
  assert.equal(run.auditLog[0].newStatus, 'Completed');
  assert.equal(run.steps[2].manualOverride?.originalAiStatus, 'Awaiting Confirmation');
});

test('Optional conditional steps, waiting periods, and explicit operator override preserve audit integrity', () => {
  const conditionalExp: ExperimentRecord = {
    ...sampleExperiment,
    id: 'exp-cond',
    code: 'EXP-COND-02',
    steps: [
      {
        id: 'c1',
        order: 1,
        title: 'Thermal Soak',
        description: 'Wait 3s then stand steady.',
        expectedActivity: 'Standing',
        required: true,
        optional: false,
        minConfidence: 0.7,
        minHoldSeconds: 1,
        maxDurationSeconds: 15,
        waitingPeriodSeconds: 3,
      },
      {
        id: 'c2',
        order: 2,
        title: 'Optional Recalibration',
        description: 'Only if step c1 was not skipped.',
        expectedActivity: 'Bending',
        required: false,
        optional: true,
        minConfidence: 0.7,
        minHoldSeconds: 1,
        maxDurationSeconds: 10,
        dependsOnStepIds: ['c1'],
      },
      {
        id: 'c3',
        order: 3,
        title: 'Final Panel Check',
        description: 'Verify telemetry panel.',
        expectedActivity: 'Interacting with a control panel',
        required: true,
        optional: false,
        minConfidence: 0.72,
        minHoldSeconds: 1,
        maxDurationSeconds: 20,
      },
    ],
  };

  let run = createVerificationRun(conditionalExp, 'demo');

  // During waiting period (2s < 3s), step stays In Progress even if activity matches
  let out = evaluateVerificationStep({
    experiment: conditionalExp,
    run,
    observedActivity: 'Standing',
    temporalConfidence: 0.92,
    interactions: [],
    deltaSec: 2.0,
    timestamp: '2026-11-27T11:00:02Z',
  });
  run = out.run;
  assert.equal(run.steps[0].status, 'In Progress');
  assert.match(run.steps[0].explanation, /Waiting period active/i);

  // Operator overrides c1 to Skipped -> conditional optional c2 depends on c1 being Completed, so c2 auto-skips
  run = overrideVerificationStep({
    run,
    stepId: 'c1',
    newStatus: 'Skipped',
    operatorName: 'Dr. Nair',
    operatorRole: 'Mission Operator',
    reason: 'Pre-warmed in previous orbit.',
    timestamp: '2026-11-27T11:00:03Z',
  });
  assert.equal(run.steps[0].status, 'Skipped');
  assert.equal(run.currentStepIndex, 1);

  out = evaluateVerificationStep({
    experiment: conditionalExp,
    run,
    observedActivity: 'Interacting with a control panel',
    temporalConfidence: 0.9,
    interactions: [],
    deltaSec: 1.0,
    timestamp: '2026-11-27T11:00:04Z',
  });
  run = out.run;
  assert.equal(run.steps[1].status, 'Skipped');
  assert.equal(run.currentStepIndex, 2);
});

test('AlertDeduplicator blocks repeated alerts within cooldown window', () => {
  const dedup = new AlertDeduplicator();
  assert.equal(dedup.shouldEmit('EXP-01:Incorrect sequence', 1000, 15), true);
  assert.equal(dedup.shouldEmit('EXP-01:Incorrect sequence', 5000, 15), false);
  assert.equal(dedup.shouldEmit('EXP-01:Incorrect sequence', 17000, 15), true);
});

test('validateDatasetReadiness refuses incomplete datasets honestly and flags missing sequence ranges', () => {
  const incomplete: DatasetRecord = {
    id: 'ds-1',
    name: 'BAS Lab Samples',
    description: 'Initial footage',
    version: '0.1',
    stage: 'Raw Footage',
    classes: ['Picking up an object', 'Placing an object'],
    samples: [
      {
        id: 'smp-1',
        filename: 'clip1.mp4',
        sizeBytes: 1024,
        extractedFramesCount: 10,
        durationSec: 5,
        activityClass: 'Picking up an object',
        annotations: [
          {
            id: 'a-1',
            frameIndex: 5,
            timestampSec: 0.5,
            activityClass: 'Picking up an object',
            annotatedBy: 'Admin',
            verified: false,
            createdAt: '2026-11-27T10:00:00Z',
          },
        ],
        uploadedAt: '2026-11-27T10:00:00Z',
      },
    ],
    createdBy: 'Admin',
    createdAt: '2026-11-27T10:00:00Z',
    updatedAt: '2026-11-27T10:00:00Z',
  };

  const report = validateDatasetReadiness(incomplete);
  assert.equal(report.isReady, false);
  assert.ok(report.blockers.length >= 3);
  assert.ok(report.warnings.some((w) => /start\/end sequence ranges/i.test(w)));
});
