"""Standardized pose, kinematic, and hand-object temporal feature extraction.

Extracts torso-centered, shoulder-width-normalized spatial keypoints, joint angles,
frame-to-frame velocities & accelerations, body orientation, hand-to-torso relative
coordinates, and nearest-object kinematic context. Handles missing or low-confidence
landmarks gracefully using explicit validity masks rather than corrupting coordinates.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

STANDARD_JOINTS: Tuple[str, ...] = (
    "nose",
    "left_shoulder",
    "right_shoulder",
    "left_elbow",
    "right_elbow",
    "left_wrist",
    "right_wrist",
    "left_hip",
    "right_hip",
    "left_knee",
    "right_knee",
    "left_ankle",
    "right_ankle",
)

# Feature vector dimension:
# 13 joints * 3 (norm_x, norm_y, valid_mask) = 39
# 13 joints * 2 (vx, vy) = 26
# 13 joints * 2 (ax, ay) = 26
# 6 joint angles (left_elbow, right_elbow, left_shoulder, right_shoulder, left_knee, right_knee) = 6
# 5 body orientation & hand-torso features (torso_tilt, facing_dir, l_hand_torso_dist, r_hand_torso_dist, hand_height_ratio) = 5
# 6 hand-object context features (min_dist, dx, dy, obj_speed, obj_conf, has_obj) = 6
FEATURE_DIM = 39 + 26 + 26 + 6 + 5 + 6  # 108


def _angle_deg(a: Tuple[float, float], b: Tuple[float, float], c: Tuple[float, float]) -> float:
    """Compute interior angle at vertex b normalized to [0, 1] (0..180 deg)."""
    ba = (a[0] - b[0], a[1] - b[1])
    bc = (c[0] - b[0], c[1] - b[1])
    mag_a = math.hypot(ba[0], ba[1])
    mag_c = math.hypot(bc[0], bc[1])
    if mag_a < 1e-6 or mag_c < 1e-6:
        return 0.0
    cos_v = max(-1.0, min(1.0, (ba[0] * bc[0] + ba[1] * bc[1]) / (mag_a * mag_c)))
    return math.degrees(math.acos(cos_v)) / 180.0


class TemporalFeatureExtractor:
    """Stateful per-person feature extractor computing normalized pose + kinematic vectors."""

    def __init__(self, min_landmark_conf: float = 0.35) -> None:
        self.min_landmark_conf = min_landmark_conf
        self._prev_positions: Dict[str, Dict[str, Tuple[float, float]]] = {}
        self._prev_velocities: Dict[str, Dict[str, Tuple[float, float]]] = {}
        self._prev_object_centers: Dict[str, Tuple[float, float]] = {}

    def reset(self, track_id: Optional[str] = None) -> None:
        if track_id is None:
            self._prev_positions.clear()
            self._prev_velocities.clear()
            self._prev_object_centers.clear()
        else:
            self._prev_positions.pop(track_id, None)
            self._prev_velocities.pop(track_id, None)

    def extract_frame_features(
        self,
        person: Dict[str, Any],
        objects: List[Dict[str, Any]],
        delta_sec: float = 0.1,
    ) -> Dict[str, Any]:
        """Extract normalized 108-dim feature vector + interpretable kinematic summary."""
        dt = max(0.02, float(delta_sec))
        track_id = str(person.get("trackId", "AST-01"))
        bbox = person.get("bbox", {"x": 0.3, "y": 0.1, "w": 0.3, "h": 0.7})

        raw_pose = {
            str(pt["name"]): (float(pt.get("x", 0.0)), float(pt.get("y", 0.0)), float(pt.get("score", 0.0)))
            for pt in person.get("pose", [])
            if isinstance(pt, dict) and "name" in pt
        }

        # Filter valid landmarks by confidence threshold
        valid_pts: Dict[str, Tuple[float, float]] = {}
        conf_sum = 0.0
        for j in STANDARD_JOINTS:
            if j in raw_pose and raw_pose[j][2] >= self.min_landmark_conf:
                valid_pts[j] = (raw_pose[j][0], raw_pose[j][1])
                conf_sum += raw_pose[j][2]

        visibility_ratio = len(valid_pts) / len(STANDARD_JOINTS)
        mean_pose_conf = conf_sum / max(1, len(valid_pts)) if valid_pts else 0.0

        # Compute torso center and shoulder/bbox scale for translation + scale invariance
        center_candidates = [
            valid_pts[k] for k in ("left_hip", "right_hip", "left_shoulder", "right_shoulder") if k in valid_pts
        ]
        if center_candidates:
            origin_x = sum(p[0] for p in center_candidates) / len(center_candidates)
            origin_y = sum(p[1] for p in center_candidates) / len(center_candidates)
        else:
            origin_x = float(bbox.get("x", 0.3)) + float(bbox.get("w", 0.3)) * 0.5
            origin_y = float(bbox.get("y", 0.1)) + float(bbox.get("h", 0.7)) * 0.5

        if "left_shoulder" in valid_pts and "right_shoulder" in valid_pts:
            ls, rs = valid_pts["left_shoulder"], valid_pts["right_shoulder"]
            scale = max(0.06, math.hypot(ls[0] - rs[0], ls[1] - rs[1]))
        else:
            scale = max(0.08, float(bbox.get("w", 0.25)) * 0.6)

        norm_positions: Dict[str, Tuple[float, float]] = {}
        pos_features: List[float] = []
        for j in STANDARD_JOINTS:
            if j in valid_pts:
                nx = (valid_pts[j][0] - origin_x) / scale
                ny = (valid_pts[j][1] - origin_y) / scale
                nx = max(-5.0, min(5.0, nx))
                ny = max(-5.0, min(5.0, ny))
                norm_positions[j] = (nx, ny)
                pos_features.extend([nx, ny, 1.0])
            else:
                # Missing/occluded joint: zero coordinate + explicit 0.0 validity mask
                pos_features.extend([0.0, 0.0, 0.0])

        # Compute velocities and accelerations for visible joints
        prev_pos = self._prev_positions.get(track_id, {})
        prev_vel = self._prev_velocities.get(track_id, {})
        cur_vel: Dict[str, Tuple[float, float]] = {}
        vel_features: List[float] = []
        acc_features: List[float] = []

        wrist_speeds: List[float] = []
        body_speeds: List[float] = []

        for j in STANDARD_JOINTS:
            if j in norm_positions and j in prev_pos:
                vx = max(-10.0, min(10.0, (norm_positions[j][0] - prev_pos[j][0]) / dt))
                vy = max(-10.0, min(10.0, (norm_positions[j][1] - prev_pos[j][1]) / dt))
                cur_vel[j] = (vx, vy)
                vel_features.extend([vx, vy])
                spd = math.hypot(vx, vy)
                body_speeds.append(spd)
                if "wrist" in j:
                    wrist_speeds.append(spd)
                if j in prev_vel:
                    ax = max(-20.0, min(20.0, (vx - prev_vel[j][0]) / dt))
                    ay = max(-20.0, min(20.0, (vy - prev_vel[j][1]) / dt))
                    acc_features.extend([ax, ay])
                else:
                    acc_features.extend([0.0, 0.0])
            else:
                vel_features.extend([0.0, 0.0])
                acc_features.extend([0.0, 0.0])

        self._prev_positions[track_id] = norm_positions
        self._prev_velocities[track_id] = cur_vel

        # Joint angles
        def safe_angle(j1: str, j2: str, j3: str) -> float:
            if j1 in norm_positions and j2 in norm_positions and j3 in norm_positions:
                return _angle_deg(norm_positions[j1], norm_positions[j2], norm_positions[j3])
            return 0.0

        angle_features = [
            safe_angle("left_shoulder", "left_elbow", "left_wrist"),
            safe_angle("right_shoulder", "right_elbow", "right_wrist"),
            safe_angle("left_hip", "left_shoulder", "left_elbow"),
            safe_angle("right_hip", "right_shoulder", "right_elbow"),
            safe_angle("left_hip", "left_knee", "left_ankle"),
            safe_angle("right_hip", "right_knee", "right_ankle"),
        ]

        # Body orientation & hand-to-torso relative coordinates
        torso_tilt = 0.0
        if "left_shoulder" in norm_positions and "left_hip" in norm_positions:
            dx = norm_positions["left_shoulder"][0] - norm_positions["left_hip"][0]
            dy = norm_positions["left_shoulder"][1] - norm_positions["left_hip"][1]
            torso_tilt = math.atan2(dx, -dy) / math.pi  # [-1, 1]

        facing_dir = 0.0
        if "nose" in norm_positions:
            facing_dir = max(-1.0, min(1.0, norm_positions["nose"][0]))

        l_hand_dist = math.hypot(*norm_positions["left_wrist"]) if "left_wrist" in norm_positions else 0.0
        r_hand_dist = math.hypot(*norm_positions["right_wrist"]) if "right_wrist" in norm_positions else 0.0
        hand_reach = max(l_hand_dist, r_hand_dist)

        hand_height = 0.0
        wrists_y = [norm_positions[k][1] for k in ("left_wrist", "right_wrist") if k in norm_positions]
        if wrists_y:
            hand_height = max(-2.0, min(2.0, sum(wrists_y) / len(wrists_y)))

        body_features = [torso_tilt, facing_dir, l_hand_dist, r_hand_dist, hand_height]

        # Nearest object spatial + velocity context
        hand_raw = [valid_pts[k] for k in ("left_wrist", "right_wrist") if k in valid_pts]
        best_obj_dist = 1.0
        best_dx, best_dy = 0.0, 0.0
        best_obj_speed = 0.0
        best_obj_conf = 0.0
        has_obj = 0.0

        for obj in objects:
            ob = obj.get("bbox", {})
            ocx = float(ob.get("x", 0.0)) + float(ob.get("w", 0.0)) * 0.5
            ocy = float(ob.get("y", 0.0)) + float(ob.get("h", 0.0)) * 0.5
            oid = str(obj.get("trackId", obj.get("label", "OBJ")))
            prev_oc = self._prev_object_centers.get(oid)
            obj_spd = math.hypot((ocx - prev_oc[0]) / dt, (ocy - prev_oc[1]) / dt) if prev_oc else 0.0
            self._prev_object_centers[oid] = (ocx, ocy)

            if hand_raw:
                for hx, hy in hand_raw:
                    d = math.hypot(hx - ocx, hy - ocy)
                    if d < best_obj_dist:
                        best_obj_dist = d
                        best_dx = (ocx - hx) / max(0.05, scale)
                        best_dy = (ocy - hy) / max(0.05, scale)
                        best_obj_speed = min(5.0, obj_spd)
                        best_obj_conf = float(obj.get("confidence", 0.0))
                        has_obj = 1.0

        obj_features = [
            min(1.0, best_obj_dist),
            max(-5.0, min(5.0, best_dx)),
            max(-5.0, min(5.0, best_dy)),
            best_obj_speed,
            best_obj_conf,
            has_obj,
        ]

        vector = pos_features + vel_features + acc_features + angle_features + body_features + obj_features
        assert len(vector) == FEATURE_DIM

        return {
            "vector": vector,
            "visibilityRatio": round(visibility_ratio, 3),
            "poseConfidence": round(mean_pose_conf, 3),
            "maxWristSpeed": round(max(wrist_speeds) if wrist_speeds else 0.0, 3),
            "meanBodySpeed": round(sum(body_speeds) / max(1, len(body_speeds)) if body_speeds else 0.0, 3),
            "torsoTilt": round(torso_tilt, 3),
            "handReach": round(hand_reach, 3),
            "kneeFlexion": round(
                min(a for a in (angle_features[4], angle_features[5]) if a > 0)
                if (angle_features[4] > 0 or angle_features[5] > 0)
                else 1.0,
                3,
            ),
            "nearestObjectDist": round(best_obj_dist, 3),
            "nearestObjectConf": round(best_obj_conf, 3),
        }
