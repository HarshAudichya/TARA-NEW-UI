"""Computer vision inference, temporal sequence recognition, HOI, and deterministic validation routes."""

import time
from typing import Any, Dict, List, Optional

try:
    import numpy as np  # type: ignore
except ImportError:
    np = None  # type: ignore

from fastapi import APIRouter, File, HTTPException, UploadFile
from pydantic import BaseModel

from app.core.config import settings
from app.models.model_registry import model_registry
from app.recognition.activity_classifier import ActivityClassifier
from app.recognition.feature_extractor import TemporalFeatureExtractor
from app.recognition.interaction_classifier import InteractionTrackerState, evaluate_interactions
from app.recognition.temporal_engine import MultiPersonTemporalEngine
from app.streaming.camera_manager import camera_manager
from app.verification.rule_engine import (
    ExperimentValidationEngine,
    StepDefinition,
    evaluate_procedure_step,
)
from app.vision.detector import ObjectDetector
from app.vision.object_tracker import MultiObjectTracker
from app.vision.pose_estimator import PoseAndHandEstimator

try:
    import cv2  # type: ignore
except ImportError:
    cv2 = None  # type: ignore

router = APIRouter(prefix="/api/v1", tags=["inference"])

detector = ObjectDetector()
pose_estimator = PoseAndHandEstimator()
person_tracker = MultiObjectTracker(prefix="AST")
object_tracker = MultiObjectTracker(prefix="OBJ")
feature_extractor = TemporalFeatureExtractor(min_landmark_conf=settings.thresholds.pose)
activity_classifier = ActivityClassifier()
temporal_engine = MultiPersonTemporalEngine(
    window_size=settings.temporal_window_size,
    min_duration_sec=settings.min_activity_duration_sec,
)
hoi_state = InteractionTrackerState()
validation_engines: Dict[str, ExperimentValidationEngine] = {}


class CameraStartRequest(BaseModel):
    camera_id: str
    source: str | int
    sample_stride: int = 1


class ModelSelectRequest(BaseModel):
    model_id: str
    architecture: str = "tcn"
    weights_path: str = ""


class VerifyStepRequest(BaseModel):
    expected_activity: str
    observed_activity: str
    confidence: float
    min_confidence: float = 0.72
    required_object: Optional[str] = None
    required_interaction: Optional[str] = None
    interactions: List[Dict[str, Any]] = []


class ValidationStartRequest(BaseModel):
    experiment_id: str
    experiment_code: str
    steps: List[Dict[str, Any]]


class ValidationEvaluateRequest(BaseModel):
    experiment_id: str
    observed_activity: str
    confidence: float
    interactions: List[Dict[str, Any]] = []
    delta_sec: float = 1.0
    video_timestamp_sec: Optional[float] = None
    pose_confidence: Optional[float] = None


class ValidationControlRequest(BaseModel):
    action: str  # pause | resume | restart | retry | confirm | override
    operator_name: str = "Operator"
    reason: str = ""
    step_id: Optional[str] = None
    new_status: Optional[str] = None


class SequenceInferenceRequest(BaseModel):
    camera_id: str = "cam-crm-01"
    person_id: str = "AST-01"
    timestamp_sec: float = 0.0
    delta_sec: float = 0.1
    persons: List[Dict[str, Any]] = []
    objects: List[Dict[str, Any]] = []


@router.post("/camera/start")
def start_camera(req: CameraStartRequest):
    return camera_manager.start_camera(req.camera_id, req.source, sample_stride=req.sample_stride)


@router.post("/camera/stop/{camera_id}")
def stop_camera(camera_id: str):
    camera_manager.stop_camera(camera_id)
    return {"cameraId": camera_id, "stopped": True}


@router.post("/models/select")
def select_model(req: ModelSelectRequest):
    desc = model_registry.get_model(req.model_id)
    arch = desc.architecture if desc else req.architecture
    wpath = req.weights_path or (desc.weights_path if desc else "")
    settings.active_model_id = req.model_id
    return activity_classifier.select_model(req.model_id, architecture=arch, weights_path=wpath)


