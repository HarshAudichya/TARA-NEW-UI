"""Modular Human-Object Interaction (HOI) Recognition Engine.

Explicitly rejects naive bounding-box overlap. Uses:
- Hand/wrist keypoint proximity to object center & scaled object radius
- Wrist velocity & approach/recede distance trends
- Object displacement & hand-object co-motion velocity alignment
- Person track identity & multi-person closest-actor disambiguation
- Body orientation (facing/leaning toward object)
- Temporal consistency (dwell duration & start/end timestamps)
- Object detection confidence gating

Supports interaction types:
  approaching, reaching, touching, picking_up, holding, moving,
  placing, operating_equipment, releasing, manipulating, operating_panel
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple


class InteractionTrackerState:
    """Maintains per (person, object) kinematic & dwell history across frames."""

    def __init__(self) -> None:
        self.dwell_sec: Dict[str, float] = {}
        self.start_ts: Dict[str, float] = {}
        self.prev_dist: Dict[str, float] = {}
        self.prev_hand_pos: Dict[str, Tuple[float, float]] = {}
        self.prev_obj_pos: Dict[str, Tuple[float, float]] = {}

    def reset(self) -> None:
        self.dwell_sec.clear()
        self.start_ts.clear()
        self.prev_dist.clear()
        self.prev_hand_pos.clear()
        self.prev_obj_pos.clear()


def _extract_valid_hands(person: Dict[str, Any], min_pose_conf: float = 0.35) -> List[Tuple[float, float, float]]:
    pts: List[Tuple[float, float, float]] = []
    for key in ("leftHand", "rightHand"):
        for lm in person.get(key, []):
            score = float(lm.get("score", 0.0))
            if score >= min_pose_conf:
                pts.append((float(lm["x"]), float(lm["y"]), score))
    for lm in person.get("pose", []):
        name = str(lm.get("name", ""))
        score = float(lm.get("score", 0.0))
        if "wrist" in name and score >= min_pose_conf:
            pts.append((float(lm["x"]), float(lm["y"]), score))
    return pts


def _body_orientation_bonus(person: Dict[str, Any], obj_cx: float, min_pose_conf: float) -> float:
    pose = {str(p["name"]): p for p in person.get("pose", []) if float(p.get("score", 0.0)) >= min_pose_conf}
    if "nose" in pose and "left_shoulder" in pose and "right_shoulder" in pose:
        torso_x = (float(pose["left_shoulder"]["x"]) + float(pose["right_shoulder"]["x"])) * 0.5
        facing_dir = float(pose["nose"]["x"]) - torso_x
        obj_dir = obj_cx - torso_x
        if facing_dir * obj_dir >= 0 or abs(obj_dir) < 0.25:
            return 0.08
        return -0.04
    return 0.03


def evaluate_interactions(
    persons: List[Dict[str, Any]],
    objects: List[Dict[str, Any]],
    dwell_state: Dict[str, float] | InteractionTrackerState,
    delta_sec: float,
    timestamp_sec: float = 0.0,
    min_object_conf: float = 0.45,
    min_pose_conf: float = 0.35,
    min_hoi_conf: float = 0.65,
) -> List[Dict[str, Any]]:
    """Evaluate all person-object pairs with kinematic co-motion & multi-person disambiguation."""
    # Support both upgraded InteractionTrackerState and legacy Dict[str, float]
    if isinstance(dwell_state, InteractionTrackerState):
        tracker = dwell_state
    else:
        tracker = InteractionTrackerState()
        tracker.dwell_sec = dwell_state

    dt = max(0.05, float(delta_sec))
    interactions: List[Dict[str, Any]] = []
    seen_keys = set()

    # Pre-filter valid objects by confidence
    valid_objects = [o for o in objects if float(o.get("confidence", 0.0)) >= min_object_conf]

    # For each object, find the best-matching person per pair while avoiding false attribution
    for obj in valid_objects:
        ob = obj.get("bbox", {"x": 0.0, "y": 0.0, "w": 0.1, "h": 0.1})
        ocx = float(ob["x"]) + float(ob["w"]) * 0.5
        ocy = float(ob["y"]) + float(ob["h"]) * 0.5
        oid = str(obj.get("trackId", "OBJ-01"))
        obj_conf = float(obj.get("confidence", 0.8))
        obj_radius = max(0.05, math.hypot(float(ob["w"]), float(ob["h"])) * 0.55)
        contact_thresh = obj_radius * 1.15
        reach_thresh = obj_radius + 0.16
        approach_thresh = obj_radius + 0.28

        prev_obj = tracker.prev_obj_pos.get(oid)
        obj_vx = (ocx - prev_obj[0]) / dt if prev_obj else 0.0
        obj_vy = (ocy - prev_obj[1]) / dt if prev_obj else 0.0
        obj_speed = math.hypot(obj_vx, obj_vy)
        tracker.prev_obj_pos[oid] = (ocx, ocy)

        # Evaluate each person against this object; when multiple people are near,
        # prioritize the person whose hand is closest & moving with the object
        candidates: List[Tuple[float, Dict[str, Any]]] = []

        for person in persons:
            pid = str(person.get("trackId", "AST-01"))
            hands = _extract_valid_hands(person, min_pose_conf=min_pose_conf)
            if not hands:
                # Explicitly refuse naive bbox overlap when hands/wrists are occluded or missing!
                continue

            nearest = min(hands, key=lambda h: math.hypot(h[0] - ocx, h[1] - ocy))
            min_dist = math.hypot(nearest[0] - ocx, nearest[1] - ocy)
            avg_hand_conf = sum(h[2] for h in hands) / len(hands)
            key = f"{pid}::{oid}"

            prev_d = tracker.prev_dist.get(key)
            dist_delta = (min_dist - prev_d) if prev_d is not None else 0.0
            is_closing = dist_delta < -0.012
            is_receding = dist_delta > 0.015

            prev_h = tracker.prev_hand_pos.get(key)
            hand_vx = (nearest[0] - prev_h[0]) / dt if prev_h else 0.0
            hand_vy = (nearest[1] - prev_h[1]) / dt if prev_h else 0.0
            wrist_speed = math.hypot(hand_vx, hand_vy)

            tracker.prev_dist[key] = min_dist
            tracker.prev_hand_pos[key] = (nearest[0], nearest[1])

            co_motion = 0.0
            if wrist_speed > 0.015 and obj_speed > 0.012:
                dot = hand_vx * obj_vx + hand_vy * obj_vy
                cos_sim = dot / max(1e-6, wrist_speed * obj_speed)
                spd_ratio = min(wrist_speed, obj_speed) / max(wrist_speed, obj_speed)
                co_motion = max(0.0, cos_sim) * spd_ratio

            prev_dur = tracker.dwell_sec.get(key, 0.0)
            orient_bonus = _body_orientation_bonus(person, ocx, min_pose_conf)

            # Check releasing (just left contact after holding)
            if min_dist > reach_thresh:
                if prev_dur >= 0.8 and min_dist <= approach_thresh and is_receding:
                    seen_keys.add(key)
                    start_t = tracker.start_ts.get(key, max(0.0, timestamp_sec - prev_dur))
                    conf = min(0.92, 0.56 + obj_conf * 0.2 + avg_hand_conf * 0.16)
                    candidates.append(
                        (
                            min_dist,
                            {
                                "personId": pid,
                                "personTrackId": pid,
                                "objectId": oid,
                                "objectTrackId": oid,
                                "objectLabel": obj.get("label", "Equipment"),
                                "interaction": "releasing",
                                "interactionType": "releasing",
                                "spatialRelation": "surface_release",
                                "distanceNorm": round(min_dist, 4),
                                "durationSec": round(prev_dur, 2),
                                "coMotionScore": round(co_motion, 3),
                                "wristSpeed": round(wrist_speed, 3),
                                "objectSpeed": round(obj_speed, 3),
                                "confidence": round(conf, 3),
                                "status": "probable",
                                "startTimestamp": round(start_t, 3),
                                "endTimestamp": round(timestamp_sec, 3),
                            },
                        )
                    )
                    tracker.dwell_sec[key] = 0.0
                    continue

                if min_dist <= approach_thresh and is_closing:
                    seen_keys.add(key)
                    if key not in tracker.start_ts:
                        tracker.start_ts[key] = timestamp_sec
                    dur = prev_dur + dt
                    tracker.dwell_sec[key] = dur
                    approach_score = max(0.0, 1.0 - min_dist / approach_thresh)
                    conf = min(0.84, max(0.35, approach_score * 0.45 + obj_conf * 0.3 + avg_hand_conf * 0.2))
                    candidates.append(
                        (
                            min_dist,
                            {
                                "personId": pid,
                                "personTrackId": pid,
                                "objectId": oid,
                                "objectTrackId": oid,
                                "objectLabel": obj.get("label", "Equipment"),
                                "interaction": "approaching",
                                "interactionType": "approaching",
                                "spatialRelation": "proximal_reach",
                                "distanceNorm": round(min_dist, 4),
                                "durationSec": round(dur, 2),
                                "coMotionScore": 0.0,
                                "wristSpeed": round(wrist_speed, 3),
                                "objectSpeed": round(obj_speed, 3),
                                "confidence": round(conf, 3),
                                "status": "uncertain",
                                "startTimestamp": round(tracker.start_ts[key], 3),
                                "endTimestamp": round(timestamp_sec, 3),
                            },
                        )
                    )
                    continue

                tracker.dwell_sec[key] = 0.0
                tracker.start_ts.pop(key, None)
                continue

            # Within reach or contact zone
            seen_keys.add(key)
            if key not in tracker.start_ts:
                tracker.start_ts[key] = timestamp_sec
            duration = prev_dur + dt
            tracker.dwell_sec[key] = duration

            is_contact = min_dist <= contact_thresh
            prox_score = max(0.0, min(1.0, 1.0 - min_dist / reach_thresh))
            conf = min(
                0.98,
                max(
                    0.35,
                    prox_score * 0.46
                    + obj_conf * 0.24
                    + avg_hand_conf * 0.18
                    + co_motion * 0.14
                    + orient_bonus,
                ),
            )

            label_lower = str(obj.get("label", "")).lower()
            is_panel = "console" in label_lower or "panel" in label_lower or "deck" in label_lower
            is_equip = any(k in label_lower for k in ("spectrometer", "rack", "instrument", "scrubber"))

            interaction_type = "reaching"
            spatial_rel = "proximal_reach"

            if is_contact:
                if is_panel:
                    interaction_type = "operating_panel"
                    spatial_rel = "hand_contact"
                elif is_equip and duration >= 1.2:
                    interaction_type = "operating_equipment"
                    spatial_rel = "aligned_grasp"
                elif co_motion >= 0.45 and obj_vy < -0.025 and duration < 1.8:
                    interaction_type = "picking_up"
                    spatial_rel = "co_motion_carry"
                elif co_motion >= 0.45 and obj_vy > 0.025 and duration >= 1.0:
                    interaction_type = "placing"
                    spatial_rel = "surface_release"
                elif co_motion >= 0.45 and obj_speed > 0.03:
                    interaction_type = "moving"
                    spatial_rel = "co_motion_carry"
                elif duration >= 2.2:
                    interaction_type = "manipulating"
                    spatial_rel = "aligned_grasp"
                elif duration >= 0.8:
                    interaction_type = "holding"
                    spatial_rel = "hand_contact"
                elif duration >= 0.25:
                    interaction_type = "touching"
                    spatial_rel = "hand_contact"
                else:
                    interaction_type = "reaching"
                    spatial_rel = "hand_contact"
            else:
                # Proximity without contact stays reaching/approaching and never becomes verified grasp
                interaction_type = "reaching" if is_closing or duration >= 0.3 else "approaching"
                spatial_rel = "proximal_reach"

            if is_contact and (duration >= 1.2 or co_motion >= 0.55) and conf >= min_hoi_conf:
                status = "verified"
            elif duration >= 0.45 and conf >= max(0.45, min_hoi_conf - 0.13):
                status = "probable"
            else:
                status = "uncertain"

            candidates.append(
                (
                    min_dist - co_motion * 0.05,
                    {
                        "personId": pid,
                        "personTrackId": pid,
                        "objectId": oid,
                        "objectTrackId": oid,
                        "objectLabel": obj.get("label", "Equipment"),
                        "interaction": interaction_type,
                        "interactionType": interaction_type,
                        "spatialRelation": spatial_rel,
                        "distanceNorm": round(min_dist, 4),
                        "durationSec": round(duration, 2),
                        "coMotionScore": round(co_motion, 3),
                        "wristSpeed": round(wrist_speed, 3),
                        "objectSpeed": round(obj_speed, 3),
                        "confidence": round(conf, 3),
                        "status": status,
                        "startTimestamp": round(tracker.start_ts[key], 3),
                        "endTimestamp": round(timestamp_sec, 3),
                    },
                )
            )

        # Multi-person disambiguation: for physical contact (holding/picking_up/moving/manipulating),
        # only the closest co-moving person holds the single physical object; others remain reaching/approaching
        candidates.sort(key=lambda pair: pair[0])
        contact_claimed = False
        for _rank_score, item in candidates:
            if item["interactionType"] in ("holding", "picking_up", "moving", "manipulating", "placing"):
                if contact_claimed:
                    item["interaction"] = "reaching"
                    item["interactionType"] = "reaching"
                    item["status"] = "uncertain"
                else:
                    contact_claimed = True
            interactions.append(item)

    for k in list(tracker.dwell_sec.keys()):
        if k not in seen_keys:
            tracker.dwell_sec[k] = 0.0
            tracker.start_ts.pop(k, None)

    return interactions
