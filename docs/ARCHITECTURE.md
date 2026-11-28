# TARA System Architecture

## 1. Operating Philosophy
TARA implements a deterministic four-stage pipeline:
- **WATCH**: Ingest video from live station cameras (RTSP/WebRTC via FastAPI OpenCV), local webcams (`getUserMedia`), uploaded mission footage, or explicitly labelled synthetic Demo Mode.
- **UNDERSTAND**: Run object detection, pose/hand landmark extraction, persistent multi-object tracking (`AST-XX`, `OBJ-XX`), human-object interaction (HOI) proximity/dwell scoring, and sliding-window temporal activity smoothing (`TemporalActivityWindow`).
- **VERIFY**: Evaluate temporally stabilized activities and HOI states against ordered experiment step definitions (`shared/verificationEngine.ts`), checking minimum confidence, dwell/hold duration, required object/interaction constraints, sequence order, and manual confirmation gates.
- **ALERT**: Apply cooldown-based alert deduplication (`AlertDeduplicator`), persist structured incident records with evidence and recording timestamps, broadcast real-time Socket.IO events (`alert.generated`), and optionally trigger Browser Notifications and Web Speech TTS.

## 2. Service Topology
- **Port 3000 (`server.ts`)**: Express API + Socket.IO server + Vite dev/static SPA frontend.
- **Port 8000 (`ai-service/app/main.py`)**: Dedicated Python FastAPI inference microservice communicating with Node.js via HTTP `/api/v1/*`.
- **Port 27017 (MongoDB)**: Primary Mongoose persistence when `MONGODB_URI` is configured; atomic JSON store (`data/tara-db.json`) fallback otherwise.

## 3. Security & Honesty Controls
- Passwords hashed with `bcryptjs`; JWT tokens kept strictly in client memory (no `localStorage` persistence).
- Rate limiting on authentication endpoints and server-side RBAC enforcement (`requireAuth`, `requireRole`).
- Multer file uploads restricted to safe video formats/extensions with confined path resolution.
- Provenance tagging (`fastapi`, `client-cv`, `demo`) propagated across all activity logs, verification runs, and alerts so simulated telemetry is never presented as real YOLOv8/MediaPipe inference.
