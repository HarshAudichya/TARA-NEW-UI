"""Comprehensive unit tests for TARA Activity Recognition, HOI, Validation & Training Pipeline."""

from __future__ import annotations

import math
import unittest

from app.recognition.activity_classifier import ActivityClassifier
from app.recognition.feature_extractor import FEATURE_DIM, TemporalFeatureExtractor
from app.recognition.interaction_classifier import InteractionTrackerState, evaluate_interactions
from app.recognition.temporal_engine import MultiPersonTemporalEngine, TemporalActivitySmoother
from app.training.dataset_pipeline import (
    augment_pose_sequence,
    build_sliding_windows,
    compute_class_weights,
    split_by_session,
    validate_sequence_annotations,
)
from app.training.evaluate import evaluate_activity_predictions, evaluate_experiment_validation
from app.verification.rule_engine import (
    ExperimentValidationEngine,
    StepDefinition,
    evaluate_procedure_step,
)


def _make_full_pose(cx: float = 0.5, cy: float = 0.5, wrist_dx: float = 0.1, wrist_dy: float = 0.0, score: float = 0.92):
    return [
        {"name": "nose", "x": cx, "y": cy - 0.28, "score": score},
        {"name": "left_shoulder", "x": cx - 0.08, "y": cy - 0.18, "score": score},
        {"name": "right_shoulder", "x": cx + 0.08, "y": cy - 0.18, "score": score},
        {"name": "left_elbow", "x": cx - 0.12, "y": cy - 0.05, "score": score},
        {"name": "right_elbow", "x": cx + 0.12, "y": cy - 0.05, "score": score},
        {"name": "left_wrist", "x": cx - wrist_dx, "y": cy + wrist_dy, "score": score},
        {"name": "right_wrist", "x": cx + wrist_dx, "y": cy + wrist_dy, "score": score},
        {"name": "left_hip", "x": cx - 0.06, "y": cy + 0.04, "score": score},
        {"name": "right_hip", "x": cx + 0.06, "y": cy + 0.04, "score": score},
        {"name": "left_knee", "x": cx - 0.06, "y": cy + 0.22, "score": score},
        {"name": "right_knee", "x": cx + 0.06, "y": cy + 0.22, "score": score},
        {"name": "left_ankle", "x": cx - 0.06, "y": cy + 0.38, "score": score},
        {"name": "right_ankle", "x": cx + 0.06, "y": cy + 0.38, "score": score},
    ]


class TestFeatureExtractor(unittest.TestCase):
    def test_extracts_108_dim_normalized_vector_and_masks_occluded_joints(self) -> None:
        ext = TemporalFeatureExtractor(min_landmark_conf=0.35)
        pose = _make_full_pose()
        # Mark left_ankle as low-confidence occluded
        pose[-2]["score"] = 0.10
        person = {"trackId": "AST-01", "bbox": {"x": 0.35, "y": 0.1, "w": 0.3, "h": 0.75}, "pose": pose}
        obj = {"trackId": "OBJ-01", "label": "Bottle_01", "confidence": 0.9, "bbox": {"x": 0.56, "y": 0.45, "w": 0.08, "h": 0.12}}

        f1 = ext.extract_frame_features(person, [obj], delta_sec=0.1)
        self.assertEqual(len(f1["vector"]), FEATURE_DIM)
        self.assertEqual(FEATURE_DIM, 108)
        self.assertTrue(all(math.isfinite(v) for v in f1["vector"]))
        # left_ankle is index 11 -> offset 33..35 must be (0.0, 0.0, 0.0)
        self.assertEqual(f1["vector"][33:36], [0.0, 0.0, 0.0])
        self.assertAlmostEqual(f1["visibilityRatio"], round(12 / 13, 3))

        # Second frame with wrist movement produces non-zero wrist velocity
        pose2 = _make_full_pose(wrist_dx=0.18, wrist_dy=-0.08)
        person2 = {"trackId": "AST-01", "bbox": person["bbox"], "pose": pose2}
        f2 = ext.extract_frame_features(person2, [obj], delta_sec=0.1)
        self.assertGreater(f2["maxWristSpeed"], 0.1)