@router.post("/inference/sequence")
def infer_sequence_frame(req: SequenceInferenceRequest):
    """Run normalized pose feature extraction + TCN/kinematic temporal HAR + HOI on structured detections."""
    t0 = time.perf_counter()
    interactions = evaluate_interactions(
        req.persons,
        req.objects,
        hoi_state,
        delta_sec=req.delta_sec,
        timestamp_sec=req.timestamp_sec,
        min_object_conf=settings.thresholds.object,
        min_pose_conf=settings.thresholds.pose,
        min_hoi_conf=settings.thresholds.interaction,
    )

    primary_person = req.persons[0] if req.persons else None
    person_id = str(primary_person.get("trackId", req.person_id)) if primary_person else req.person_id

    feat_summary: Optional[Dict[str, Any]] = None
    feature_seq = None
    if primary_person is not None:
        feat_summary = feature_extractor.extract_frame_features(primary_person, req.objects, delta_sec=req.delta_sec)
        feature_seq = temporal_engine.push_features(person_id, feat_summary["vector"])

    raw_act, raw_conf, evidence = activity_classifier.classify(
        req.persons,
        interactions,
        feature_summary=feat_summary,
        feature_sequence=feature_seq,
    )
    smoothed = temporal_engine.smooth(
        person_id=person_id,
        activity=raw_act,
        confidence=raw_conf,
        timestamp_sec=req.timestamp_sec,
        evidence=evidence,
        model_version=activity_classifier.model_version,
        uncertainty_threshold=max(0.35, settings.thresholds.activity - 0.22),
    )

    latency_ms = round((time.perf_counter() - t0) * 1000, 1)
    return {
        "cameraId": req.camera_id,
        "source": "fastapi",
        "modelVersion": activity_classifier.model_version,
        "modelTrained": activity_classifier.is_trained_model,
        "videoTimestampSec": round(req.timestamp_sec, 3),
        "latencyMs": latency_ms,
        "interactions": interactions,
        "rawActivity": raw_act,
        "rawConfidence": round(raw_conf, 3),
        "temporalActivity": smoothed["activity"],
        "temporalConfidence": smoothed["confidence"],
        "temporalStability": smoothed["stability"],
        "durationSec": smoothed["durationSec"],
        "isUncertain": smoothed["isUncertain"],
        "uncertaintyReason": smoothed["uncertaintyReason"],
        "changed": smoothed["changed"],
        "transition": smoothed["transition"],
        "activityEvent": smoothed["event"],
    }


@router.post("/inference/frame")
async def infer_frame(
    file: UploadFile = File(...),
    camera_id: str = "cam-crm-01",
    delta_sec: float = 0.2,
    timestamp_sec: float = 0.0,
):
    if cv2 is None or np is None:
        raise HTTPException(status_code=503, detail="OpenCV/NumPy are not installed in this Python environment.")

    t0 = time.perf_counter()
    raw_bytes = await file.read()
    arr = np.frombuffer(raw_bytes, dtype=np.uint8)
    frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if frame is None:
        raise HTTPException(status_code=400, detail="Unable to decode uploaded image frame.")

    det = detector.detect(frame, min_conf=min(settings.thresholds.person, settings.thresholds.object))
    filtered_persons = [p for p in det["persons"] if float(p.get("confidence", 0.0)) >= settings.thresholds.person]
    filtered_objects = [o for o in det["objects"] if float(o.get("confidence", 0.0)) >= settings.thresholds.object]
    tracked_persons = person_tracker.update(filtered_persons)
    tracked_objects = object_tracker.update(filtered_objects)
    pose_data = pose_estimator.extract(frame)

    if tracked_persons:
        tracked_persons[0]["pose"] = pose_data["pose"]
        tracked_persons[0]["leftHand"] = pose_data["leftHand"]
        tracked_persons[0]["rightHand"] = pose_data["rightHand"]

    interactions = evaluate_interactions(
        tracked_persons,
        tracked_objects,
        hoi_state,
        delta_sec=delta_sec,
        timestamp_sec=timestamp_sec,
        min_object_conf=settings.thresholds.object,
        min_pose_conf=settings.thresholds.pose,
        min_hoi_conf=settings.thresholds.interaction,
    )

    person_id = str(tracked_persons[0].get("trackId", "AST-01")) if tracked_persons else "AST-01"
    feat_summary = (
        feature_extractor.extract_frame_features(tracked_persons[0], tracked_objects, delta_sec=delta_sec)
        if tracked_persons
        else None
    )
    feature_seq = (
        temporal_engine.push_features(person_id, feat_summary["vector"])
        if feat_summary is not None
        else None
    )

    raw_act, raw_conf, evidence = activity_classifier.classify(
        tracked_persons,
        interactions,
        feature_summary=feat_summary,
        feature_sequence=feature_seq,
    )
    smoothed = temporal_engine.smooth(
        person_id=person_id,
        activity=raw_act,
        confidence=raw_conf,
        timestamp_sec=timestamp_sec,
        evidence=evidence,
        model_version=activity_classifier.model_version,
        uncertainty_threshold=max(0.35, settings.thresholds.activity - 0.22),
    )

    latency_ms = round((time.perf_counter() - t0) * 1000, 1)

    return {
        "cameraId": camera_id,
        "source": "fastapi",
        "modelVersion": activity_classifier.model_version,
        "modelTrained": activity_classifier.is_trained_model,
        "videoTimestampSec": round(timestamp_sec, 3),
        "latencyMs": latency_ms,
        "modelsReady": {
            "yolo": detector.is_ready,
            "mediapipe": pose_estimator.is_ready,
            "temporalModelTrained": activity_classifier.is_trained_model,
        },
        "persons": tracked_persons,
        "objects": tracked_objects,
        "interactions": interactions,
        "rawActivity": raw_act,
        "rawConfidence": round(raw_conf, 3),
        "temporalActivity": smoothed["activity"],
        "temporalConfidence": smoothed["confidence"],
        "temporalStability": smoothed["stability"],
        "durationSec": smoothed["durationSec"],
        "isUncertain": smoothed["isUncertain"],
        "uncertaintyReason": smoothed["uncertaintyReason"],
        "activityEvent": smoothed["event"],
    }


