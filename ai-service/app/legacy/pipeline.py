"""Headless orchestration pipeline reproducing DirectCameraPipeline from legacy gui/gui_manager.py."""

import time
from typing import Any, Dict, List, Optional

from app.legacy.ai.activity_recognizer import ActivityRecognizer
from app.legacy.ai.interaction_detector import InteractionDetector
from app.legacy.ai.model_manager import ModelManager
from app.legacy.ai.object_detector import ObjectDetector
from app.legacy.ai.pose_3d_estimator import Pose3DEstimator
from app.legacy.ai.pose_estimator import PoseEstimator
from app.legacy.alerts.alert_manager import AlertManager
from app.legacy.core.camera_manager import CameraManager
from app.legacy.core.experiment_manager import ExperimentManager
from app.legacy.core.video_manager import VideoManager
from app.legacy.dataset.dataset_generator import DatasetGenerator
from app.legacy.logging_system.log_manager import LogManager
from app.legacy.reports.report_generator import MissionReportGenerator
from app.legacy.streaming.stream_manager import StreamManager
from app.legacy.telemetry.bandwidth_telemetry import BandwidthTelemetryTracker
from app.legacy.validation.sequence_validator import SequenceValidator


class LegacyTaraPipeline:
    """Authoritative headless port of DirectCameraPipeline preserving exact execution order & cooldowns."""

    def __init__(
        self,
        config_path: Optional[str] = None,
        log_dir: str = "data/logs",
        dataset_dir: str = "data/dataset",
        video_dir: str = "data/videos",
        enable_os_speech: bool = False,
    ):
        self.pose_estimator = PoseEstimator()
        self.object_detector = ObjectDetector()
        self.interaction_detector = InteractionDetector()
        self.activity_recognizer = ActivityRecognizer(history_size=5)
        self.sequence_validator = SequenceValidator()
        self.alert_manager = AlertManager(cooldown_seconds=2.0, enable_os_speech=enable_os_speech)
        self.camera_manager = CameraManager(auto_start=False)
        self.video_manager = VideoManager(output_dir=video_dir)
        self.dataset_generator = DatasetGenerator(base_dir=dataset_dir, config_path=config_path)
        self.experiment_manager = ExperimentManager(config_path=config_path)
        self.log_manager = LogManager(log_dir=log_dir)
        self.telemetry_tracker = BandwidthTelemetryTracker()
        self.stream_manager = StreamManager()
        self.model_manager = ModelManager()
        self.pose_3d_estimator = Pose3DEstimator()

        self.activity = "Unknown"
        self.confidence = 0.0
        self.interaction_event = "None"
        self.interaction_state = InteractionDetector.NOT_INTERACTING
        self.alert_msg = ""
        self.last_completed_time = 0.0
        self.detections: List[Dict[str, Any]] = []
        self.latest_raw_frame: Any = None
        self._completion_announced = False

    def set_activity_group(self, group_name: str) -> bool:
        ok = self.experiment_manager.set_activity_group(group_name)
        if not ok:
            return False
        self.dataset_generator.set_active_group(group_name)
        self.alert_manager.purge_speech()
        self.activity_recognizer.frame_buffer.clear()
        self.alert_msg = ""
        self.last_completed_time = 0.0
        self.activity = "Unknown"
        self.confidence = 0.0
        self.interaction_event = "None"
        self.interaction_state = InteractionDetector.NOT_INTERACTING
        self._completion_announced = False
        return True

    def reset(self) -> None:
        self.experiment_manager.reset()
        self.activity_recognizer.frame_buffer.clear()
        self.alert_manager.purge_speech()
        self.alert_msg = ""
        self.last_completed_time = 0.0
        self.activity = "Unknown"
        self.confidence = 0.0
        self._completion_announced = False

    def evaluate_structured(
        self,
        landmarks: List[Any],
        detections: List[Dict[str, Any]],
        width: int = 640,
        height: int = 480,
        now_override: Optional[float] = None,
        raw_frame: Any = None,
    ) -> Dict[str, Any]:
        """Runs exact legacy interaction -> activity -> sequence validation -> cooldown/log/alert flow."""
        expected_act = self.experiment_manager.get_expected_activity()
        expected_obj = self.experiment_manager.get_expected_required_object()

        self.detections = detections
        interaction_res = self.interaction_detector.detect_interaction(landmarks, detections, width, height)
        self.interaction_event = interaction_res["interaction_event"]
        self.interaction_state = interaction_res["state"]

        activity, confidence = self.activity_recognizer.predict(landmarks, interaction_res, expected_act)
        self.activity = activity
        self.confidence = confidence

        val_res = self.sequence_validator.validate(expected_act, expected_obj, activity, detections, confidence)
        status_code = val_res["status"]

        now = now_override if now_override is not None else time.time()
        voice_event: Optional[Dict[str, Any]] = None
        log_entry: Optional[Dict[str, Any]] = None
        step_advanced = False

        if status_code == SequenceValidator.CORRECT and now - self.last_completed_time > 1.2:
            step_obj = self.experiment_manager.get_current_step()
            step_id = step_obj["step"] if step_obj and "step" in step_obj else self.experiment_manager.current_idx + 1
            log_entry = self.log_manager.log_event(step_id, expected_act or "", activity, confidence, "COMPLETED")
            triggered = self.alert_manager.trigger_correct_step_alert(activity)
            if triggered:
                voice_event = self.alert_manager.get_latest_voice_event()

            if raw_frame is not None:
                meta = {
                    "step": step_id,
                    "activity_group": self.experiment_manager.activity_manager.get_current_group(),
                    "expected_object": expected_obj,
                    "confidence": confidence,
                    "interaction_event": self.interaction_event,
                    "detected_objects": [d["class"] for d in detections],
                }
                self.dataset_generator.save_sample(activity, raw_frame, meta)

            self.experiment_manager.advance_step()
            step_advanced = True
            self.last_completed_time = now
            self.alert_msg = ""
        elif status_code == SequenceValidator.COMPLETED:
            if not self._completion_announced:
                self._completion_announced = True
                self.alert_manager.trigger_completion_alert()
                voice_event = self.alert_manager.get_latest_voice_event()
            self.alert_msg = ""
        elif status_code == SequenceValidator.OBJECT_MISSING and now - self.last_completed_time > 1.5:
            det_names = [d["class"] for d in detections]
            triggered_msg = self.alert_manager.trigger_missing_object_alert(expected_obj or "", det_names)
            if triggered_msg:
                voice_event = self.alert_manager.get_latest_voice_event()
                if det_names:
                    self.alert_msg = f"WRONG OBJECT: Detected {', '.join(det_names)} (Expected '{expected_obj}')"
                else:
                    self.alert_msg = f"MISSING OBJECT: '{expected_obj}' not detected!"
        elif (
            status_code == SequenceValidator.WRONG_ACTIVITY
            and (now - self.last_completed_time > 1.5)
            and (now - self.alert_manager.last_alert_time > 2.0)
        ):
            step_obj = self.experiment_manager.get_current_step()
            step_id = step_obj["step"] if step_obj and "step" in step_obj else self.experiment_manager.current_idx + 1
            log_entry = self.log_manager.log_event(step_id, expected_act or "", activity, confidence, "OUT_OF_SEQUENCE")
            triggered_msg = self.alert_manager.trigger_wrong_step_alert(expected_act or "", activity)
            if triggered_msg:
                voice_event = self.alert_manager.get_latest_voice_event()
                self.alert_msg = f"WRONG STEP: Detected '{activity}' (Expected '{expected_act}')"

        return {
            "activity": activity,
            "confidence": round(confidence, 3),
            "interaction": interaction_res,
            "detections": detections,
            "validation": val_res,
            "step_advanced": step_advanced,
            "alert_message": self.alert_msg,
            "voice_event": voice_event,
            "log_entry": log_entry,
            "progress": self.experiment_manager.get_progress_info(),
            "telemetry": self.telemetry_tracker.compute_telemetry(width=width, height=height, fps=30.0),
        }

    def process_frame(self, image: Any) -> Dict[str, Any]:
        """Full BGR image frame processing through PoseEstimator + ObjectDetector + evaluate_structured."""
        h, w, _ = image.shape
        self.latest_raw_frame = image.copy()

        landmarks, annotated_image = self.pose_estimator.estimate(image)
        expected_obj = self.experiment_manager.get_expected_required_object()
        detections = self.object_detector.detect(image, landmarks, expected_obj)
        annotated_image = self.object_detector.draw_detections(annotated_image, detections)

        result = self.evaluate_structured(
            landmarks=landmarks,
            detections=detections,
            width=w,
            height=h,
            raw_frame=self.latest_raw_frame,
        )

        if self.video_manager.is_recording:
            self.video_manager.write_frame(annotated_image)

        result["landmarks_count"] = len(landmarks)
        return result

    def generate_html_report(self, operator_name: str = "ISRO Astronaut Crew Payload Specialist") -> str:
        return MissionReportGenerator.generate_html_report(
            experiment_name=self.experiment_manager.activity_manager.get_current_group(),
            steps=self.experiment_manager.steps,
            current_idx=self.experiment_manager.current_idx,
            events=self.log_manager.get_events(),
            operator_name=operator_name,
        )
