# TARA API & Real-Time Event Specification

## REST Endpoints (Node.js Backend — `/api/*`)

### Authentication & Health
- `GET /api/health` — Backend, DB mode, FastAPI probe status, FPS, latency, uptime.
- `GET /api/auth/status` — Checks whether first-run Administrator has been claimed.
- `POST /api/auth/bootstrap-admin` — Claims initial Administrator account.
- `POST /api/auth/register` — Registers a new operator account.
- `POST /api/auth/login` — Authenticates via email/password and returns JWT.
- `POST /api/auth/demo` — Issues an ephemeral server-signed Demo Mission Control session.
- `GET /api/auth/me` — Returns current authenticated user profile.

### Mission Control & Operations (Bearer JWT Required)
- `GET /api/dashboard/overview` — Mission summary, active experiment run, health, recent activities & alerts, activity distribution.
- `GET /api/missions` | `PATCH /api/missions/:id/active-experiment`
- `GET /api/experiments` | `POST /api/experiments` | `PUT /api/experiments/:id` | `DELETE /api/experiments/:id`
- `GET /api/verification/runs` | `POST /api/verification/:experimentId/reset` | `POST /api/verification/:experimentId/confirm-step` | `POST /api/verification/:experimentId/retry-step`
- `POST /api/ai/ingest-observation` — Ingests frame-level observations into server temporal smoother, verification rule engine, and alert deduplicator.
- `POST /api/monitoring/session-state` — Updates camera status and emits `monitoring.started` / `monitoring.stopped`.
- `GET /api/activities` — Filtered activity events, HOI logs, taxonomy, active model slot.
- `GET /api/alerts` | `PATCH /api/alerts/:id/status` | `POST /api/alerts/:id/notes`
- `GET /api/recordings` | `POST /api/recordings/upload` | `DELETE /api/recordings/:id`
- `GET /api/datasets` | `POST /api/datasets` | `POST /api/datasets/:id/samples` | `POST /api/datasets/:id/samples/:sampleId/annotations`
- `GET /api/analytics` | `GET /api/analytics/export.csv`
- `GET /api/cameras` | `POST /api/cameras` | `DELETE /api/cameras/:id`
- `GET /api/settings` | `PUT /api/settings`
- `GET /api/users` | `POST /api/users` | `PATCH /api/users/:id` (Administrator only)

## Socket.IO Events (`/socket.io`)
- `system.health.updated`
- `monitoring.started` / `monitoring.stopped`
- `activity.recognized`
- `experiment.step.started` / `experiment.step.completed` / `experiment.deviation.detected`
- `alert.generated` / `alert.updated`

## Python FastAPI AI Microservice (`/api/v1/*`)
- `GET /api/v1/health` — Service health, model load status, active camera workers.
- `GET /api/v1/models` — Model registry descriptor list.
- `POST /api/v1/camera/start` / `POST /api/v1/camera/stop/{camera_id}`
- `POST /api/v1/inference/frame` — Runs YOLOv8 + MediaPipe + tracking + HOI + temporal HAR on uploaded JPEG/PNG frame.
- `POST /api/v1/verification/evaluate` — Evaluates a single procedural step observation.
