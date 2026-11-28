"""FastAPI routes exposing the authoritative legacy TARA AI pipeline."""

from typing import Any, Dict, List, Optional

try:
    import cv2  # type: ignore
    import numpy as np  # type: ignore
except ImportError:
    cv2 = None  # type: ignore
    np = None  # type: ignore

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

from app.legacy.pipeline import LegacyTaraPipeline

router = APIRouter(prefix="/api/v1/legacy", tags=["legacy-tara"])

legacy_pipeline = LegacyTaraPipeline()


class LegacyGroupRequest(BaseModel):
    group_name: str


class LegacyEvaluateRequest(BaseModel):
    landmarks: List[Dict[str, Any]] = []
    detections: List[Dict[str, Any]] = []
    width: int = 640
    height: int = 480


@router.get("/groups")
def list_groups():
    am = legacy_pipeline.experiment_manager.activity_manager
    return {
        "groups": am.get_activity_groups(),
        "active_group": am.get_current_group(),
        "groups_data": am.groups_data,
        "progress": legacy_pipeline.experiment_manager.get_progress_info(),
    }


@router.post("/group")
def select_group(req: LegacyGroupRequest):
    ok = legacy_pipeline.set_activity_group(req.group_name)
    if not ok:
        raise HTTPException(status_code=404, detail=f"Unknown legacy activity group: {req.group_name}")
    return {
        "active_group": req.group_name,
        "progress": legacy_pipeline.experiment_manager.get_progress_info(),
        "steps": legacy_pipeline.experiment_manager.steps,
    }


@router.post("/reset")
def reset_pipeline():
    legacy_pipeline.reset()
    return {"reset": True, "progress": legacy_pipeline.experiment_manager.get_progress_info()}


@router.post("/evaluate")
def evaluate_structured(req: LegacyEvaluateRequest):
    return legacy_pipeline.evaluate_structured(
        landmarks=req.landmarks,
        detections=req.detections,
        width=req.width,
        height=req.height,
    )


@router.post("/process-frame")
async def process_frame(file: UploadFile = File(...)):
    if cv2 is None or np is None:
        raise HTTPException(status_code=503, detail="OpenCV/NumPy are not installed in this Python environment.")
    raw_bytes = await file.read()
    arr = np.frombuffer(raw_bytes, dtype=np.uint8)
    frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if frame is None:
        raise HTTPException(status_code=400, detail="Unable to decode uploaded image frame.")
    return legacy_pipeline.process_frame(frame)


@router.get("/logs")
def get_logs():
    return {"events": legacy_pipeline.log_manager.get_events()}


@router.get("/telemetry")
def get_telemetry(width: int = 640, height: int = 480, fps: float = 30.0):
    return legacy_pipeline.telemetry_tracker.compute_telemetry(width=width, height=height, fps=fps)


@router.get("/report", response_class=HTMLResponse)
def get_html_report(operator_name: Optional[str] = None):
    html = legacy_pipeline.generate_html_report(
        operator_name=operator_name or "ISRO Astronaut Crew Payload Specialist"
    )
    return HTMLResponse(content=html)


@router.get("/dataset/stats")
def get_dataset_stats(group_name: Optional[str] = None):
    return {
        "group": group_name or legacy_pipeline.dataset_generator.active_group_name,
        "stats": legacy_pipeline.dataset_generator.get_statistics(group_name=group_name),
    }


@router.get("/status")
def get_status():
    return {
        "model_status": legacy_pipeline.model_manager.get_status(),
        "pose_3d": legacy_pipeline.pose_3d_estimator.estimate_3d(None),
        "stream": legacy_pipeline.stream_manager.get_status(),
        "camera": legacy_pipeline.camera_manager.get_status(),
        "progress": legacy_pipeline.experiment_manager.get_progress_info(),
        "latest_voice_event": legacy_pipeline.alert_manager.get_latest_voice_event(),
    }
