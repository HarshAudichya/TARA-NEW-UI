# TARA Development & Verification Checklist

- [x] Shared TypeScript domain types (`shared/types.ts`)
- [x] Decoupled temporal smoothing, HOI, verification rule engine, alert deduplicator, and dataset readiness logic (`shared/verificationEngine.ts`)
- [x] Unit test suite (`shared/verificationEngine.test.ts` via `node:test`)
- [x] Express + Socket.IO + MongoDB/Mongoose schemas + atomic JSON fallback store (`server.ts`, `server/src/*`)
- [x] JWT auth, bcrypt hashing, rate limiting, and server-enforced RBAC
- [x] 3D Earth + BAS Orbital Station scene (`src/components/three/OrbitalScene.tsx`) with software WebGL pacing and fallback
- [x] 13 connected frontend routes (`/`, `/auth`, `/dashboard`, `/monitoring`, `/activities`, `/experiments`, `/verification`, `/alerts`, `/recordings`, `/analytics`, `/datasets`, `/settings`, `/users`)
- [x] Live Monitoring with Demo Mode, Webcam, Uploaded Video, 8 individual CV overlays, and real-time backend ingestion
- [x] Python FastAPI AI Microservice (`/ai-service`) with YOLOv8, MediaPipe, multi-object tracker, HOI, PyTorch LSTM slot, and OpenCV camera manager
- [x] Docker Compose deployment & architecture/API documentation
