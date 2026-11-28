"""IoU and centroid multi-object tracker maintaining persistent AST-XX / OBJ-XX track IDs."""

from typing import Any, Dict, List, Tuple


def compute_iou(a: Dict[str, float], b: Dict[str, float]) -> float:
    ax1, ay1, ax2, ay2 = a["x"], a["y"], a["x"] + a["w"], a["y"] + a["h"]
    bx1, by1, bx2, by2 = b["x"], b["y"], b["x"] + b["w"], b["y"] + b["h"]

    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    union = a["w"] * a["h"] + b["w"] * b["h"] - inter
    return inter / union if union > 1e-6 else 0.0


class MultiObjectTracker:
    def __init__(self, prefix: str = "OBJ", iou_threshold: float = 0.25, max_missed: int = 15) -> None:
        self.prefix = prefix
        self.iou_threshold = iou_threshold
        self.max_missed = max_missed
        self._next_id = 1
        self._tracks: Dict[str, Tuple[Dict[str, float], int]] = {}

    def update(self, detections: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        assigned_tracks = set()
        results: List[Dict[str, Any]] = []

        for det in detections:
            best_id = None
            best_iou = self.iou_threshold
            for tid, (prev_box, _missed) in self._tracks.items():
                if tid in assigned_tracks:
                    continue
                score = compute_iou(det["bbox"], prev_box)
                if score > best_iou:
                    best_iou = score
                    best_id = tid

            if best_id is None:
                best_id = f"{self.prefix}-{self._next_id:02d}"
                self._next_id += 1

            assigned_tracks.add(best_id)
            self._tracks[best_id] = (det["bbox"], 0)
            enriched = dict(det)
            enriched["trackId"] = best_id
            results.append(enriched)

        # Increment missed counters and prune stale tracks
        stale = []
        for tid, (box, missed) in self._tracks.items():
            if tid not in assigned_tracks:
                if missed + 1 > self.max_missed:
                    stale.append(tid)
                else:
                    self._tracks[tid] = (box, missed + 1)
        for tid in stale:
            del self._tracks[tid]

        return results
