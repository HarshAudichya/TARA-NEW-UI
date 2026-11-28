"""Sliding-window temporal activity smoothing, transition hysteresis, and structured event generation.

Maintains per-person sliding buffers (30-60 frames), applies exponential moving weighting
plus minimum activity duration gating to eliminate rapid label jitter, detects low-confidence
or occlusion uncertainty states, and emits structured ACTIVITY_RECOGNIZED events with
startTimestamp, endTimestamp, duration, evidence, and modelVersion.
"""

from __future__ import annotations

from collections import deque
import math
from typing import Any, Deque, Dict, List, Optional, Tuple


class TemporalActivitySmoother:
    def __init__(
        self,
        window_size: int = 30,
        min_duration_sec: float = 0.6,
        uncertainty_threshold: float = 0.45,
        switch_margin: float = 0.08,
    ) -> None:
        self.window_size = max(3, int(window_size))
        self.min_duration_sec = max(0.0, float(min_duration_sec))
        self.uncertainty_threshold = max(0.1, min(0.95, float(uncertainty_threshold)))
        self.switch_margin = max(0.0, float(switch_margin))
        self._buffer: Deque[Tuple[str, float, float]] = deque(maxlen=self.window_size)
        self._active_activity: Optional[str] = None
        self._active_start_ts: float = 0.0
        self._candidate_activity: Optional[str] = None
        self._candidate_start_ts: float = 0.0
        self._transitions: List[Dict[str, Any]] = []

    def reset(self) -> None:
        self._buffer.clear()
        self._active_activity = None
        self._active_start_ts = 0.0
        self._candidate_activity = None
        self._candidate_start_ts = 0.0
        self._transitions.clear()

    def push(
        self,
        activity: str,
        confidence: float,
        timestamp_sec: float = 0.0,
        evidence: Optional[Dict[str, float]] = None,
        model_version: str = "tara-skeleton-tcn-v2-baseline",
        person_id: str = "AST-01",
    ) -> Dict[str, Any]:
        conf = max(0.0, min(1.0, float(confidence)))
        ts = float(timestamp_sec)
        self._buffer.append((activity, conf, ts))

        weighted: Dict[str, float] = {}
        counts: Dict[str, int] = {}
        total_weight = 0.0
        n = len(self._buffer)

        for idx, (act, c, _t) in enumerate(self._buffer):
            age = n - 1 - idx
            decay = math.exp(-0.12 * age)
            w = c * decay
            weighted[act] = weighted.get(act, 0.0) + w
            counts[act] = counts.get(act, 0) + 1
            total_weight += decay

        best_act = max(weighted, key=lambda k: weighted[k])
        best_score = weighted[best_act] / max(1e-6, total_weight)
        stability = counts[best_act] / n
        warmup = min(1.0, n / 3.0)
        smoothed_conf = min(0.99, best_score * warmup)

        ev = evidence or {}
        pose_conf = float(ev.get("poseConfidence", 1.0))
        vis_ratio = float(ev.get("keypointVisibilityRatio", 1.0))

        is_uncertain = False
        uncertainty_reason = None
        if vis_ratio < 0.3 or pose_conf < 0.3:
            is_uncertain = True
            uncertainty_reason = f"Low pose landmark quality (visibility {round(vis_ratio * 100)}%, pose conf {round(pose_conf * 100)}%)."
        elif smoothed_conf < self.uncertainty_threshold:
            is_uncertain = True
            uncertainty_reason = f"Temporal confidence ({round(smoothed_conf * 100)}%) below certainty floor ({round(self.uncertainty_threshold * 100)}%)."

        changed = False
        previous_activity: Optional[str] = None
        transition_event: Optional[Dict[str, Any]] = None

        if self._active_activity is None:
            self._active_activity = best_act
            self._active_start_ts = ts
        elif best_act != self._active_activity:
            active_score = weighted.get(self._active_activity, 0.0) / max(1e-6, total_weight)
            if self._candidate_activity != best_act:
                self._candidate_activity = best_act
                self._candidate_start_ts = ts

            held_sec = max(0.0, ts - self._candidate_start_ts)
            margin_ok = best_score >= active_score + self.switch_margin or active_score == 0.0
            duration_ok = held_sec >= self.min_duration_sec or (stability >= 0.7 and best_score >= 0.72) or n <= 3

            if margin_ok and duration_ok:
                previous_activity = self._active_activity
                prev_duration = round(max(0.0, ts - self._active_start_ts), 2)
                self._active_activity = best_act
                self._active_start_ts = self._candidate_start_ts
                self._candidate_activity = None
                changed = True
                transition_event = {
                    "personId": person_id,
                    "fromActivity": previous_activity,
                    "toActivity": best_act,
                    "timestampSec": round(ts, 3),
                    "previousDurationSec": prev_duration,
                    "confidence": round(smoothed_conf, 3),
                }
                self._transitions.insert(0, transition_event)
                if len(self._transitions) > 30:
                    self._transitions = self._transitions[:30]
        else:
            self._candidate_activity = None

        reported_act = self._active_activity or best_act
        duration_sec = round(max(0.0, ts - self._active_start_ts), 2)

        structured_event = {
            "type": "ACTIVITY_RECOGNIZED",
            "personId": person_id,
            "activity": reported_act,
            "confidence": round(smoothed_conf, 3),
            "startTimestamp": round(self._active_start_ts, 3),
            "endTimestamp": round(ts, 3),
            "duration": duration_sec,
            "isUncertain": is_uncertain,
            "uncertaintyReason": uncertainty_reason,
            "evidence": {
                "poseConfidence": round(float(ev.get("poseConfidence", 0.0)), 3),
                "objectConfidence": round(float(ev.get("objectConfidence", 0.0)), 3),
                "interactionConfidence": round(float(ev.get("interactionConfidence", 0.0)), 3),
                "temporalStability": round(stability, 3),
                "keypointVisibilityRatio": round(vis_ratio, 3),
            },
            "modelVersion": model_version,
        }

        return {
            "activity": reported_act,
            "confidence": round(smoothed_conf, 3),
            "stability": round(stability, 3),
            "windowFrames": n,
            "durationSec": duration_sec,
            "isUncertain": is_uncertain,
            "uncertaintyReason": uncertainty_reason,
            "changed": changed,
            "previousActivity": previous_activity,
            "transition": transition_event,
            "event": structured_event,
        }

    @property
    def recent_transitions(self) -> List[Dict[str, Any]]:
        return list(self._transitions)


