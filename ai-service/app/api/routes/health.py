"""Health, model registry, and threshold configuration endpoints for the TARA FastAPI AI service."""

from typing import Dict
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.config import settings
from app.models.model_registry import model_registry
from app.streaming.camera_manager import camera_manager

router = APIRouter(prefix="/api/v1", tags=["health"])


class ThresholdPatchRequest(BaseModel):
    thresholds: Dict[str, float]


@router.get("/health")
def get_health():
    active = model_registry.get_model(settings.active_model_id)
    return {
        "status": "ok",
        "service": "tara-ai-vision-service",
        "active_model": settings.active_model_id,
        "model_trained": bool(active.trained) if active else False,
        "temporal_window_frames": settings.temporal_window_size,
        "thresholds": settings.thresholds.to_dict(),
        "models": model_registry.list_models(),
        "active_cameras": camera_manager.status(),
    }


@router.get("/models")
def list_models():
    return {
        "activeModelId": settings.active_model_id,
        "models": model_registry.list_models(),
    }


@router.get("/thresholds")
def get_thresholds():
    return {"thresholds": settings.thresholds.to_dict()}


@router.put("/thresholds")
def update_thresholds(req: ThresholdPatchRequest):
    if not req.thresholds:
        raise HTTPException(status_code=400, detail="Thresholds object cannot be empty.")
    settings.thresholds.update(req.thresholds)
    return {"thresholds": settings.thresholds.to_dict()}
