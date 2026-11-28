"""YOLOv8 object and astronaut detector with safe runtime availability checks."""

from typing import Any, Dict, List
import numpy as np

from app.core.config import settings
from app.models.model_registry import model_registry

try:
    from ultralytics import YOLO  # type: ignore
except ImportError:
    YOLO = None  # type: ignore

BAS_LABEL_REMAP = {
    "bottle": "Bottle_01",
    "cup": "Specimen_Cup",
    "laptop": "Status_Console",
    "tv": "Status_Console",
    "keyboard": "Control_Deck",
    "cell phone": "Handheld_Scanner",
}


class ObjectDetector:
    def __init__(self, weights_path: str = settings.yolo_weights) -> None:
        self.weights_path = weights_path
        self.model = None
        if YOLO is not None:
            try:
                self.model = YOLO(weights_path)
                model_registry.mark_loaded("yolov8n-detector", True)
            except Exception:
                self.model = None

    @property
    def is_ready(self) -> bool:
        return self.model is not None

    def detect(self, frame_bgr: np.ndarray, min_conf: float = settings.min_confidence) -> Dict[str, List[Dict[str, Any]]]:
        """Run YOLOv8 inference on a BGR OpenCV frame and return normalized bounding boxes."""
        h, w = frame_bgr.shape[:2]
        persons: List[Dict[str, Any]] = []
        objects: List[Dict[str, Any]] = []

        if self.model is None or h == 0 or w == 0:
            return {"persons": persons, "objects": objects}

        results = self.model.predict(frame_bgr, conf=min_conf, verbose=False)
        for res in results:
            names = res.names or {}
            for box in res.boxes:
                cls_id = int(box.cls[0])
                conf = float(box.conf[0])
                x1, y1, x2, y2 = [float(v) for v in box.xyxy[0]]
                norm_bbox = {
                    "x": max(0.0, min(1.0, x1 / w)),
                    "y": max(0.0, min(1.0, y1 / h)),
                    "w": max(0.01, min(1.0, (x2 - x1) / w)),
                    "h": max(0.01, min(1.0, (y2 - y1) / h)),
                }
                raw_label = str(names.get(cls_id, f"class_{cls_id}"))
                if raw_label == "person":
                    persons.append({"label": "Astronaut", "bbox": norm_bbox, "confidence": conf})
                else:
                    objects.append(
                        {
                            "label": BAS_LABEL_REMAP.get(raw_label, raw_label),
                            "category": raw_label,
                            "bbox": norm_bbox,
                            "confidence": conf,
                        }
                    )

        return {"persons": persons, "objects": objects}
