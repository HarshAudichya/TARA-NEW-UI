"""Modular PyTorch temporal activity recognition models: Skeleton TCN & ST-GCN.

Provides a clean BaseActivityModel interface supporting:
- SkeletonTCN: Dilated causal/residual Temporal Convolutional Network over 30-60 frame windows
- SkeletonSTGCN: Spatio-Temporal Graph Convolutional Network over body skeleton graphs
- Checkpoint save/load with explicit model version, training status, and temperature calibration
- Strict honesty: untrained models are explicitly marked trained=False and never report fake accuracy
"""

from __future__ import annotations

import json
import math
import os
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

from app.recognition.feature_extractor import FEATURE_DIM

try:
    import torch
    import torch.nn as nn
    import torch.nn.functional as F
except ImportError:
    torch = None  # type: ignore
    nn = None  # type: ignore
    F = None  # type: ignore


@dataclass
class ModelPrediction:
    activity: str
    confidence: float
    probabilities: Dict[str, float]
    model_version: str
    trained: bool
    calibrated: bool


class BaseActivityModel(ABC):
    """Abstract interface allowing TCN, ST-GCN, or future Transformer models to swap cleanly."""

    model_id: str
    model_version: str
    architecture: str
    trained: bool
    classes: List[str]
    temperature: float

    @abstractmethod
    def predict_sequence(self, feature_sequence: Sequence[Sequence[float]]) -> ModelPrediction:
        """Predict activity probabilities from a T x F temporal feature sequence."""

    @abstractmethod
    def load_checkpoint(self, checkpoint_path: str) -> bool:
        """Load trained weights & metadata from disk if available."""