class TestTemporalEngine(unittest.TestCase):
    def test_smoothing_hysteresis_and_uncertainty(self) -> None:
        smoother = TemporalActivitySmoother(window_size=12, min_duration_sec=0.6, uncertainty_threshold=0.45)

        # Stable Walking frames
        for i in range(4):
            res = smoother.push("Walking", 0.90, timestamp_sec=i * 0.2, evidence={"poseConfidence": 0.9, "keypointVisibilityRatio": 0.95})
        self.assertEqual(res["activity"], "Walking")
        self.assertFalse(res["isUncertain"])

        # Single-frame glitch must not flip activity
        glitch = smoother.push("Bending", 0.65, timestamp_sec=0.8, evidence={"poseConfidence": 0.9, "keypointVisibilityRatio": 0.95})
        self.assertEqual(glitch["activity"], "Walking")
        self.assertFalse(glitch["changed"])

        # Sustained Picking up an object transitions cleanly after hysteresis
        changed_seen = False
        for i in range(8):
            step = smoother.push(
                "Picking up an object",
                0.92,
                timestamp_sec=1.0 + i * 0.2,
                evidence={"poseConfidence": 0.9, "objectConfidence": 0.88, "interactionConfidence": 0.9, "keypointVisibilityRatio": 1.0},
            )
            if step["changed"]:
                changed_seen = True
                self.assertEqual(step["previousActivity"], "Walking")
                self.assertEqual(step["activity"], "Picking up an object")
                self.assertEqual(step["event"]["type"], "ACTIVITY_RECOGNIZED")
                self.assertIn("modelVersion", step["event"])
        self.assertTrue(changed_seen)
        self.assertGreaterEqual(len(smoother.recent_transitions), 1)

        # Degraded pose visibility marks uncertainty honestly
        unc = smoother.push(
            "Picking up an object",
            0.85,
            timestamp_sec=3.0,
            evidence={"poseConfidence": 0.15, "keypointVisibilityRatio": 0.15},
        )
        self.assertTrue(unc["isUncertain"])
        self.assertIsNotNone(unc["uncertaintyReason"])

    def test_multi_person_isolation(self) -> None:
        engine = MultiPersonTemporalEngine(window_size=10)
        r1 = engine.smooth("AST-01", "Walking", 0.9, 1.0, evidence={"poseConfidence": 0.9, "keypointVisibilityRatio": 1.0})
        r2 = engine.smooth("AST-02", "Sitting", 0.88, 1.0, evidence={"poseConfidence": 0.9, "keypointVisibilityRatio": 1.0})
        self.assertEqual(r1["activity"], "Walking")
        self.assertEqual(r2["activity"], "Sitting")


class TestActivityClassifier(unittest.TestCase):
    def test_honest_untrained_flag_and_kinematic_hoi_classes(self) -> None:
        clf = ActivityClassifier(weights_path="/nonexistent/untrained.pt")
        self.assertFalse(clf.is_trained_model)

        dummy_person = [{"trackId": "AST-01", "pose": _make_full_pose()}]

        act, conf, _ = clf.classify([], [])
        self.assertEqual(act, "Idle / Stationary")
        self.assertLess(conf, 0.4)

        act, _, _ = clf.classify(dummy_person, [{"interactionType": "operating_panel", "objectLabel": "Control_Panel_A", "confidence": 0.88}])
        self.assertEqual(act, "Interacting with a control panel")

        act, _, _ = clf.classify(dummy_person, [{"interactionType": "picking_up", "objectLabel": "Bottle_01", "confidence": 0.89}])
        self.assertEqual(act, "Picking up an object")

        act, _, _ = clf.classify(dummy_person, [{"interactionType": "placing", "objectLabel": "Bottle_01", "confidence": 0.86}])
        self.assertEqual(act, "Placing an object")

        act, _, _ = clf.classify(dummy_person, [], feature_summary={"poseConfidence": 0.9, "visibilityRatio": 1.0, "torsoTilt": 0.38})
        self.assertEqual(act, "Bending")

        act, _, _ = clf.classify(dummy_person, [], feature_summary={"poseConfidence": 0.9, "visibilityRatio": 1.0, "kneeFlexion": 0.50, "meanBodySpeed": 0.1})
        self.assertEqual(act, "Sitting")

        act, _, _ = clf.classify(dummy_person, [], feature_summary={"poseConfidence": 0.9, "visibilityRatio": 1.0, "meanBodySpeed": 0.65})
        self.assertEqual(act, "Walking")


