"""Unit tests verifying authoritative legacy TARA Python modules integrated in /ai-service/app/legacy/."""

import os
import sys
import tempfile
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.legacy.ai.activity_recognizer import ActivityRecognizer
from app.legacy.ai.interaction_detector import InteractionDetector
from app.legacy.ai.model_manager import ModelManager
from app.legacy.ai.object_detector import ObjectDetector
from app.legacy.ai.pose_3d_estimator import Pose3DEstimator
from app.legacy.alerts.alert_manager import AlertManager
from app.legacy.core.activity_manager import ActivityManager
from app.legacy.core.experiment_manager import ExperimentManager
from app.legacy.logging_system.log_manager import LogManager
from app.legacy.pipeline import LegacyTaraPipeline
from app.legacy.reports.report_generator import MissionReportGenerator
from app.legacy.telemetry.bandwidth_telemetry import BandwidthTelemetryTracker
from app.legacy.validation.sequence_validator import SequenceValidator


def _make_standing_landmarks(lw_y=0.55, rw_y=0.55, lw_x=0.35, rw_x=0.65, vis=0.95):
    pts = [SimpleNamespace(x=0.5, y=0.5, visibility=vis) for _ in range(33)]
    pts[0] = SimpleNamespace(x=0.5, y=0.20, visibility=vis)   # nose
    pts[11] = SimpleNamespace(x=0.40, y=0.35, visibility=vis) # left_shoulder
    pts[12] = SimpleNamespace(x=0.60, y=0.35, visibility=vis) # right_shoulder
    pts[15] = SimpleNamespace(x=lw_x, y=lw_y, visibility=vis) # left_wrist
    pts[16] = SimpleNamespace(x=rw_x, y=rw_y, visibility=vis) # right_wrist
    pts[23] = SimpleNamespace(x=0.43, y=0.58, visibility=vis) # left_hip
    pts[24] = SimpleNamespace(x=0.57, y=0.58, visibility=vis) # right_hip
    pts[25] = SimpleNamespace(x=0.43, y=0.80, visibility=vis) # left_knee
    pts[26] = SimpleNamespace(x=0.57, y=0.80, visibility=vis) # right_knee
    return pts