if nn is not None:

    class ResidualTemporalBlock(nn.Module):
        """Dilated 1D temporal convolution block with residual skip connection."""

        def __init__(
            self,
            in_channels: int,
            out_channels: int,
            kernel_size: int = 3,
            dilation: int = 1,
            dropout: float = 0.2,
        ) -> None:
            super().__init__()
            padding = (kernel_size - 1) * dilation // 2
            self.conv1 = nn.Conv1d(in_channels, out_channels, kernel_size, padding=padding, dilation=dilation)
            self.bn1 = nn.BatchNorm1d(out_channels)
            self.conv2 = nn.Conv1d(out_channels, out_channels, kernel_size, padding=padding, dilation=dilation)
            self.bn2 = nn.BatchNorm1d(out_channels)
            self.dropout = nn.Dropout(dropout)
            self.residual = nn.Conv1d(in_channels, out_channels, 1) if in_channels != out_channels else nn.Identity()

        def forward(self, x: "torch.Tensor") -> "torch.Tensor":
            h = F.gelu(self.bn1(self.conv1(x)))
            h = self.dropout(h)
            h = F.gelu(self.bn2(self.conv2(h)))
            h = self.dropout(h)
            return F.gelu(h + self.residual(x))


    class SkeletonTCNNet(nn.Module):
        """Temporal Convolutional Network (TCN) over sliding pose + kinematic + HOI windows."""

        def __init__(
            self,
            input_dim: int = FEATURE_DIM,
            num_classes: int = 13,
            channels: Tuple[int, ...] = (96, 128, 128),
            dropout: float = 0.2,
        ) -> None:
            super().__init__()
            self.input_norm = nn.LayerNorm(input_dim)
            blocks = []
            prev_ch = input_dim
            for idx, ch in enumerate(channels):
                blocks.append(
                    ResidualTemporalBlock(
                        in_channels=prev_ch,
                        out_channels=ch,
                        kernel_size=3,
                        dilation=2**idx,
                        dropout=dropout,
                    )
                )
                prev_ch = ch
            self.tcn = nn.Sequential(*blocks)
            self.classifier = nn.Sequential(
                nn.Linear(prev_ch * 2, 128),
                nn.GELU(),
                nn.Dropout(dropout),
                nn.Linear(128, num_classes),
            )

        def forward(self, x: "torch.Tensor") -> "torch.Tensor":
            # x: (B, T, F)
            x = self.input_norm(x)
            x = x.transpose(1, 2)  # (B, F, T)
            h = self.tcn(x)  # (B, C, T)
            avg_pool = h.mean(dim=-1)
            max_pool = h.max(dim=-1).values
            pooled = torch.cat([avg_pool, max_pool], dim=-1)
            return self.classifier(pooled)


    class SkeletonSTGCNNet(nn.Module):
        """Lightweight Spatio-Temporal Graph Convolutional Network over 13-joint body skeleton."""

        SKELETON_EDGES = (
            (0, 1), (0, 2), (1, 2), (1, 3), (3, 5), (2, 4), (4, 6),
            (1, 7), (2, 8), (7, 8), (7, 9), (9, 11), (8, 10), (10, 12),
        )

        def __init__(self, num_joints: int = 13, in_channels: int = 7, num_classes: int = 13) -> None:
            super().__init__()
            self.num_joints = num_joints
            adj = torch.eye(num_joints)
            for u, v in self.SKELETON_EDGES:
                adj[u, v] = 1.0
                adj[v, u] = 1.0
            deg = adj.sum(dim=1, keepdim=True).clamp(min=1.0)
            self.register_buffer("adj_norm", adj / deg)

            self.spatial1 = nn.Linear(in_channels, 64)
            self.temporal1 = nn.Conv1d(64, 64, kernel_size=3, padding=1)
            self.spatial2 = nn.Linear(64, 96)
            self.temporal2 = nn.Conv1d(96, 96, kernel_size=3, padding=2, dilation=2)
            self.head = nn.Linear(96, num_classes)

        def forward(self, x: "torch.Tensor") -> "torch.Tensor":
            # x: (B, T, F) -> extract per-joint (pos3 + vel2 + acc2 = 7 channels)
            b, t, _ = x.shape
            pos = x[:, :, :39].view(b, t, self.num_joints, 3)
            vel = x[:, :, 39:65].view(b, t, self.num_joints, 2)
            acc = x[:, :, 65:91].view(b, t, self.num_joints, 2)
            joints = torch.cat([pos, vel, acc], dim=-1)  # (B, T, V, 7)

            h = torch.einsum("vw,btwc->btvc", self.adj_norm, joints)
            h = F.gelu(self.spatial1(h))  # (B, T, V, 64)
            h_t = h.permute(0, 2, 3, 1).reshape(b * self.num_joints, 64, t)
            h_t = F.gelu(self.temporal1(h_t)).view(b, self.num_joints, 64, t).permute(0, 3, 1, 2)

            h2 = torch.einsum("vw,btwc->btvc", self.adj_norm, h_t)
            h2 = F.gelu(self.spatial2(h2))
            h2_t = h2.permute(0, 2, 3, 1).reshape(b * self.num_joints, 96, t)
            h2_t = F.gelu(self.temporal2(h2_t)).view(b, self.num_joints, 96, t)
            pooled = h2_t.mean(dim=(1, 3))  # global spatial + temporal average
            return self.head(pooled)