class TestHumanObjectInteraction(unittest.TestCase):
    def test_rejects_naive_bbox_overlap_when_hands_missing(self) -> None:
        tracker = InteractionTrackerState()
        person = {
            "trackId": "AST-01",
            "bbox": {"x": 0.4, "y": 0.4, "w": 0.2, "h": 0.2},  # exact bbox overlap with object
            "pose": [{"name": "nose", "x": 0.5, "y": 0.45, "score": 0.9}],
            "leftHand": [],
            "rightHand": [],
        }
        obj = {"trackId": "OBJ-01", "label": "Bottle_01", "confidence": 0.95, "bbox": {"x": 0.45, "y": 0.45, "w": 0.1, "h": 0.1}}
        hois = evaluate_interactions([person], [obj], tracker, delta_sec=0.5, timestamp_sec=1.0)
        self.assertEqual(hois, [])

    def test_comotion_picking_up_moving_placing_and_releasing(self) -> None:
        tracker = InteractionTrackerState()
        # Frame 1: contact at (0.50, 0.55)
        p1 = {"trackId": "AST-01", "pose": [{"name": "right_wrist", "x": 0.50, "y": 0.55, "score": 0.95}], "leftHand": [], "rightHand": []}
        o1 = {"trackId": "OBJ-01", "label": "Bottle_01", "confidence": 0.92, "bbox": {"x": 0.46, "y": 0.50, "w": 0.08, "h": 0.10}}
        evaluate_interactions([p1], [o1], tracker, delta_sec=0.4, timestamp_sec=1.0)

        # Frame 2: both hand and object lift upward together -> picking_up with verified co-motion
        p2 = {"trackId": "AST-01", "pose": [{"name": "right_wrist", "x": 0.50, "y": 0.45, "score": 0.95}], "leftHand": [], "rightHand": []}
        o2 = {"trackId": "OBJ-01", "label": "Bottle_01", "confidence": 0.93, "bbox": {"x": 0.46, "y": 0.40, "w": 0.08, "h": 0.10}}
        r_pick = evaluate_interactions([p2], [o2], tracker, delta_sec=0.4, timestamp_sec=1.4)
        self.assertEqual(len(r_pick), 1)
        self.assertEqual(r_pick[0]["interactionType"], "picking_up")
        self.assertEqual(r_pick[0]["status"], "verified")
        self.assertGreater(r_pick[0]["coMotionScore"], 0.8)

        # Frame 3: lateral co-motion -> moving
        p3 = {"trackId": "AST-01", "pose": [{"name": "right_wrist", "x": 0.60, "y": 0.45, "score": 0.95}], "leftHand": [], "rightHand": []}
        o3 = {"trackId": "OBJ-01", "label": "Bottle_01", "confidence": 0.93, "bbox": {"x": 0.56, "y": 0.40, "w": 0.08, "h": 0.10}}
        r_move = evaluate_interactions([p3], [o3], tracker, delta_sec=0.4, timestamp_sec=1.8)
        self.assertEqual(r_move[0]["interactionType"], "moving")

        # Frame 4: downward co-motion after >=1.0s dwell -> placing
        p4 = {"trackId": "AST-01", "pose": [{"name": "right_wrist", "x": 0.60, "y": 0.54, "score": 0.95}], "leftHand": [], "rightHand": []}
        o4 = {"trackId": "OBJ-01", "label": "Bottle_01", "confidence": 0.93, "bbox": {"x": 0.56, "y": 0.49, "w": 0.08, "h": 0.10}}
        r_place = evaluate_interactions([p4], [o4], tracker, delta_sec=0.4, timestamp_sec=2.2)
        self.assertEqual(r_place[0]["interactionType"], "placing")

        # Frame 5: hand pulls back outside reach_thresh -> releasing
        p5 = {"trackId": "AST-01", "pose": [{"name": "right_wrist", "x": 0.35, "y": 0.54, "score": 0.95}], "leftHand": [], "rightHand": []}
        r_rel = evaluate_interactions([p5], [o4], tracker, delta_sec=0.4, timestamp_sec=2.6)
        self.assertEqual(len(r_rel), 1)
        self.assertEqual(r_rel[0]["interactionType"], "releasing")

    def test_multi_person_disambiguation_single_holder(self) -> None:
        tracker = InteractionTrackerState()
        obj = {"trackId": "OBJ-01", "label": "Bottle_01", "confidence": 0.94, "bbox": {"x": 0.46, "y": 0.46, "w": 0.08, "h": 0.08}}
        p_close = {"trackId": "AST-01", "pose": [{"name": "right_wrist", "x": 0.50, "y": 0.50, "score": 0.95}], "leftHand": [], "rightHand": []}
        p_near = {"trackId": "AST-02", "pose": [{"name": "right_wrist", "x": 0.53, "y": 0.51, "score": 0.95}], "leftHand": [], "rightHand": []}

        # Sustain dwell >= 1.2s for both
        evaluate_interactions([p_close, p_near], [obj], tracker, delta_sec=0.7, timestamp_sec=1.0)
        res = evaluate_interactions([p_close, p_near], [obj], tracker, delta_sec=0.7, timestamp_sec=1.7)
        by_person = {item["personId"]: item for item in res}
        self.assertEqual(by_person["AST-01"]["interactionType"], "holding")
        self.assertEqual(by_person["AST-02"]["interactionType"], "reaching")
        self.assertEqual(by_person["AST-02"]["status"], "uncertain")