class MultiPersonTemporalEngine:
    """Maintains independent sliding-window smoothers & feature buffers per tracked astronaut ID."""

    def __init__(self, window_size: int = 30, min_duration_sec: float = 0.6) -> None:
        self.window_size = max(3, int(window_size))
        self.min_duration_sec = min_duration_sec
        self._smoothers: Dict[str, TemporalActivitySmoother] = {}
        self._feature_buffers: Dict[str, Deque[List[float]]] = {}

    def push_features(self, person_id: str, feature_vector: List[float]) -> List[List[float]]:
        buf = self._feature_buffers.get(person_id)
        if buf is None:
            buf = deque(maxlen=self.window_size)
            self._feature_buffers[person_id] = buf
        buf.append(feature_vector)
        return list(buf)

    def smooth(
        self,
        person_id: str,
        activity: str,
        confidence: float,
        timestamp_sec: float,
        evidence: Optional[Dict[str, float]] = None,
        model_version: str = "tara-skeleton-tcn-v2-baseline",
        uncertainty_threshold: float = 0.45,
    ) -> Dict[str, Any]:
        smoother = self._smoothers.get(person_id)
        if smoother is None:
            smoother = TemporalActivitySmoother(
                window_size=self.window_size,
                min_duration_sec=self.min_duration_sec,
                uncertainty_threshold=uncertainty_threshold,
            )
            self._smoothers[person_id] = smoother
        return smoother.push(
            activity=activity,
            confidence=confidence,
            timestamp_sec=timestamp_sec,
            evidence=evidence,
            model_version=model_version,
            person_id=person_id,
        )

    def reset(self, person_id: Optional[str] = None) -> None:
        if person_id is None:
            self._smoothers.clear()
            self._feature_buffers.clear()
        else:
            self._smoothers.pop(person_id, None)
            self._feature_buffers.pop(person_id, None)