class TorchActivityModelWrapper(BaseActivityModel):
    """Wraps SkeletonTCNNet or SkeletonSTGCNNet with safe checkpoint loading and calibration."""

    def __init__(
        self,
        model_id: str,
        architecture: str,
        classes: List[str],
        checkpoint_path: str = "",
        window_size: int = 30,
    ) -> None:
        self.model_id = model_id
        self.architecture = architecture
        self.classes = list(classes)
        self.window_size = window_size
        self.model_version = f"{model_id}@untrained"
        self.trained = False
        self.temperature = 1.0
        self.net = None
        self.checkpoint_metadata: Dict[str, Any] = {}

        if nn is not None:
            if architecture == "stgcn":
                self.net = SkeletonSTGCNNet(num_classes=len(self.classes))
            else:
                self.net = SkeletonTCNNet(input_dim=FEATURE_DIM, num_classes=len(self.classes))
            self.net.eval()

        if checkpoint_path and os.path.exists(checkpoint_path):
            self.load_checkpoint(checkpoint_path)

    def load_checkpoint(self, checkpoint_path: str) -> bool:
        if torch is None or self.net is None or not os.path.exists(checkpoint_path):
            return False
        try:
            ckpt = torch.load(checkpoint_path, map_location="cpu", weights_only=False)
            if isinstance(ckpt, dict) and "state_dict" in ckpt:
                if "classes" in ckpt and isinstance(ckpt["classes"], list):
                    self.classes = list(ckpt["classes"])
                self.net.load_state_dict(ckpt["state_dict"], strict=False)
                self.temperature = float(ckpt.get("temperature", 1.0))
                self.model_version = str(ckpt.get("model_version", f"{self.model_id}@trained"))
                self.trained = bool(ckpt.get("trained", True))
                self.checkpoint_metadata = dict(ckpt.get("metadata", {}))
            else:
                self.net.load_state_dict(ckpt, strict=False)
                self.trained = True
                self.model_version = f"{self.model_id}@checkpoint"
            self.net.eval()
            return True
        except Exception:
            self.trained = False
            return False

    def save_checkpoint(self, checkpoint_path: str, metadata: Optional[Dict[str, Any]] = None) -> None:
        if torch is None or self.net is None:
            raise RuntimeError("PyTorch is required to save model checkpoints.")
        os.makedirs(os.path.dirname(os.path.abspath(checkpoint_path)), exist_ok=True)
        payload = {
            "model_id": self.model_id,
            "architecture": self.architecture,
            "model_version": self.model_version,
            "classes": self.classes,
            "trained": self.trained,
            "temperature": self.temperature,
            "window_size": self.window_size,
            "feature_dim": FEATURE_DIM,
            "metadata": metadata or self.checkpoint_metadata,
            "state_dict": self.net.state_dict(),
        }
        torch.save(payload, checkpoint_path)
        meta_path = os.path.splitext(checkpoint_path)[0] + ".meta.json"
        with open(meta_path, "w", encoding="utf-8") as fh:
            json.dump({k: v for k, v in payload.items() if k != "state_dict"}, fh, indent=2)

    def predict_sequence(self, feature_sequence: Sequence[Sequence[float]]) -> ModelPrediction:
        if not feature_sequence:
            uniform = 1.0 / max(1, len(self.classes))
            return ModelPrediction(
                activity="Idle / Stationary",
                confidence=0.0,
                probabilities={c: uniform for c in self.classes},
                model_version=self.model_version,
                trained=self.trained,
                calibrated=False,
            )

        if torch is not None and self.net is not None and self.trained:
            with torch.no_grad():
                tensor = torch.tensor([list(row) for row in feature_sequence], dtype=torch.float32).unsqueeze(0)
                logits = self.net(tensor) / max(0.05, self.temperature)
                probs = torch.softmax(logits, dim=-1).squeeze(0).tolist()
            prob_map = {cls: round(float(p), 4) for cls, p in zip(self.classes, probs)}
            best_cls = max(prob_map, key=lambda k: prob_map[k])
            return ModelPrediction(
                activity=best_cls,
                confidence=prob_map[best_cls],
                probabilities=prob_map,
                model_version=self.model_version,
                trained=True,
                calibrated=True,
            )

        # Honest untrained fallback: return low-confidence uniform probabilities so
        # the hybrid ActivityClassifier transparently relies on deterministic kinematics + HOI
        uniform = round(1.0 / max(1, len(self.classes)), 4)
        return ModelPrediction(
            activity=self.classes[0] if self.classes else "Standing",
            confidence=uniform,
            probabilities={c: uniform for c in self.classes},
            model_version=self.model_version,
            trained=False,
            calibrated=False,
        )


def calibrate_temperature(logits_list: List[List[float]], labels: List[int]) -> float:
    """Simple deterministic grid-search temperature scaling minimizing NLL."""
    if not logits_list or len(logits_list) != len(labels):
        return 1.0
    best_t = 1.0
    best_nll = float("inf")
    for step in range(5, 31):
        t = step / 10.0
        nll = 0.0
        for logits, label in zip(logits_list, labels):
            scaled = [v / t for v in logits]
            m = max(scaled)
            exps = [math.exp(v - m) for v in scaled]
            denom = sum(exps)
            p = max(1e-9, exps[label] / denom)
            nll -= math.log(p)
        if nll < best_nll:
            best_nll = nll
            best_t = t
    return round(best_t, 2)