class TestLegacyTaraIntegration(unittest.TestCase):
    def test_activity_and_experiment_managers_load_all_9_groups(self):
        am = ActivityManager()
        groups = am.get_activity_groups()
        self.assertEqual(len(groups), 9)
        self.assertIn("Basic Human Activities", groups)
        self.assertIn("Multi-Object Experiment", groups)
        self.assertIn("ISRO Red & Yellow Box BAS Experiment", groups)

        em = ExperimentManager()
        self.assertTrue(em.set_activity_group("ISRO Red & Yellow Box BAS Experiment"))
        self.assertEqual(len(em.steps), 7)
        self.assertEqual(em.get_expected_activity(), "Approach Outer Box")
        self.assertEqual(em.get_expected_required_object(), "Box")

        self.assertTrue(em.set_activity_group("Multi-Object Experiment"))
        self.assertEqual(len(em.steps), 9)
        self.assertEqual(em.get_expected_activity(), "Pick Up Phone")
        self.assertEqual(em.get_expected_required_object(), "Phone")

    def test_interaction_detector_thresholds(self):
        detector = InteractionDetector()
        lms = _make_standing_landmarks(rw_x=0.50, rw_y=0.50)

        # Center at (0.50, 0.50) -> distance 0.0 < 0.09 => HOLDING_OBJECT
        res_hold = detector.detect_interaction(lms, [{"class": "Red Box", "bbox": [270, 190, 100, 100]}], 640, 480)
        self.assertEqual(res_hold["state"], InteractionDetector.HOLDING_OBJECT)
        self.assertEqual(res_hold["interaction_event"], "Holding Red Box")

        # Distance ~0.11 (< 0.14) => TOUCHING_OBJECT
        res_touch = detector.detect_interaction(lms, [{"class": "Red Box", "bbox": [340, 190, 100, 100]}], 640, 480)
        self.assertEqual(res_touch["state"], InteractionDetector.TOUCHING_OBJECT)

        # Distance ~0.22 (< 0.28) => NEAR_OBJECT
        res_near = detector.detect_interaction(lms, [{"class": "Red Box", "bbox": [410, 190, 100, 100]}], 640, 480)
        self.assertEqual(res_near["state"], InteractionDetector.NEAR_OBJECT)

    def test_activity_recognizer_pose_and_isro_rules(self):
        rec = ActivityRecognizer()
        act, conf = rec.predict([])
        self.assertEqual(act, "Unknown")
        self.assertEqual(conf, 0.0)

        # Hands together (< 0.18)
        lms_together = _make_standing_landmarks(lw_x=0.48, rw_x=0.52, lw_y=0.50, rw_y=0.50)
        act, conf = rec.predict(lms_together)
        self.assertEqual(act, "Hands Together")
        self.assertAlmostEqual(conf, 0.94)

        # ISRO step context
        rec2 = ActivityRecognizer()
        lms = _make_standing_landmarks()
        act, conf = rec2.predict(lms, None, expected_step="Extract Red Box")
        self.assertEqual(act, "Extract Red Box")
        self.assertAlmostEqual(conf, 0.95)

    def test_sequence_validator_all_states(self):
        sv = SequenceValidator()
        self.assertEqual(
            sv.validate("Extract Red Box", "Red Box", "Extract Red Box", [{"class": "Red Box"}], 0.95)["status"],
            SequenceValidator.CORRECT,
        )
        self.assertEqual(
            sv.validate("Extract Red Box", "Red Box", "Extract Red Box", [{"class": "Yellow Box"}], 0.95)["status"],
            SequenceValidator.OBJECT_MISSING,
        )
        self.assertEqual(
            sv.validate("Extract Red Box", "Red Box", "Stand", [{"class": "Red Box"}], 0.95)["status"],
            SequenceValidator.WRONG_ACTIVITY,
        )
        self.assertEqual(
            sv.validate("Extract Red Box", "Red Box", "Unknown", [{"class": "Red Box"}], 0.20)["status"],
            SequenceValidator.WAITING,
        )
        self.assertEqual(
            sv.validate(None, None, "Stand", [], 0.95)["status"],
            SequenceValidator.COMPLETED,
        )

    def test_headless_pipeline_step_progression_and_reports(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            pipe = LegacyTaraPipeline(
                log_dir=os.path.join(tmpdir, "logs"),
                dataset_dir=os.path.join(tmpdir, "dataset"),
                video_dir=os.path.join(tmpdir, "videos"),
                enable_os_speech=False,
            )
            self.assertTrue(pipe.set_activity_group("ISRO Red & Yellow Box BAS Experiment"))
            lms = _make_standing_landmarks(rw_x=0.5, rw_y=0.5)

            # Step 1 missing Box -> OBJECT_MISSING
            out_miss = pipe.evaluate_structured(lms, [], 640, 480, now_override=10.0)
            self.assertEqual(out_miss["validation"]["status"], SequenceValidator.OBJECT_MISSING)
            self.assertEqual(pipe.experiment_manager.current_idx, 0)

            # Step 1 with Box -> CORRECT + advances to step 2
            out_ok = pipe.evaluate_structured(
                lms, [{"class": "Box", "bbox": [270, 190, 100, 100], "confidence": 0.92}], 640, 480, now_override=12.0
            )
            self.assertEqual(out_ok["validation"]["status"], SequenceValidator.CORRECT)
            self.assertTrue(out_ok["step_advanced"])
            self.assertEqual(pipe.experiment_manager.current_idx, 1)
            self.assertEqual(len(pipe.log_manager.get_events()), 1)

            html = pipe.generate_html_report()
            self.assertIn("TARA", html)
            self.assertIn("ISRO Red &amp; Yellow Box BAS Experiment", html)
            self.assertIn("COMPLETED", html)

    def test_telemetry_alerts_models_and_optional_hsv(self):
        tracker = BandwidthTelemetryTracker()
        t = tracker.compute_telemetry(width=640, height=480, fps=30.0)
        self.assertGreater(t["raw_video_rate_mb_s"], 10.0)
        self.assertGreater(t["data_saved_pct"], 99.0)

        am = AlertManager(cooldown_seconds=0.1, enable_os_speech=False)
        am.trigger_correct_step_alert("Open Outer Box")
        ev = am.get_latest_voice_event()
        self.assertIsNotNone(ev)
        self.assertIn("Open Outer Box", ev["message"])

        self.assertIn("mode", ModelManager().get_status())
        self.assertFalse(Pose3DEstimator().estimate_3d(None)["enabled"])

        # Conditional OpenCV/NumPy HSV color classification check
        try:
            import cv2  # noqa: F401
            import numpy as np
            det = ObjectDetector()
            red_roi = np.zeros((100, 100, 3), dtype=np.uint8)
            red_roi[:, :] = (0, 0, 255)
            self.assertEqual(det.classify_box_color(red_roi), "Red Box")
            yellow_roi = np.zeros((100, 100, 3), dtype=np.uint8)
            yellow_roi[:, :] = (0, 255, 255)
            self.assertEqual(det.classify_box_color(yellow_roi), "Yellow Box")
        except ImportError:
            pass


if __name__ == "__main__":
    unittest.main()
