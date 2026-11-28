import os
import glob
import json
import stat
import shutil
import threading
from datetime import datetime
from typing import Any, Optional

try:
    import cv2  # type: ignore
except ImportError:
    cv2 = None  # type: ignore

from app.legacy.core.activity_manager import DEFAULT_ACTIVITIES_CONFIG_PATH


def _remove_readonly(func, path, exc_info):
    try:
        os.chmod(path, stat.S_IWRITE)
        func(path)
    except Exception as e:
        print(f"[DatasetGenerator] Remove warning on {path}: {e}")


class DatasetGenerator:
    """Group-isolated dataset generator saving image frames and JSON metadata annotations asynchronously."""

    def __init__(self, base_dir: str = "data/dataset", config_path: Optional[str] = None):
        self.base_dir = base_dir
        self.config_path = config_path or DEFAULT_ACTIVITIES_CONFIG_PATH
        self.activities_config = self._load_config()

        self.active_group_name = "Multi-Object Experiment"
        self.active_dir = os.path.join(self.base_dir, self.normalize_group_name(self.active_group_name))
        os.makedirs(self.active_dir, exist_ok=True)
        self.labels = self._get_labels_for_group(self.active_group_name)

    def _load_config(self) -> dict:
        if os.path.exists(self.config_path):
            try:
                with open(self.config_path, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception as e:
                print(f"[DatasetGenerator] Error loading config: {e}")
        return {}

    def normalize_group_name(self, group_name: str) -> str:
        return group_name.lower().replace(" ", "_")

    def normalize_label(self, label: str) -> str:
        return label.lower().replace(" ", "_")

    def set_active_group(self, group_name: str) -> None:
        self.active_group_name = group_name
        self.active_dir = os.path.join(self.base_dir, self.normalize_group_name(group_name))
        os.makedirs(self.active_dir, exist_ok=True)
        self.labels = self._get_labels_for_group(group_name)

    def _get_labels_for_group(self, group_name: str) -> list:
        groups = self.activities_config.get("activity_groups", self.activities_config)
        if group_name in groups:
            group_obj = groups[group_name]
            steps = group_obj.get("sequence", group_obj.get("steps", []))
            labels = [s["activity"] for s in steps]
            if labels:
                return labels
        return ["stand", "sit", "raise_both_hands", "raise_right_hand", "raise_left_hand", "hands_together"]

    def save_sample(self, label: str, frame: Any, metadata: Optional[dict] = None) -> bool:
        if frame is None or cv2 is None:
            return False

        norm_label = self.normalize_label(label)
        target_dir = os.path.join(self.active_dir, norm_label)
        os.makedirs(target_dir, exist_ok=True)

        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:19]
        img_filename = f"{norm_label}_{timestamp}.jpg"
        json_filename = f"{norm_label}_{timestamp}.json"

        img_path = os.path.join(target_dir, img_filename)
        json_path = os.path.join(target_dir, json_filename)
        frame_copy = frame.copy()

        def _write_async():
            try:
                cv2.imwrite(img_path, frame_copy)
                meta_content = {
                    "timestamp": datetime.now().isoformat(),
                    "activity_group": self.active_group_name,
                    "activity_label": label,
                    "normalized_label": norm_label,
                    "image_file": img_filename,
                    "metadata": metadata or {},
                }
                with open(json_path, "w", encoding="utf-8") as f:
                    json.dump(meta_content, f, indent=2)
            except Exception as e:
                print(f"[DatasetGenerator] Error writing sample: {e}")

        threading.Thread(target=_write_async, daemon=True).start()
        return True

    def get_statistics(self, group_name: Optional[str] = None) -> dict:
        target_group = group_name or self.active_group_name
        group_dir = os.path.join(self.base_dir, self.normalize_group_name(target_group))
        labels = self._get_labels_for_group(target_group)

        stats = {}
        for lbl in labels:
            norm_lbl = self.normalize_label(lbl)
            lbl_dir = os.path.join(group_dir, norm_lbl)
            legacy_dir = os.path.join(self.base_dir, norm_lbl)
            cnt = 0
            if os.path.exists(lbl_dir):
                cnt += len(glob.glob(os.path.join(lbl_dir, "*.jpg")))
            if os.path.exists(legacy_dir):
                cnt += len(glob.glob(os.path.join(legacy_dir, "*.jpg")))
            stats[lbl] = cnt
        return stats

    def clear_dataset(self, group_only: bool = False) -> bool:
        try:
            target_path = self.active_dir if group_only else self.base_dir
            if os.path.exists(target_path):
                for root, dirs, files in os.walk(target_path, topdown=False):
                    for f in files:
                        p = os.path.join(root, f)
                        try:
                            os.chmod(p, stat.S_IWRITE)
                            os.remove(p)
                        except Exception:
                            pass
                    for d in dirs:
                        p = os.path.join(root, d)
                        try:
                            os.chmod(p, stat.S_IWRITE)
                            shutil.rmtree(p, onerror=_remove_readonly)
                        except Exception:
                            pass
                try:
                    shutil.rmtree(target_path, onerror=_remove_readonly)
                except Exception:
                    pass

            os.makedirs(self.base_dir, exist_ok=True)
            os.makedirs(self.active_dir, exist_ok=True)
            return True
        except Exception as e:
            print(f"[DatasetGenerator] Error clearing dataset: {e}")
            return False