@router.post("/verification/evaluate")
def evaluate_verification(req: VerifyStepRequest):
    return evaluate_procedure_step(
        expected_activity=req.expected_activity,
        observed_activity=req.observed_activity,
        confidence=req.confidence,
        min_confidence=req.min_confidence,
        required_object=req.required_object,
        interactions=req.interactions,
        required_interaction=req.required_interaction,
    )


@router.post("/validation/start")
def start_validation(req: ValidationStartRequest):
    step_defs = [StepDefinition.from_dict(s, i + 1) for i, s in enumerate(req.steps)]
    engine = ExperimentValidationEngine(
        experiment_id=req.experiment_id,
        experiment_code=req.experiment_code,
        steps=step_defs,
        model_version=activity_classifier.model_version,
        thresholds=settings.thresholds.to_dict(),
    )
    snap = engine.start()
    validation_engines[req.experiment_id] = engine
    return {"state": snap}


@router.post("/validation/evaluate")
def evaluate_validation(req: ValidationEvaluateRequest):
    engine = validation_engines.get(req.experiment_id)
    if engine is None:
        raise HTTPException(status_code=404, detail="Experiment validation session not initialized.")
    return engine.evaluate(
        observed_activity=req.observed_activity,
        confidence=req.confidence,
        interactions=req.interactions,
        delta_sec=req.delta_sec,
        video_timestamp_sec=req.video_timestamp_sec,
        pose_confidence=req.pose_confidence,
    )


@router.post("/validation/{experiment_id}/control")
def control_validation(experiment_id: str, req: ValidationControlRequest):
    engine = validation_engines.get(experiment_id)
    if engine is None:
        raise HTTPException(status_code=404, detail="Experiment validation session not initialized.")
    act = req.action.lower()
    if act == "pause":
        return {"state": engine.pause(req.operator_name, req.reason or "Paused by operator.")}
    if act == "resume":
        return {"state": engine.resume(req.operator_name, req.reason or "Resumed by operator.")}
    if act == "restart":
        return {"state": engine.restart(req.operator_name, req.reason or "Restarted by operator.")}
    if act == "retry" and req.step_id:
        return {"state": engine.retry_step(req.step_id, req.operator_name, req.reason or "Retry initiated.")}
    if act == "confirm" and req.step_id:
        return {"state": engine.confirm_step(req.step_id, req.operator_name, req.reason or "Manually confirmed.")}
    if act == "override" and req.step_id and req.new_status:
        return {
            "state": engine.override_step(
                req.step_id, req.new_status, req.operator_name, req.reason or "Manual override."
            )
        }
    raise HTTPException(status_code=400, detail="Unsupported control action or missing parameters.")
