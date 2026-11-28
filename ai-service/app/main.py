"""TARA AI / Computer Vision Microservice Entry Point (FastAPI)."""

from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes.health import router as health_router
from app.api.routes.inference import pose_estimator, router as inference_router
from app.api.routes.legacy import router as legacy_router
from app.streaming.camera_manager import camera_manager


@asynccontextmanager
async def lifespan(_app: FastAPI):
    yield
    camera_manager.stop_all()
    pose_estimator.close()


app = FastAPI(
    title="TARA AI Vision & Temporal Recognition Service",
    version="1.0.0",
    description="Dedicated computer vision, pose/hand landmark, HOI, and temporal HAR microservice for Bharatiya Antariksh Station.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health_router)
app.include_router(inference_router)
app.include_router(legacy_router)
