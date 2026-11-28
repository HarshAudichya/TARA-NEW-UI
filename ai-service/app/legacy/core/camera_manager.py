import time
import threading
from typing import Optional, Tuple, Any

try:
    import cv2  # type: ignore
except ImportError:
    cv2 = None  # type: ignore


class CameraManager:
    """Thread-safe hardware camera manager (AVFoundation on macOS, OpenCV fallback on Linux/Windows)."""

    _instance = None
    _instance_lock = threading.RLock()

    def __new__(cls, src=0, auto_start: bool = False):
        with cls._instance_lock:
            if cls._instance is None:
                cls._instance = super(CameraManager, cls).__new__(cls)
                cls._instance.src = src
                cls._instance.cap = None
                cls._instance.running = False
                cls._instance.ret = False
                cls._instance.frame = None
                cls._instance.fps = 0.0
                cls._instance.prev_time = time.time()
                cls._instance.frame_count = 0
                cls._instance.thread = None
                cls._instance.frame_lock = threading.Lock()
                cls._instance.camera_lock = threading.RLock()
                if auto_start:
                    cls._instance.start()
            elif auto_start and not cls._instance.running:
                cls._instance.start()
            return cls._instance

    def start(self) -> None:
        if cv2 is None:
            return
        with self.camera_lock:
            if self.running and self.thread is not None and self.thread.is_alive() and self.cap is not None:
                return
            if self.thread is not None and self.thread.is_alive():
                self.running = False
                self.thread.join(timeout=3.0)
                if self.thread.is_alive():
                    return
                self.thread = None
            if self.cap is not None:
                try:
                    self.cap.release()
                except Exception:
                    pass
                self.cap = None

            self.ret = False
            with self.frame_lock:
                self.frame = None
            self.fps = 0.0
            self.prev_time = time.time()
            self.frame_count = 0

            cap_avf = getattr(cv2, "CAP_AVFOUNDATION", None)
            self.cap = cv2.VideoCapture(self.src, cap_avf) if cap_avf is not None else cv2.VideoCapture(self.src)
            if not self.cap.isOpened():
                try:
                    self.cap.release()
                except Exception:
                    pass
                self.cap = cv2.VideoCapture(self.src)

            if not self.cap.isOpened():
                self.cap = None
                self.running = False
                return

            try:
                self.cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
                self.cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
                self.cap.set(cv2.CAP_PROP_FPS, 30)
            except Exception:
                pass

            self.running = True
            self.thread = threading.Thread(target=self._capture_loop, name="TARA-CameraCapture", daemon=True)
            self.thread.start()

    def _capture_loop(self) -> None:
        cap = self.cap
        if cap is None:
            return
        try:
            while self.running:
                ret, frame = cap.read()
                if not self.running:
                    break
                if ret and frame is not None:
                    with self.frame_lock:
                        self.ret = True
                        self.frame = frame.copy()
                    now = time.time()
                    dt = now - self.prev_time
                    if dt >= 1.0:
                        self.fps = round(self.frame_count / dt, 1)
                        self.frame_count = 0
                        self.prev_time = now
                    else:
                        self.frame_count += 1
                else:
                    with self.frame_lock:
                        self.ret = False
                    time.sleep(0.01)
        except Exception as e:
            print(f"[CameraManager] Capture thread error: {e}")

    def read(self) -> Tuple[bool, Optional[Any]]:
        if not self.running:
            return False, None
        with self.frame_lock:
            if self.frame is None:
                return False, None
            return self.ret, self.frame.copy()

    def update_frame_metrics(self) -> None:
        pass

    def get_status(self) -> dict:
        with self.frame_lock:
            ret = self.ret
        return {
            "fps": self.fps,
            "running": self.running,
            "connected": ret or self.running,
            "frame_count": self.frame_count + 1,
        }

    def stop(self) -> None:
        with self.camera_lock:
            if not self.running and self.thread is None and self.cap is None:
                return
            self.running = False
            thread = self.thread
            if thread is not None and thread.is_alive() and thread is not threading.current_thread():
                thread.join(timeout=3.0)
                if thread.is_alive():
                    return
            self.thread = None
            cap = self.cap
            self.cap = None
            if cap is not None:
                try:
                    cap.release()
                except Exception:
                    pass
            with self.frame_lock:
                self.ret = False
                self.frame = None
            self.frame_count = 0
            self.fps = 0.0
