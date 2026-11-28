# TARA — Activity Recognition & Experiment Sequence Validation Architecture

## 1. End-to-End Intelligence Pipeline
TARA operates along a deterministic, explainable 6-stage pipeline:

**WATCH → DETECT → UNDERSTAND → INTERACT → VERIFY → ALERT**

1. **WATCH** (`ai-service/app/streaming/camera_manager.py`, `src/lib/visionPipeline.ts`): Captures video frames with monotonic capture timestamps, configurable sampling stride, drop-oldest queue backpressure, and automatic stream reconnection. Raw video frames are never sent over Socket.IO or stored in MongoDB.
2. **DETECT** (`ai-service/app/detection/`, `ai-service/app/pose/`): Runs person & equipment detection (YOLOv8 when deployed, kinematic/pose vision pipeline in browser) and 2D pose/hand landmark extraction with persistent multi-object tracking.
3. **UNDERSTAND** (`ai-service/app/recognition/feature_extractor.py`, `tcn_model.py`, `activity_classifier.py`, `temporal_engine.py`):
   - Extracts a standardized **108-dimensional** torso-centered, shoulder-width-normalized feature vector per frame: 13 joints × `(norm_x, norm_y, valid_mask)`, velocities `(vx, vy)`, accelerations `(ax, ay)`, 6 interior joint angles, 5 body orientation & hand-torso features, and 6 nearest-object spatial/velocity context features.
   - Missing or low-confidence landmarks are explicitly masked (`valid_mask = 0.0`) rather than corrupting coordinates.
   - Modular PyTorch `BaseActivityModel` interface supporting **Skeleton TCN** (`SkeletonTCNNet`) and **ST-GCN** (`SkeletonSTGCNNet`) architectures over 30–60 frame sliding windows, with temperature calibration.
   - `TemporalActivitySmoother` applies exponential recency decay, minimum duration hysteresis (eliminating rapid label flipping), uncertainty gating on low pose visibility or low confidence, and structured `ACTIVITY_RECOGNIZED` events (`startTimestamp`, `endTimestamp`, `duration`, `evidence`, `modelVersion`).
4. **INTERACT** (`ai-service/app/recognition/interaction_classifier.py`, `shared/verificationEngine.ts`):
   - Dedicated Human-Object Interaction (HOI) engine explicitly rejecting naive bounding-box overlap when hands/wrists are occluded or missing.
   - Evaluates hand/wrist distance vs object radius, approach/recede trends, wrist velocity, object displacement, **hand-object co-motion alignment**, body orientation, dwell time, and multi-person closest-actor disambiguation.
   - Recognizes: `approaching`, `reaching`, `touching`, `picking_up`, `holding`, `moving`, `placing`, `operating_equipment`, `releasing`, `manipulating`, `operating_panel`.
5. **VERIFY** (`ai-service/app/verification/rule_engine.py`, `shared/verificationEngine.ts`):
   - **Strictly deterministic finite-state machine (NO LLM)** with parity across Python and TypeScript.
   - States: `NOT_STARTED`, `PENDING`, `IN_PROGRESS`, `AWAITING_VERIFICATION`, `MANUAL_CONFIRMATION_REQUIRED`, `COMPLETED`, `FAILED`, `DEVIATED`, `SKIPPED`.
   - Evaluates multi-signal evidence (`activity`, `confidence`, `object`, `interaction`, `duration`, `pose_quality`, `sequence`) and produces structured `VerificationDecision` payloads.
   - Supports ordered/optional/conditional (`dependsOnStepIds`) steps, waiting periods, allowed inter-step gaps, repeated action handling, out-of-order & missing-step detection, equipment mismatch detection, timeout detection, retry, pause/resume, restart, and RBAC-protected operator confirmation/override that **always preserves the original AI prediction** inside an immutable audit trail.
6. **ALERT & REAL-TIME EVENTS** (`server/src/services/aiBridge.ts`, `server/src/routes/api.ts`):
   - Emits standardized colon-notation Socket.IO events (`activity:recognized`, `activity:changed`, `activity:uncertain`, `interaction:detected`, `experiment:step_started`, `experiment:step_completed`, `experiment:step_deviated`, `experiment:verification_pending`, `experiment:completed`, `experiment:paused`) alongside backward-compatible legacy events.

---

## 2. Independent Confidence Thresholds
Thresholds are configurable independently via `PUT /api/settings` (Node) and `PUT /api/v1/thresholds` (FastAPI) without restarting the server:

| Threshold | Default | Purpose |
|---|---:|---|
| `person` | `0.55` | Person detection gating |
| `object` | `0.50` | Experiment equipment detection gating |
| `pose` | `0.45` | Pose landmark visibility / quality gating |
| `activity` | `0.72` | Activity recognition certainty floor |
| `interaction` | `0.65` | Human-object interaction verification floor |
| `stepVerification` | `0.72` | Deterministic experiment step verification floor |

---

## 3. Dataset Structure & Training / Evaluation Pipeline
Standardized directory layout created by `ensure_dataset_layout()`:

```text
datasets/activity_recognition/
├── raw_videos/
├── annotations/
├── extracted_frames/
├── pose_sequences/
├── interaction_sequences/
├── processed/
├── train/
├── validation/
├── test/
└── metadata/
```

### Leak-Free Splitting & Training Commands
- Splits strictly by `sessionId` / `videoId` (`split_by_session`) so frames from the same recording session never leak across `train`, `validation`, and `test`.
- Handles class imbalance with inverse-frequency class weights (`compute_class_weights`) and pose-sequence augmentation (`augment_pose_sequence`).
- Train Skeleton TCN or ST-GCN once real annotated pose sequences are populated in `datasets/activity_recognition/processed/sequences.json`:

```bash
cd ai-service
python -m app.training.train_tcn \
  --dataset-dir ../datasets/activity_recognition \
  --architecture tcn \
  --epochs 40 \
  --window-size 30 \
  --output models_weights/tara_skeleton_tcn_v2.pt
```

### Running Automated Tests
```bash
# Python unit tests (feature extraction, temporal smoothing, HOI, validation FSM, dataset & metrics)
PYTHONPATH=ai-service python3 -m unittest discover -s ai-service/tests -v

# TypeScript deterministic engine tests
npx tsx --test shared/verificationEngine.test.ts
```

---

## 4. Capability Honesty & Safety Guarantees
- **Model Honesty**: Model descriptors explicitly report `trained: true` only when a verified PyTorch checkpoint is loaded. Untrained baselines are clearly labeled `UNTRAINED BASELINE` (`modelTrained: false`) in both backend API responses (`/api/models`, `/api/health`) and frontend UI headers.
- **No Fabricated Metrics or Data**: Dataset readiness (`validateDatasetReadiness`) honestly blocks training readiness until minimum video samples, extracted frames, sequence-range annotations, and class coverage are met.
- **Preserved AI Audit Trail**: Operator overrides and manual confirmations require an authorized role (`Administrator` or `Mission Operator`), require a reason string, and permanently preserve the original AI status, activity, and confidence in `auditLog`.
