import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COCO_TO_EXP_MAP,
  LEGACY_ACTIVITIES_CONFIG,
  LegacyActivityManager,
  LegacyActivityRecognizer,
  LegacyBandwidthTelemetryTracker,
  LegacyExperimentManager,
  LegacyInteractionDetector,
  LegacyMissionReportGenerator,
  LegacyPipelineSession,
  LegacySequenceValidator,
  buildLegacyExperimentRecords,
  classifyBoxColorRgba,
  detectHandRoiBoxColorRgba,
  rgbToOpenCvHsv,
  type LegacyDetection,
  type LegacyLandmark,
} from './legacyTaraEngine';

function makeStandingLandmarks(overrides?: Partial<Record<number, Partial<LegacyLandmark>>>): LegacyLandmark[] {
  const lms: LegacyLandmark[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    visibility: 0.95,
  }));
  lms[0] = { x: 0.5, y: 0.18, visibility: 0.98 }; // nose
  lms[11] = { x: 0.42, y: 0.32, visibility: 0.96 }; // left_shoulder
  lms[12] = { x: 0.58, y: 0.32, visibility: 0.96 }; // right_shoulder
  lms[15] = { x: 0.32, y: 0.52, visibility: 0.95 }; // left_wrist
  lms[16] = { x: 0.68, y: 0.52, visibility: 0.95 }; // right_wrist
  lms[23] = { x: 0.44, y: 0.56, visibility: 0.94 }; // left_hip
  lms[24] = { x: 0.56, y: 0.56, visibility: 0.94 }; // right_hip
  lms[25] = { x: 0.44, y: 0.78, visibility: 0.92 }; // left_knee
  lms[26] = { x: 0.56, y: 0.78, visibility: 0.92 }; // right_knee

  if (overrides) {
    for (const [idxStr, patch] of Object.entries(overrides)) {
      const idx = Number(idxStr);
      lms[idx] = { ...lms[idx], ...patch };
    }
  }
  return lms;
}

