import os
import time
from datetime import datetime
from typing import Dict, Any, Optional

try:
    import cv2  # type: ignore
except ImportError:
    cv2 = None  # type: ignore


class VideoManager:
    """Manages MP4 video recording with dynamic resolution auto-detection and multi-codec fallback."""

    def __init__(self, output_dir: str = "data/videos"):
        self.output_dir = output_dir
        os.makedirs(self.output_dir, exist_ok=True)
        self.is_recording = False
        self.writer: Optional[Any] = None
        self.current_filepath = ""
        self.current_filename = ""
        self.start_time = 0.0
        self.frames_written = 0
        self.fps = 20.0
        self.preset_w = 0
        self.preset_h = 0

    def start_recording(self, width: int = 0, height: int = 0, fps: float = 20.0) -> bool:
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        self.current_filename = f"experiment_{timestamp}.mp4"
        self.current_filepath = os.path.join(self.output_dir, self.current_filename)
        self.is_recording = True
        self.start_time = time.time()
        self.frames_written = 0
        self.fps = fps
        self.preset_w = width
        self.preset_h = height
        self.writer = None
        return True

    def write_frame(self, frame: Any) -> bool:
        if not self.is_recording or frame is None or cv2 is None:
            return False

        h, w, _ = frame.shape
        target_w = self.preset_w if self.preset_w > 0 else w
        target_h = self.preset_h if self.preset_h > 0 else h

        if self.writer is None:
            codecs = ["mp4v", "XVID", "MJPG"]
            success = False
            for c in codecs:
                try:
                    fourcc = cv2.VideoWriter_fourcc(*c)
                    self.writer = cv2.VideoWriter(self.current_filepath, fourcc, self.fps, (target_w, target_h))
                    if self.writer.isOpened():
                        success = True
                        break
                except Exception:
                    pass
            if not success or self.writer is None or not self.writer.isOpened():
                self.is_recording = False
                return False

        try:
            if (target_w, target_h) != (w, h):
                frame = cv2.resize(frame, (target_w, target_h))
            self.writer.write(frame)
            self.frames_written += 1
            return True
        except Exception:
            return False

    def stop_recording(self) -> Dict[str, Any]:
        self.is_recording = False
        duration = time.time() - self.start_time if self.start_time > 0 else 0.0
        if self.writer:
            self.writer.release()
            self.writer = None
        return {
            "filename": self.current_filename,
            "filepath": self.current_filepath,
            "frames": self.frames_written,
            "duration_sec": round(duration, 1),
        }
