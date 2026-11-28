"""Temporal activity recognition classifier combining PyTorch TCN/ST-GCN with kinematic + HOI fusion.

When a trained PyTorch TCN or ST-GCN checkpoint is loaded, uses sequence inference from the
30-60 frame pose + kinematic + object feature buffer. When running in untrained baseline mode,
transparently uses deterministic kinematic + HOI fusion and explicitly labels model_trained=False.
"""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional, Sequence, Tuple

from app.core.config import settings
from app.models.tcn_model import BaseActivityModel, TorchActivityModelWrapper

ACTIVITY_CLASSES = list(settings.activity_classes)


class ActivityClassifier:
    """Combines trained PyTorch TCN/ST-GCN sequence model (when loaded) + deterministic kinematics + HOI."""

    def __init__(
        self,
        model_id: str = settings.active_model_id,
        weights_path: str = "",
        architecture: str = "tcn",
    ) -> None:
        self.model_id = model_id
        self.architecture = architecture
        resolved_path = weights_path or os.path.join(
            settings.weights_dir,
            "tara_stgcn_bas.pt" if architecture == "stgcn" else "tara_skeleton_tcn_v2.pt",
        )
        self.model: BaseActivityModel = TorchActivityModelWrapper(
            model_id=model_id,
            architecture=architecture,
            classes=ACTIVITY_CLASSES,
            checkpoint_path=resolved_path,
            window_size=settings.temporal_window_size,
        )

    @property
    def model_version(self) -> str:
        return self.model.model_version

    @property
    def is_trained_model(self) -> bool:
        return bool(self.model.trained)

    def select_model(self, model_id: str, architecture: str = "tcn", weights_path: str = "") -> Dict[str, Any]:
        self.model_id = model_id
        self.architecture = architecture
        self.model = TorchActivityModelWrapper(
            model_id=model_id,
            architecture=architecture,
            classes=ACTIVITY_CLASSES,
            checkpoint_path=weights_path,
            window_size=settings.temporal_window_size,
        )
        return {
            "modelId": self.model_id,
            "modelVersion": self.model_version,
            "trained": self.is_trained_model,
            "architecture": self.architecture,
        }

    def classify(
        self,
        persons: List[Dict[str, Any]],
        interactions: List[Dict[str, Any]],
        feature_summary: Optional[Dict[str, Any]] = None,
        feature_sequence: Optional[Sequence[Sequence[float]]] = None,
        centroid_velocity: float = 0.0,
    ) -> Tuple[str, float, Dict[str, float]]:
        """Return (activity, confidence, evidence_dict)."""
        fs = feature_summary or {}
        pose_conf = float(fs.get("poseConfidence", 0.0))
        vis_ratio = float(fs.get("visibilityRatio", 0.0))
        max_wrist_spd = float(fs.get("maxWristSpeed", 0.0))
        mean_body_spd = float(fs.get("meanBodySpeed", centroid_velocity))
        torso_tilt = abs(float(fs.get("torsoTilt", 0.0)))
        hand_reach = float(fs.get("handReach", 0.0))
        knee_flex = float(fs.get("kneeFlexion", 1.0))

        primary_hoi = max(interactions, key=lambda i: float(i.get("confidence", 0.0))) if interactions else None
        hoi_conf = float(primary_hoi.get("confidence", 0.0)) if primary_hoi else 0.0
        obj_conf = float(fs.get("nearestObjectConf", 0.0))

        evidence = {
            "poseConfidence": round(pose_conf if pose_conf > 0 else (0.85 if persons else 0.0), 3),
            "objectConfidence": round(obj_conf if obj_conf > 0 else (hoi_conf if primary_hoi else 0.0), 3),
            "interactionConfidence": round(hoi_conf, 3),
            "keypointVisibilityRatio": round(vis_ratio if vis_ratio > 0 else (1.0 if persons else 0.0), 3),
        }

        # 1. If a genuinely trained PyTorch TCN/ST-GCN checkpoint is loaded & window is ready, run neural sequence inference
        if self.model.trained and feature_sequence and len(feature_sequence) >= 5:
            pred = self.model.predict_sequence(feature_sequence)
            return pred.activity, pred.confidence, evidence

        # 2. If no persons are visible, return Idle / Stationary with low confidence
        if not persons:
            return "Idle / Stationary", 0.25, evidence

        # 3. Severe pose occlusion -> uncertain/low-confidence fallback
        if fs and vis_ratio < 0.25:
            return "Standing", 0.32, evidence

        # 4. HOI-informed activity recognition (explicitly leveraging verified/probable interactions)
        if primary_hoi is not None:
            itype = str(primary_hoi.get("interactionType", ""))
            label_lower = str(primary_hoi.get("objectLabel", "")).lower()
            conf = max(0.55, min(0.96, hoi_conf))

            if itype == "operating_panel":
                return "Interacting with a control panel", min(0.96, max(0.76, conf)), evidence
            if itype == "operating_equipment":
                return "Operating experimental equipment", min(0.95, max(0.76, conf)), evidence
            if itype == "picking_up":
                return "Picking up an object", min(0.95, max(0.76, conf)), evidence
            if itype == "placing" or itype == "releasing":
                return "Placing an object", min(0.94, max(0.74, conf)), evidence
            if itype == "manipulating" or itype == "moving":
                if "pipette" in label_lower or "instrument" in label_lower or "spectrometer" in label_lower:
                    return "Handling scientific instruments", min(0.95, max(0.76, conf)), evidence
                return "Manipulating equipment", min(0.95, max(0.76, conf)), evidence
            if itype == "holding":
                return "Picking up an object", min(0.92, max(0.74, conf)), evidence
            if itype in ("reaching", "approaching", "touching"):
                return "Reaching", min(0.90, max(0.70, conf)), evidence

        # 5. Kinematic pose-based activity recognition (no active HOI)
        if torso_tilt > 0.28:
            return "Bending", min(0.91, 0.72 + torso_tilt * 0.4), evidence

        if knee_flex < 0.65 and mean_body_spd < 0.35:
            return "Sitting", min(0.89, 0.74 + (0.65 - knee_flex) * 0.4), evidence

        if centroid_velocity > 0.03 or mean_body_spd > 0.45:
            return "Walking", min(0.93, 0.74 + min(0.18, max(centroid_velocity * 3.0, mean_body_spd * 0.12))), evidence

        if hand_reach > 1.35 or max_wrist_spd > 0.8:
            return "Reaching", min(0.88, 0.70 + min(0.16, hand_reach * 0.08)), evidence

        if mean_body_spd < 0.05 and max_wrist_spd < 0.05 and fs:
            return "Idle / Stationary", 0.78, evidence

        return "Standing", 0.80, evidence
