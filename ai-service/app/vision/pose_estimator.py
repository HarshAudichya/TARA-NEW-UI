"""MediaPipe Pose and Hand landmark extraction module."""

from typing import Any, Dict, List
import numpy as np

from app.models.model_registry import model_registry

try:
    import cv2  # type: ignore
    import mediapipe as mp  # type: ignore
except ImportError:
    cv2 = None  # type: ignore
    mp = None  # type: ignore

POSE_LANDMARK_INDEX = {
    "nose": 0,
    "left_shoulder": 11,
    "right_shoulder": 12,
    "left_elbow": 13,
    "right_elbow": 14,
    "left_wrist": 15,
    "right_wrist": 16,
    "left_hip": 23,
    "right_hip": 24,
    "left_knee": 25,
    "right_knee": 26,
    "left_ankle": 27,
    "right_ankle": 28,
}


class PoseAndHandEstimator:
    def __init__(self) -> None:
        self.pose = None
        self.hands = None
        if mp is not None:
            try:
                self.pose = mp.solutions.pose.Pose(
                    static_image_mode=False,
                    model_complexity=1,
                    min_detection_confidence=0.5,
                    min_tracking_confidence=0.5,
                )
                self.hands = mp.solutions.hands.Hands(
                    static_image_mode=False,
                    max_num_hands=2,
                    min_detection_confidence=0.5,
                )
                model_registry.mark_loaded("mediapipe-pose-hands", True)
            except Exception:
                self.pose = None
                self.hands = None

    @property
    def is_ready(self) -> bool:
        return self.pose is not None

    def extract(self, frame_bgr: np.ndarray) -> Dict[str, List[Dict[str, Any]]]:
        pose_points: List[Dict[str, Any]] = []
        left_hand: List[Dict[str, Any]] = []
        right_hand: List[Dict[str, Any]] = []

        if self.pose is None or cv2 is None:
            return {"pose": pose_points, "leftHand": left_hand, "rightHand": right_hand}

        rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
        pose_res = self.pose.process(rgb)
        if pose_res.pose_landmarks:
            lm = pose_res.pose_landmarks.landmark
            for name, idx in POSE_LANDMARK_INDEX.items():
                pt = lm[idx]
                pose_points.append(
                    {
                        "name": name,
                        "x": float(pt.x),
                        "y": float(pt.y),
                        "score": float(pt.visibility),
                    }
                )

        if self.hands is not None:
            hand_res = self.hands.process(rgb)
            if hand_res.multi_hand_landmarks and hand_res.multi_handedness:
                for h_lm, handed in zip(hand_res.multi_hand_landmarks, hand_res.multi_handedness):
                    side = handed.classification[0].label.lower()
                    pts = [
                        {
                            "name": f"lm_{i}",
                            "x": float(p.x),
                            "y": float(p.y),
                            "score": 0.9,
                        }
                        for i, p in enumerate(h_lm.landmark)
                    ]
                    if side == "left":
                        left_hand = pts
                    else:
                        right_hand = pts

        return {"pose": pose_points, "leftHand": left_hand, "rightHand": right_hand}

    def close(self) -> None:
        if self.pose is not None:
            self.pose.close()
        if self.hands is not None:
            self.hands.close()
