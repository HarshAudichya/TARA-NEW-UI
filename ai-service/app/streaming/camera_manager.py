"""Thread-safe OpenCV camera capture manager with bounded drop-oldest queues,
frame sampling intervals, capture timestamp preservation, and clean reconnection.
"""

import queue
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

try:
    import cv2  # type: ignore
except ImportError:
    cv2 = None  # type: ignore

from app.core.config import settings


class CameraWorker:
    def __init__(self, camera_id: str, source: str | int, sample_stride: int = settings.frame_sample_stride) -> None:
        self.camera_id = camera_id
        self.source = source
        self.sample_stride = max(1, int(sample_stride))
        self.frame_queue: queue.Queue[Tuple[float, Any]] = queue.Queue(maxsize=settings.max_queue_size)
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self.status = "stopped"
        self.fps = 0.0
        self.dropped_frames = 0
        self.total_frames = 0
        self.started_monotonic = 0.0

    def start(self) -> bool:
        if cv2 is None:
            self.status = "opencv_unavailable"
            return False
        self._stop_event.clear()
        self.started_monotonic = time.monotonic()
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()
        return True

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=2.0)
        self.status = "stopped"

    def get_latest_frame(self, timeout: float = 0.05) -> Optional[Tuple[float, Any]]:
        try:
            return self.frame_queue.get(timeout=timeout)
        except queue.Empty:
            return None

    def _run(self) -> None:
        cap = cv2.VideoCapture(self.source)
        if not cap.isOpened():
            self.status = "error_open_failed"
            return

        self.status = "streaming"
        last_tick = time.time()
        frames = 0
        frame_idx = 0
        try:
            while not self._stop_event.is_set():
                ok, frame = cap.read()
                if not ok:
                    self.status = "reconnecting"
                    time.sleep(0.5)
                    cap.release()
                    cap = cv2.VideoCapture(self.source)
                    continue

                frame_idx += 1
                self.total_frames += 1
                frames += 1
                now = time.time()
                if now - last_tick >= 1.0:
                    self.fps = frames / (now - last_tick)
                    frames = 0
                    last_tick = now

                if frame_idx % self.sample_stride != 0:
                    continue

                capture_ts_sec = round(time.monotonic() - self.started_monotonic, 3)

                if self.frame_queue.full():
                    try:
                        self.frame_queue.get_nowait()
                        self.dropped_frames += 1
                    except queue.Empty:
                        pass
                self.frame_queue.put_nowait((capture_ts_sec, frame))
        finally:
            cap.release()
            self.status = "stopped"


class CameraManager:
    def __init__(self) -> None:
        self._workers: Dict[str, CameraWorker] = {}

    def start_camera(self, camera_id: str, source: str | int, sample_stride: int = settings.frame_sample_stride) -> Dict[str, object]:
        self.stop_camera(camera_id)
        worker = CameraWorker(camera_id, source, sample_stride=sample_stride)
        ok = worker.start()
        self._workers[camera_id] = worker
        return {"cameraId": camera_id, "started": ok, "status": worker.status}

    def stop_camera(self, camera_id: str) -> None:
        worker = self._workers.pop(camera_id, None)
        if worker:
            worker.stop()

    def stop_all(self) -> None:
        for cid in list(self._workers.keys()):
            self.stop_camera(cid)

    def status(self) -> List[Dict[str, object]]:
        return [
            {
                "cameraId": cid,
                "status": w.status,
                "fps": round(w.fps, 1),
                "droppedFrames": w.dropped_frames,
                "queueDepth": w.frame_queue.qsize(),
            }
            for cid, w in self._workers.items()
        ]


camera_manager = CameraManager()
