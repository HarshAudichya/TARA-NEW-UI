"""Structured dataset management, leak-free video/session splitting, sequence windowing, and augmentation.

Directory layout under datasets/activity_recognition/:
  raw_videos/
  annotations/
  extracted_frames/
  pose_sequences/
  interaction_sequences/
  processed/
  train/
  validation/
  test/
  metadata/

Strictly splits by video_id / session_id so frames from the same recording session
NEVER leak across train, validation, and test partitions.
"""

from __future__ import annotations

import json
import os
import random
from dataclasses import dataclass
from typing import Any, Dict, List, Sequence, Tuple

DATASET_SUBDIRS = (
    "raw_videos",
    "annotations",
    "extracted_frames",
    "pose_sequences",
    "interaction_sequences",
    "processed",
    "train",
    "validation",
    "test",
    "metadata",
)


def ensure_dataset_layout(root_dir: str = "datasets/activity_recognition") -> Dict[str, str]:
    """Create standardized dataset folder structure and return path mapping."""
    paths: Dict[str, str] = {"root": os.path.abspath(root_dir)}
    os.makedirs(paths["root"], exist_ok=True)
    for sub in DATASET_SUBDIRS:
        p = os.path.join(paths["root"], sub)
        os.makedirs(p, exist_ok=True)
        paths[sub] = p
    return paths


@dataclass
class SequenceWindowSample:
    video_id: str
    session_id: str
    label: str
    start_frame: int
    end_frame: int
    features: List[List[float]]


def validate_sequence_annotations(annotations: List[Dict[str, Any]], valid_classes: Sequence[str]) -> Dict[str, Any]:
    """Validate sequence annotations for start/end bounds, class validity, and overlap diagnostics."""
    errors: List[str] = []
    warnings: List[str] = []
    class_counts: Dict[str, int] = {c: 0 for c in valid_classes}

    for idx, ann in enumerate(annotations):
        cls = str(ann.get("activityClass", ""))
        sf = int(ann.get("startFrame", ann.get("frameIndex", 0)))
        ef = int(ann.get("endFrame", ann.get("endFrameIndex", sf)))
        if cls not in valid_classes:
            errors.append(f"Annotation #{idx}: unknown activity class '{cls}'.")
        else:
            class_counts[cls] = class_counts.get(cls, 0) + 1
        if sf < 0 or ef < sf:
            errors.append(f"Annotation #{idx}: invalid frame interval [{sf}, {ef}].")
        if ef == sf:
            warnings.append(f"Annotation #{idx}: single-frame interval; multi-frame sequence ranges recommended.")

    return {
        "valid": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
        "classCounts": class_counts,
    }


def split_by_session(
    items: List[Dict[str, Any]],
    train_ratio: float = 0.7,
    val_ratio: float = 0.15,
    seed: int = 42,
) -> Dict[str, List[Dict[str, Any]]]:
    """Partition dataset records by sessionId/videoId so zero frames leak across splits."""
    groups: Dict[str, List[Dict[str, Any]]] = {}
    for item in items:
        key = str(item.get("sessionId") or item.get("videoId") or item.get("filename") or id(item))
        groups.setdefault(key, []).append(item)

    session_keys = list(groups.keys())
    rng = random.Random(seed)
    rng.shuffle(session_keys)

    n = len(session_keys)
    n_train = max(1, int(round(n * train_ratio))) if n >= 3 else max(1, n - 1) if n > 1 else n
    n_val = max(1, int(round(n * val_ratio))) if n >= 3 else (1 if n == 2 else 0)
    if n_train + n_val >= n and n >= 3:
        n_train = max(1, n - 2)
        n_val = 1

    train_keys = set(session_keys[:n_train])
    val_keys = set(session_keys[n_train : n_train + n_val])
    test_keys = set(session_keys[n_train + n_val :])

    return {
        "train": [it for k in train_keys for it in groups[k]],
        "validation": [it for k in val_keys for it in groups[k]],
        "test": [it for k in test_keys for it in groups[k]],
    }


def build_sliding_windows(
    frames: List[List[float]],
    window_size: int = 30,
    stride: int = 10,
) -> List[List[List[float]]]:
    """Slice a T x F sequence into fixed-length sliding windows with edge padding when shorter."""
    if not frames:
        return []
    if len(frames) <= window_size:
        padded = list(frames) + [frames[-1]] * (window_size - len(frames))
        return [padded]
    windows: List[List[List[float]]] = []
    for start in range(0, len(frames) - window_size + 1, max(1, stride)):
        windows.append(frames[start : start + window_size])
    return windows


def compute_class_weights(labels: List[int], num_classes: int) -> List[float]:
    """Inverse-frequency class weights for imbalanced space-station activity datasets."""
    counts = [0] * num_classes
    for y in labels:
        if 0 <= y < num_classes:
            counts[y] += 1
    total = max(1, len(labels))
    weights: List[float] = []
    for c in counts:
        if c == 0:
            weights.append(1.0)
        else:
            weights.append(round(total / (num_classes * c), 4))
    return weights


def augment_pose_sequence(
    sequence: List[List[float]],
    jitter_std: float = 0.015,
    drop_joint_prob: float = 0.05,
    rng: random.Random | None = None,
) -> List[List[float]]:
    """Lightweight pose-sequence augmentation: Gaussian coordinate jitter & random joint dropout."""
    r = rng or random.Random()
    out: List[List[float]] = []
    for frame in sequence:
        vec = list(frame)
        # First 39 values are 13 joints * (x, y, valid_mask)
        for j in range(13):
            base = j * 3
            if base + 2 >= len(vec):
                break
            if vec[base + 2] > 0.5:
                if r.random() < drop_joint_prob:
                    vec[base] = 0.0
                    vec[base + 1] = 0.0
                    vec[base + 2] = 0.0
                else:
                    vec[base] += r.gauss(0.0, jitter_std)
                    vec[base + 1] += r.gauss(0.0, jitter_std)
        out.append(vec)
    return out


def save_split_manifest(root_dir: str, split_data: Dict[str, List[Dict[str, Any]]], classes: List[str]) -> str:
    paths = ensure_dataset_layout(root_dir)
    manifest_path = os.path.join(paths["metadata"], "split_manifest.json")
    payload = {
        "classes": classes,
        "counts": {k: len(v) for k, v in split_data.items()},
        "splits": split_data,
    }
    with open(manifest_path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2)
    return manifest_path
