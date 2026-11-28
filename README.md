# TARA — Task-Aware Astronaut Recognition Assistant

**WATCH → UNDERSTAND → VERIFY → ALERT**

TARA is a full-stack astronaut activity recognition, human-object interaction (HOI) analysis, and experiment procedural verification platform engineered for the **Bharatiya Antariksh Station (BAS)**.

## Architecture Summary

1. **Frontend (React 19 + TypeScript + Vite + Tailwind CSS + Three.js + GSAP + Recharts + Zustand + Socket.IO Client)**
   - Cinematic aerospace landing experience with an interactive 3D Earth + BAS orbital station scene.
   - 11 protected Mission Control modules: Dashboard, Live Monitoring, Activity Recognition, Experiment Management, Experiment Verification, Alerts & Incidents, Video Recordings, Analytics & Reports, Dataset Management, System Configuration, and User & Access Management.
2. **Backend (Node.js + Express + Socket.IO + MongoDB/Mongoose + JWT + bcrypt + Multer)**
   - REST API + real-time Socket.IO event bus on port `3000`.
   - Dual-mode persistence: connects to MongoDB via `MONGODB_URI` when available, with automatic durable local JSON store fallback (`data/tara-db.json`) for zero-setup single-host evaluation.
   - Server-enforced RBAC across `Administrator`, `Mission Operator`, `Researcher`, and `Viewer` roles.
3. **Dedicated Python FastAPI AI Microservice (`/ai-service`)**
   - Modular YOLOv8 object detection, MediaPipe Pose & Hand landmarks, multi-object IoU tracking, sliding-window temporal smoothing, HOI spatial proximity/dwell classification, PyTorch LSTM model registry, and OpenCV thread-safe camera management.
   - When the FastAPI microservice is offline, TARA transparently reports offline status and supports real browser pixel-motion CV on live webcams/uploads as well as an explicitly watermarked synthetic **DEMO MODE** lab sequence.

## Quick Start (Local Development)

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

### Optional: Start Python FastAPI AI Microservice
```bash
cd ai-service
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

### Full Stack via Docker Compose
```bash
docker compose up --build
```

## Running Unit Tests
```bash
npm test
```

## Documentation
- `docs/ARCHITECTURE.md` — System topology, data flow, and CV/verification engines.
- `docs/API.md` — REST API and Socket.IO event contract.
- `docs/DEVELOPMENT_CHECKLIST.md` — Operational readiness and verification checklist.
