"""Runtime configuration for the TARA FastAPI Computer Vision & HAR Microservice."""

import os
from dataclasses import dataclass, field
from typing import Dict, List


@dataclass
class ConfidenceThresholdsConfig:
    person: float = float(os.getenv("TARA_MIN_PERSON_CONF", "0.55"))
    object: float = float(os.getenv("TARA_MIN_OBJECT_CONF", "0.50"))
    pose: float = float(os.getenv("TARA_MIN_POSE_CONF", "0.45"))
    activity: float = float(os.getenv("TARA_MIN_ACTIVITY_CONF", "0.72"))
    interaction: float = float(os.getenv("TARA_MIN_HOI_CONF", "0.65"))
    step_verification: float = float(os.getenv("TARA_MIN_VERIFY_CONF", "0.72"))

    def to_dict(self) -> Dict[str, float]:
        return {
            "person": round(self.person, 3),
            "object": round(self.object, 3),
            "pose": round(self.pose, 3),
            "activity": round(self.activity, 3),
            "interaction": round(self.interaction, 3),
            "stepVerification": round(self.step_verification, 3),
        }

    def update(self, patch: Dict[str, float]) -> None:
        key_map = {
            "person": "person",
            "object": "object",
            "pose": "pose",
            "activity": "activity",
            "interaction": "interaction",
            "stepVerification": "step_verification",
            "step_verification": "step_verification",
        }
        for k, val in patch.items():
            attr = key_map.get(k)
            if attr is not None and isinstance(val, (int, float)):
                clamped = max(0.1, min(0.99, float(val)))
                setattr(self, attr, clamped)


@dataclass
class Settings:
    host: str = os.getenv("AI_SERVICE_HOST", "0.0.0.0")
    port: int = int(os.getenv("AI_SERVICE_PORT", "8000"))
    yolo_weights: str = os.getenv("TARA_YOLO_WEIGHTS", "yolov8n.pt")
    temporal_window_size: int = max(30, min(60, int(os.getenv("TARA_TEMPORAL_WINDOW", "30"))))
    frame_sample_stride: int = max(1, int(os.getenv("TARA_FRAME_STRIDE", "1")))
    min_confidence: float = float(os.getenv("TARA_MIN_CONFIDENCE", "0.45"))
    min_activity_duration_sec: float = float(os.getenv("TARA_MIN_ACTIVITY_DURATION", "0.6"))
    max_queue_size: int = max(2, int(os.getenv("TARA_FRAME_QUEUE_SIZE", "6")))
    node_backend_url: str = os.getenv("TARA_BACKEND_URL", "http://localhost:3000")
    active_model_id: str = os.getenv("TARA_ACTIVE_MODEL_ID", "tara-skeleton-tcn-v2-baseline")
    weights_dir: str = os.getenv("TARA_WEIGHTS_DIR", "weights")
    datasets_root: str = os.getenv("TARA_DATASETS_ROOT", "datasets/activity_recognition")
    thresholds: ConfidenceThresholdsConfig = field(default_factory=ConfidenceThresholdsConfig)
    activity_classes: List[str] = field(
        default_factory=lambda: [
            "Standing",
            "Walking",
            "Sitting",
            "Reaching",
            "Bending",
            "Turning",
            "Manipulating equipment",
            "Picking up an object",
            "Placing an object",
            "Operating experimental equipment",
            "Interacting with a control panel",
            "Handling scientific instruments",
            "Idle / Stationary",
        ]
    )


settings = Settings()