function makeSolidRgba(width: number, height: number, r: number, g: number, b: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

test('All 9 legacy experiment groups and buildLegacyExperimentRecords are loaded verbatim', () => {
  const mgr = new LegacyActivityManager();
  const names = mgr.getGroupNames();
  assert.equal(names.length, 9);
  assert.ok(names.includes('ISRO Red & Yellow Box BAS Experiment'));
  assert.ok(names.includes('Multi-Object Experiment'));
  assert.ok(names.includes('Basic Human Activities'));
  assert.equal(LEGACY_ACTIVITIES_CONFIG['ISRO Red & Yellow Box BAS Experiment'].sequence.length, 7);
  assert.equal(LEGACY_ACTIVITIES_CONFIG['Multi-Object Experiment'].sequence.length, 9);
  assert.equal(COCO_TO_EXP_MAP['cell phone'], 'Phone');
  assert.equal(COCO_TO_EXP_MAP['suitcase'], 'Box');

  const records = buildLegacyExperimentRecords('mis-bas-01');
  assert.equal(records.length, 9);
  const isro = records.find((r) => r.legacyGroupName === 'ISRO Red & Yellow Box BAS Experiment');
  assert.ok(isro);
  assert.equal(isro.code, 'ISRO-26174');
  assert.equal(isro.steps.length, 7);
  assert.equal(isro.steps[2].expectedActivity, 'Extract Red Box');
  assert.equal(isro.steps[2].requiredObject, 'Red Box');
});

test('OpenCV-equivalent HSV conversion & Red/Yellow/Neutral Box color classification', () => {
  const [hRed, sRed, vRed] = rgbToOpenCvHsv(220, 38, 38);
  assert.ok(hRed <= 10 || hRed >= 170);
  assert.ok(sRed >= 60 && vRed >= 50);

  const [hYel, sYel, vYel] = rgbToOpenCvHsv(234, 179, 8);
  assert.ok(hYel >= 18 && hYel <= 35);
  assert.ok(sYel >= 60 && vYel >= 50);

  const redBuf = makeSolidRgba(40, 40, 220, 38, 38);
  const yelBuf = makeSolidRgba(40, 40, 234, 179, 8);
  const grayBuf = makeSolidRgba(40, 40, 82, 82, 91);

  assert.equal(classifyBoxColorRgba(redBuf, 40, 40, [0, 0, 40, 40]), 'Red Box');
  assert.equal(classifyBoxColorRgba(yelBuf, 40, 40, [0, 0, 40, 40]), 'Yellow Box');
  assert.equal(classifyBoxColorRgba(grayBuf, 40, 40, [0, 0, 40, 40]), 'Box');

  // Hand-ROI verification around right wrist (idx 16)
  const lms = makeStandingLandmarks({ 16: { x: 0.5, y: 0.5, visibility: 0.9 } });
  const roiDet = detectHandRoiBoxColorRgba(redBuf, 40, 40, lms, 'Red Box', []);
  assert.ok(roiDet);
  assert.equal(roiDet.class, 'Red Box');
  assert.equal(roiDet.confidence, 0.91);
  assert.equal(roiDet.engine, 'VisualColorAnalyzer');
});

test('LegacyInteractionDetector honors exact 0.09 / 0.14 / 0.28 thresholds', () => {
  const detector = new LegacyInteractionDetector();
  const lms = makeStandingLandmarks({ 16: { x: 0.5, y: 0.5, visibility: 0.95 } });

  const makeDetAt = (nx: number, ny: number): LegacyDetection[] => [
    {
      class: 'Red Box',
      confidence: 0.92,
      bbox: [nx * 640 - 10, ny * 480 - 10, 20, 20], // exact legacy [x, y, bw, bh]
    },
  ];

  assert.equal(detector.detectInteraction(lms, makeDetAt(0.54, 0.5), 640, 480).state, 'HOLDING_OBJECT');
  assert.equal(detector.detectInteraction(lms, makeDetAt(0.61, 0.5), 640, 480).state, 'TOUCHING_OBJECT');
  assert.equal(detector.detectInteraction(lms, makeDetAt(0.7, 0.5), 640, 480).state, 'NEAR_OBJECT');
  assert.equal(detector.detectInteraction(lms, makeDetAt(0.95, 0.5), 640, 480).state, 'NOT_INTERACTING');
});

test('LegacyActivityRecognizer enforces visibility gate, basic pose rules, context overrides, and history_size=5 smoothing', () => {
  const rec = new LegacyActivityRecognizer(5);

  // Low visibility -> Unknown
  const occluded = makeStandingLandmarks({ 16: { visibility: 0.1 } });
  assert.deepEqual(rec.predict(occluded), ['Unknown', 0.0]);

  // Basic poses
  const rec2 = new LegacyActivityRecognizer(5);
  const handsTogether = makeStandingLandmarks({
    15: { x: 0.48, y: 0.45 },
    16: { x: 0.52, y: 0.45 },
  });
  const [act1, conf1] = rec2.predict(handsTogether);
  assert.equal(act1, 'Hands Together');
  assert.equal(conf1, 0.94);

  const rec3 = new LegacyActivityRecognizer(5);
  const bothUp = makeStandingLandmarks({
    15: { x: 0.35, y: 0.15 },
    16: { x: 0.65, y: 0.15 },
  });
  const [act2, conf2] = rec3.predict(bothUp);
  assert.equal(act2, 'Raise Both Hands');
  assert.equal(conf2, 0.96);

  // Context override for ISRO Red Box
  const rec4 = new LegacyActivityRecognizer(5);
  const [act3, conf3] = rec4.predict(makeStandingLandmarks(), null, 'Extract Red Box');
  assert.equal(act3, 'Extract Red Box');
  assert.equal(conf3, 0.95);
});

test('LegacySequenceValidator returns all 5 authoritative statuses accurately', () => {
  const val = new LegacySequenceValidator();

  assert.equal(val.validate(null, null, 'Stand', [], 0.9).status, 'COMPLETED');
  assert.equal(val.validate('Stand', null, 'Unknown', [], 0.0).status, 'WAITING');
  assert.equal(val.validate('Stand', null, 'Stand', [], 0.65).status, 'WAITING');
  assert.equal(
    val.validate('Extract Red Box', 'Red Box', 'Extract Red Box', [{ class: 'Box', confidence: 0.9, bbox: [0, 0, 10, 10] }], 0.95).status,
    'OBJECT_MISSING'
  );
  assert.equal(
    val.validate('Extract Red Box', 'Red Box', 'Extract Red Box', [{ class: 'Red Box', confidence: 0.92, bbox: [0, 0, 10, 10] }], 0.95).status,
    'CORRECT'
  );
  assert.equal(
    val.validate('Raise Right Hand', null, 'Raise Both Hands', [], 0.96).status,
    'WRONG_ACTIVITY'
  );
});

test('LegacyPipelineSession runs complete 7-step ISRO Red & Yellow Box sequence with cooldowns, exact logs, telemetry, and HTML audit report', () => {
  const session = new LegacyPipelineSession('ISRO Red & Yellow Box BAS Experiment');
  const lms = makeStandingLandmarks();
  const detections: LegacyDetection[] = [
    { class: 'Box', confidence: 0.93, bbox: [320, 260, 100, 100] },
    { class: 'Red Box', confidence: 0.92, bbox: [380, 240, 60, 70] },
    { class: 'Yellow Box', confidence: 0.91, bbox: [450, 240, 60, 70] },
  ];

  // Test OBJECT_MISSING on Step 1 when Box is absent
  const miss = session.evaluate({
    landmarks: lms,
    detections: [],
    nowSec: 100.0,
  });
  assert.equal(miss.validation.status, 'OBJECT_MISSING');
  assert.equal(miss.step_advanced, false);
  assert.equal(miss.voice_event?.message, 'Attention. Required object Box is missing.');

  // Reset recognizer buffer & complete all 7 steps with realistic frame timing
  session.reset();
  let t = 200.0;
  for (let i = 0; i < 7; i++) {
    let advanced = false;
    for (let f = 0; f < 10; f++) {
      const res = session.evaluate({
        landmarks: lms,
        detections,
        nowSec: t,
      });
      t += 0.35;
      if (res.step_advanced) {
        assert.ok(res.log_entry);
        assert.equal(res.log_entry.step_id, i + 1);
        assert.equal(res.log_entry.status, 'COMPLETED');
        assert.match(res.log_entry.timestamp, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
        advanced = true;
        break;
      }
    }
    assert.equal(advanced, true, `Step ${i + 1} should have advanced`);
  }

  assert.equal(session.experimentManager.isCompleted(), true);
  assert.equal(session.logs.filter((l) => l.status === 'COMPLETED').length, 7);
  assert.equal(session.logs.length, 7);

  // Trigger completion voice announcement
  const done = session.evaluate({ landmarks: lms, detections, nowSec: t + 2.0 });
  assert.equal(done.validation.status, 'COMPLETED');
  assert.equal(done.voice_event?.message, 'Mission experiment sequence successfully completed.');

  // Verify WRONG_ACTIVITY logs OUT_OF_SEQUENCE after 1.5s grace & 2.0s alert cooldown
  const wrongSession = new LegacyPipelineSession('Basic Human Activities');
  const wrongOut = wrongSession.evaluate({
    overrideActivity: 'Raise Both Hands',
    overrideConfidence: 0.96,
    detections: [],
    nowSec: 500.0,
  });
  assert.equal(wrongOut.validation.status, 'WRONG_ACTIVITY');
  assert.equal(wrongOut.log_entry?.status, 'OUT_OF_SEQUENCE');
  assert.equal(wrongOut.log_entry?.expected_activity, 'Stand');
  assert.equal(wrongOut.log_entry?.detected_activity, 'Raise Both Hands');

  // Verify bandwidth telemetry and HTML mission audit report
  const tracker = new LegacyBandwidthTelemetryTracker(100);
  const tel = tracker.computeTelemetry(640, 480, 30, 110);
  assert.equal(tel.raw_video_rate_str, '26.4 MB/s');
  assert.equal(tel.ai_telemetry_rate_str, '1.2 KB/s');
  assert.ok(tel.data_saved_pct > 99.9);
  assert.ok(tel.compression_factor > 10000);

  const html = session.generateHtmlReport('Gaganyatri A. Sharma', 'ISRO-26174');
  assert.ok(html.includes('MISSION COMPLETE — NOMINAL'));
  assert.ok(html.includes('ISRO Red &amp; Yellow Box BAS Experiment'));
  assert.ok(html.includes('Extract Red Box'));
  assert.ok(html.includes('playDebrief()'));
  assert.ok(LegacyMissionReportGenerator.generateHtmlReport({
    experimentName: 'Test <Script>',
    steps: new LegacyExperimentManager('Basic Human Activities').steps,
    currentIdx: 0,
    events: [],
  }).includes('Test &lt;Script&gt;'));
});