class TestExperimentValidationEngine(unittest.TestCase):
    def _build_engine(self) -> ExperimentValidationEngine:
        steps = [
            StepDefinition(step_id="s1", order=1, title="Approach", expected_activity="Walking", min_confidence=0.72, min_hold_seconds=2.0, max_duration_seconds=15.0),
            StepDefinition(step_id="s2", order=2, title="Optional Calibration", expected_activity="Bending", optional=True, required=False, min_confidence=0.72, min_hold_seconds=1.0, max_duration_seconds=10.0),
            StepDefinition(step_id="s3", order=3, title="Pick Bottle", expected_activity="Picking up an object", required_object="Bottle_01", required_interaction="holding", min_confidence=0.75, min_hold_seconds=2.0, max_duration_seconds=20.0),
            StepDefinition(step_id="s4", order=4, title="Sign-Off", expected_activity="Placing an object", required_object="Bottle_01", required_interaction="placing", min_confidence=0.72, min_hold_seconds=1.0, max_duration_seconds=20.0, requires_manual_confirmation=True),
        ]
        return ExperimentValidationEngine("exp-1", "EXP-BAS-01", steps)

    def test_full_lifecycle_optional_skip_deviation_pause_override_audit(self) -> None:
        eng = self._build_engine()
        eng.start()
        self.assertEqual(eng.status, "IN_PROGRESS")

        # Complete Step 1 (Walking >= 2s)
        out = eng.evaluate("Walking", 0.88, delta_sec=2.2, video_timestamp_sec=2.2, pose_confidence=0.9)
        self.assertEqual(out["snapshot"]["steps"][0]["status"], "COMPLETED")
        self.assertEqual(out["snapshot"]["currentStepIndex"], 1)

        # Repeated action from Step 1 does NOT trigger false deviation
        out = eng.evaluate("Walking", 0.88, delta_sec=0.5, video_timestamp_sec=2.7)
        self.assertEqual(out["snapshot"]["steps"][1]["status"], "IN_PROGRESS")
        self.assertEqual(out["snapshot"]["steps"][0]["repeatCount"], 1)

        # Jump past optional Step 2 straight to Step 3 -> Step 2 cleanly SKIPPED
        out = eng.evaluate("Picking up an object", 0.86, delta_sec=0.5, video_timestamp_sec=3.2)
        self.assertEqual(out["snapshot"]["steps"][1]["status"], "SKIPPED")
        self.assertEqual(out["snapshot"]["currentStepIndex"], 2)

        # Pause freezes evaluation
        eng.pause("Cmdr. Rao", "Cabin comms check")
        self.assertEqual(eng.status, "PAUSED")
        paused_out = eng.evaluate("Placing an object", 0.95, delta_sec=10.0, video_timestamp_sec=13.2)
        self.assertEqual(paused_out["snapshot"]["steps"][2]["elapsedSeconds"], 0.0)

        eng.resume("Cmdr. Rao")
        self.assertEqual(eng.status, "IN_PROGRESS")

        # Equipment mismatch on Step 3 triggers DEVIATED
        wrong_hoi = [{"objectLabel": "Sensor_Kit_04", "interactionType": "holding", "confidence": 0.91, "status": "verified"}]
        out = eng.evaluate("Picking up an object", 0.89, interactions=wrong_hoi, delta_sec=1.0, video_timestamp_sec=14.2)
        self.assertEqual(out["snapshot"]["steps"][2]["status"], "DEVIATED")
        self.assertEqual(out["events"][0]["alertCategory"], "Equipment interaction mismatch")

        # Retry Step 3 and complete with correct Bottle_01 HOI
        eng.retry_step("s3", "Cmdr. Rao")
        good_hoi = [{"objectLabel": "Bottle_01", "interactionType": "picking_up", "confidence": 0.92, "status": "verified"}]
        out = eng.evaluate("Picking up an object", 0.90, interactions=good_hoi, delta_sec=2.2, video_timestamp_sec=16.4)
        self.assertEqual(out["snapshot"]["steps"][2]["status"], "COMPLETED")
        self.assertEqual(out["snapshot"]["currentStepIndex"], 3)

        # Step 4 reaches MANUAL_CONFIRMATION_REQUIRED
        place_hoi = [{"objectLabel": "Bottle_01", "interactionType": "placing", "confidence": 0.89, "status": "verified"}]
        out = eng.evaluate("Placing an object", 0.88, interactions=place_hoi, delta_sec=1.5, video_timestamp_sec=18.0)
        self.assertEqual(out["snapshot"]["steps"][3]["status"], "MANUAL_CONFIRMATION_REQUIRED")

        # Operator confirms Step 4 -> audit log preserves original AI status
        snap = eng.confirm_step("s4", "Cmdr. Rao", "Verified bottle locked on deck.")
        self.assertEqual(snap["status"], "COMPLETED")
        self.assertEqual(snap["overallCompletionPct"], 100)
        latest_audit = snap["auditLog"][0]
        self.assertEqual(latest_audit["originalAiStatus"], "MANUAL_CONFIRMATION_REQUIRED")
        self.assertEqual(latest_audit["newStatus"], "COMPLETED")

    def test_waiting_period_and_timeout_and_stateless_helper(self) -> None:
        steps = [
            StepDefinition(step_id="w1", order=1, title="Thermal Soak", expected_activity="Standing", waiting_period_seconds=3.0, min_hold_seconds=1.0, max_duration_seconds=6.0),
        ]
        eng = ExperimentValidationEngine("exp-w", "EXP-W", steps)
        eng.start()
        out = eng.evaluate("Standing", 0.95, delta_sec=2.0)
        self.assertEqual(out["snapshot"]["steps"][0]["status"], "IN_PROGRESS")
        self.assertIn("Waiting period active", out["snapshot"]["steps"][0]["explanation"])

        # Timeout when wrong activity persists beyond max_duration_seconds
        out = eng.evaluate("Walking", 0.9, delta_sec=5.0)
        self.assertEqual(out["snapshot"]["steps"][0]["status"], "DEVIATED")
        self.assertEqual(out["events"][0]["alertCategory"], "Experiment timeout")

        # Stateless compatibility helper
        compat = evaluate_procedure_step("Walking", "Walking", 0.88, 0.72)
        self.assertTrue(compat["matched"])
        self.assertEqual(compat["outcome"], "confirmed")


