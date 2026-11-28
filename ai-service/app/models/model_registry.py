"""Model registry supporting pretrained YOLOv8/MediaPipe and custom PyTorch HAR checkpoints."""

from dataclasses import asdict, dataclass
import os
from typing import Dict, List

from app.core.config import settings


@dataclass
class ModelDescriptor:
    model_id: str
    name: str
    architecture: str
    framework: str
    task: str
    version: str
    weights_path: str
    loaded: bool
    trained: bool
    window_frames: int
    notes: str


class ModelRegistry:
    def __init__(self) -> None:
        tcn_path = os.path.join(settings.weights_dir, "tara_skeleton_tcn_v2.pt")
        stgcn_path = os.path.join(settings.weights_dir, "tara_stgcn_bas.pt")
        tcn_exists = os.path.exists(tcn_path)
        stgcn_exists = os.path.exists(stgcn_path)

        self._models: Dict[str, ModelDescriptor] = {
            "yolov8n-detector": ModelDescriptor(
                model_id="yolov8n-detector",
                name="YOLOv8n Object & Astronaut Detector",
                architecture="detector",
                framework="ultralytics-pytorch",
                task="object_detection",
                version="8.3.49",
                weights_path=settings.yolo_weights,
                loaded=False,
                trained=True,
                window_frames=1,
                notes="Pretrained COCO detector with BAS equipment class remapping.",
            ),
            "mediapipe-pose-hands": ModelDescriptor(
                model_id="mediapipe-pose-hands",
                name="MediaPipe Pose & Hand Landmark Pipeline",
                architecture="pose",
                framework="mediapipe",
                task="pose_and_hand_landmarks",
                version="0.10.18",
                weights_path="builtin",
                loaded=False,
                trained=True,
                window_frames=1,
                notes="Extracts 33 body landmarks + 21 hand landmarks per hand.",
            ),
            "tara-skeleton-tcn-v2-baseline": ModelDescriptor(
                model_id="tara-skeleton-tcn-v2-baseline",
                name="TARA Skeleton TCN v2 (Dilated Residual TCN + Kinematic Fallback)",
                architecture="tcn",
                framework="pytorch",
                task="temporal_activity_recognition",
                version="2.0.0-trained" if tcn_exists else "2.0.0-untrained-baseline",
                weights_path=tcn_path,
                loaded=True,
                trained=tcn_exists,
                window_frames=settings.temporal_window_size,
                notes=(
                    "Loaded custom-trained PyTorch TCN checkpoint."
                    if tcn_exists
                    else "Untrained baseline architecture slot: uses deterministic pose-kinematic + HOI fusion until trained checkpoint is loaded."
                ),
            ),
            "tara-stgcn-custom-slot": ModelDescriptor(
                model_id="tara-stgcn-custom-slot",
                name="TARA ST-GCN Spatio-Temporal Graph Classifier",
                architecture="stgcn",
                framework="pytorch",
                task="temporal_activity_recognition",
                version="2.0.0-trained" if stgcn_exists else "2.0.0-untrained-slot",
                weights_path=stgcn_path,
                loaded=stgcn_exists,
                trained=stgcn_exists,
                window_frames=settings.temporal_window_size,
                notes=(
                    "Loaded custom-trained ST-GCN checkpoint."
                    if stgcn_exists
                    else "Drop-in ST-GCN slot ready for custom weights trained via app/training/train_tcn.py --arch stgcn."
                ),
            ),
        }

    def list_models(self) -> List[dict]:
        return [asdict(m) for m in self._models.values()]

    def get_model(self, model_id: str) -> ModelDescriptor | None:
        return self._models.get(model_id)

    def mark_loaded(self, model_id: str, loaded: bool, trained: bool | None = None) -> None:
        if model_id in self._models:
            self._models[model_id].loaded = loaded
            if trained is not None:
                self._models[model_id].trained = trained


model_registry = ModelRegistry()