class TestDatasetAndEvaluationPipeline(unittest.TestCase):
    def test_leak_free_session_split_windows_weights_and_metrics(self) -> None:
        items = [
            {"sessionId": f"sess-{s}", "videoId": f"vid-{s}", "frame": f}
            for s in range(6)
            for f in range(3)
        ]
        splits = split_by_session(items, train_ratio=0.6, val_ratio=0.2, seed=42)
        train_s = {x["sessionId"] for x in splits["train"]}
        val_s = {x["sessionId"] for x in splits["validation"]}
        test_s = {x["sessionId"] for x in splits["test"]}
        # Zero session leakage across train, validation, and test
        self.assertEqual(train_s & val_s, set())
        self.assertEqual(train_s & test_s, set())
        self.assertEqual(val_s & test_s, set())
        self.assertEqual(len(train_s | val_s | test_s), 6)

        windows = build_sliding_windows([[0.1] * 108 for _ in range(50)], window_size=30, stride=10)
        self.assertEqual(len(windows), 3)
        self.assertEqual(len(windows[0]), 30)

        weights = compute_class_weights([0, 0, 0, 1], num_classes=2)
        self.assertGreater(weights[1], weights[0])

        aug = augment_pose_sequence([[0.5, 0.5, 1.0] * 13 + [0.0] * 69 for _ in range(4)])
        self.assertEqual(len(aug), 4)

        ann_report = validate_sequence_annotations(
            [{"activityClass": "Walking", "startFrame": 0, "endFrame": 45}],
            ["Walking", "Standing"],
        )
        self.assertTrue(ann_report["valid"])

        act_metrics = evaluate_activity_predictions([0, 0, 1, 1], [0, 0, 1, 0], ["Walking", "Standing"], avg_latency_ms=25.0)
        self.assertAlmostEqual(act_metrics["accuracy"], 0.75)
        self.assertEqual(act_metrics["estimatedFps"], 40.0)

        val_metrics = evaluate_experiment_validation([
            {"expectedCompletedSteps": ["s1", "s2"], "predictedCompletedSteps": ["s1", "s2"], "expectedDeviation": False, "predictedDeviation": False, "scenarioType": "normal"},
            {"expectedCompletedSteps": ["s1"], "predictedCompletedSteps": ["s1"], "expectedDeviation": True, "predictedDeviation": True, "scenarioType": "out_of_order"},
        ])
        self.assertEqual(val_metrics["sequenceAccuracy"], 1.0)
        self.assertEqual(val_metrics["outOfOrderDetectionRate"], 1.0)
        self.assertEqual(val_metrics["falseDeviationRate"], 0.0)


if __name__ == "__main__":
    unittest.main()
