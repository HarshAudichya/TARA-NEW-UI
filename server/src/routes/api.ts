import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import express, { type Response } from 'express';
import multer from 'multer';
import type {
  ActivityCategory,
  AlertNote,
  AlertSeverity,
  CameraRecord,
  DatasetAnnotation,
  DatasetRecord,
  DatasetSample,
  ExperimentRecord,
  ExperimentStepDefinition,
  InteractionType,
  PublicUser,
  RecordingRecord,
  StepVerificationStatus,
  UserRecord,
  UserRole,
} from '../../../shared/types';
import {
  confirmVerificationStep,
  createVerificationRun,
  overrideVerificationStep,
  pauseVerificationRun,
  resumeVerificationRun,
  retryVerificationStep,
  validateDatasetReadiness,
} from '../../../shared/verificationEngine';
import { taraStore } from '../config/store';
import {
  authRateLimit,
  requireAuth,
  requireRole,
  signAuthToken,
  type AuthenticatedRequest,
} from '../middleware/auth';
import { aiBridge } from '../services/aiBridge';

export const apiRouter = express.Router();

const UPLOADS_ROOT = process.env.VERCEL
  ? path.join('/tmp', 'tara-uploads')
  : path.resolve(process.cwd(), 'uploads');
const RECORDINGS_DIR = path.join(UPLOADS_ROOT, 'recordings');
const DATASETS_DIR = path.join(UPLOADS_ROOT, 'datasets');
fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
fs.mkdirSync(DATASETS_DIR, { recursive: true });

const ALLOWED_VIDEO_MIMES = new Set([
  'video/mp4',
  'video/webm',
  'video/ogg',
  'video/quicktime',
  'application/octet-stream',
]);
const ALLOWED_VIDEO_EXTS = new Set(['.mp4', '.webm', '.ogg', '.mov', '.mkv']);

function createSafeUpload(targetDir: string) {
  return multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, targetDir),
      filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        const safeExt = ALLOWED_VIDEO_EXTS.has(ext) ? ext : '.mp4';
        const unique = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${safeExt}`;
        cb(null, unique);
      },
    }),
    limits: {
      fileSize: (Number(process.env.UPLOAD_MAX_MB) || 100) * 1024 * 1024,
    },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      if (ALLOWED_VIDEO_MIMES.has(file.mimetype) || ALLOWED_VIDEO_EXTS.has(ext)) {
        cb(null, true);
      } else {
        cb(new Error('Unsupported video format. Allowed: MP4, WebM, MOV, OGG, MKV.'));
      }
    },
  });
}

const uploadRecording = createSafeUpload(RECORDINGS_DIR);
const uploadDatasetSample = createSafeUpload(DATASETS_DIR);

function toPublicUser(user: UserRecord): PublicUser {
  const { passwordHash: _omit, ...pub } = user;
  return pub;
}

function csvEscape(value: unknown): string {
  const str = String(value ?? '');
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

// ============================================================================
// PUBLIC HEALTH & AUTH ROUTES
// ============================================================================

apiRouter.get('/health', async (_req, res) => {
  await aiBridge.checkFastApiHealth();
  res.json(aiBridge.getSystemHealth());
});

apiRouter.get('/auth/status', (_req, res) => {
  const state = taraStore.getState();
  const hasEnvAdminPasscode = Boolean(process.env.TARA_ADMIN_PASSCODE?.trim());
  res.json({
    adminClaimed: state.adminClaimed || hasEnvAdminPasscode,
    hasUsers: state.users.length > 0,
    demoAccessAvailable: true,
  });
});

apiRouter.post('/auth/bootstrap-admin', authRateLimit(15, 60_000), async (req, res) => {
  const state = taraStore.getState();
  const envPasscode = process.env.TARA_ADMIN_PASSCODE?.trim();

  if (state.adminClaimed && !envPasscode) {
    res.status(409).json({ error: 'Administrator account has already been claimed.' });
    return;
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';

  if (!name || !email || !email.includes('@') || password.length < 8) {
    res.status(400).json({
      error: 'Valid name, email address, and password (minimum 8 characters) are required.',
    });
    return;
  }

  if (envPasscode && passcode !== envPasscode) {
    res.status(403).json({ error: 'Invalid server administrator bootstrap passcode.' });
    return;
  }

  if (state.users.some((u) => u.email === email)) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const now = new Date().toISOString();
  const adminUser: UserRecord = {
    id: `usr-${crypto.randomUUID().slice(0, 8)}`,
    name,
    email,
    passwordHash,
    role: 'Administrator',
    callsign: 'FLIGHT-DIR-01',
    active: true,
    createdAt: now,
    lastLoginAt: now,
  };

  state.users.push(adminUser);
  state.adminClaimed = true;
  taraStore.save();

  const pub = toPublicUser(adminUser);
  const token = signAuthToken(pub);
  res.status(201).json({ user: pub, token });
});

apiRouter.post('/auth/register', authRateLimit(25, 60_000), async (req, res) => {
  const state = taraStore.getState();
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const requestedRole = req.body?.role as UserRole | undefined;
  const callsign =
    typeof req.body?.callsign === 'string' && req.body.callsign.trim()
      ? req.body.callsign.trim().toUpperCase().slice(0, 20)
      : `BAS-OP-${String(state.users.length + 1).padStart(2, '0')}`;

  if (!name || !email || !email.includes('@') || password.length < 8) {
    res.status(400).json({
      error: 'Please enter a valid name, email, and password of at least 8 characters.',
    });
    return;
  }

  if (state.users.some((u) => u.email === email)) {
    res.status(409).json({ error: 'An account with that email already exists.' });
    return;
  }

  // Only allow non-admin self-registration unless admin has not yet been claimed
  const allowedSelfRoles: UserRole[] = ['Mission Operator', 'Researcher', 'Viewer'];
  let role: UserRole = 'Mission Operator';
  if (requestedRole === 'Administrator' && !state.adminClaimed && !process.env.TARA_ADMIN_PASSCODE) {
    role = 'Administrator';
    state.adminClaimed = true;
  } else if (requestedRole && allowedSelfRoles.includes(requestedRole)) {
    role = requestedRole;
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const now = new Date().toISOString();
  const user: UserRecord = {
    id: `usr-${crypto.randomUUID().slice(0, 8)}`,
    name,
    email,
    passwordHash,
    role,
    callsign,
    active: true,
    createdAt: now,
    lastLoginAt: now,
  };

  state.users.push(user);
  taraStore.save();

  const pub = toPublicUser(user);
  const token = signAuthToken(pub);
  res.status(201).json({ user: pub, token });
});

apiRouter.post('/auth/login', authRateLimit(30, 60_000), async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }

  const state = taraStore.getState();
  const user = state.users.find((u) => u.email === email);
  if (!user) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }
  if (!user.active) {
    res.status(403).json({ error: 'This operator account has been deactivated.' });
    return;
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  user.lastLoginAt = new Date().toISOString();
  taraStore.save();

  const pub = toPublicUser(user);
  const token = signAuthToken(pub);
  res.json({ user: pub, token });
});

/**
 * Ephemeral server-signed Demo Mission Control session so evaluators can explore
 * the full platform without hardcoded passwords in source code.
 */
apiRouter.post('/auth/demo', authRateLimit(30, 60_000), (req, res) => {
  const requestedRole = req.body?.role as UserRole | undefined;
  const state = taraStore.getState();

  const allowedDemoRoles: UserRole[] = state.adminClaimed
    ? ['Mission Operator', 'Researcher', 'Viewer']
    : ['Administrator', 'Mission Operator', 'Researcher', 'Viewer'];

  const role: UserRole =
    requestedRole && allowedDemoRoles.includes(requestedRole)
      ? requestedRole
      : state.adminClaimed
        ? 'Mission Operator'
        : 'Administrator';

  const demoUser: PublicUser = {
    id: 'demo-operator-session',
    name: role === 'Administrator' ? 'Cmdr. Devika Rao (Demo)' : `BAS ${role} (Demo)`,
    email: 'demo.ops@bas-tara.org',
    role,
    callsign: role === 'Administrator' ? 'FLIGHT-DIR' : 'CAPCOM-02',
    active: true,
    createdAt: new Date().toISOString(),
    lastLoginAt: new Date().toISOString(),
  };

  const token = signAuthToken(demoUser);
  res.json({ user: demoUser, token, isDemoSession: true });
});

apiRouter.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});

apiRouter.post('/auth/logout', requireAuth, (_req, res) => {
  res.json({ ok: true });
});

// ============================================================================
// PROTECTED OPERATIONAL ROUTES
// ============================================================================

apiRouter.get('/dashboard/overview', requireAuth, (_req, res) => {
  const state = taraStore.getState();
  const activeMission = state.missions.find((m) => m.status === 'Active') || state.missions[0];
  const activeExperiment =
    state.experiments.find((e) => e.id === activeMission?.activeExperimentId) ||
    state.experiments[0];
  const activeRun =
    state.verificationRuns.find((r) => r.experimentId === activeExperiment?.id) ||
    state.verificationRuns[0];

  const openAlerts = state.alerts.filter((a) => a.status === 'Open');
  const recentActivities = state.activityEvents.slice(0, 20);

  // Compute activity frequency distribution from actual stored activity events
  const activityCounts = new Map<string, number>();
  for (const ev of state.activityEvents) {
    activityCounts.set(ev.activity, (activityCounts.get(ev.activity) || 0) + 1);
  }
  const activityDistribution = Array.from(activityCounts.entries())
    .map(([activity, count]) => ({ activity, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  res.json({
    mission: activeMission,
    activeExperiment,
    verificationRun: activeRun,
    health: aiBridge.getSystemHealth(),
    summary: {
      totalExperiments: state.experiments.length,
      activeCameras: state.cameras.filter((c) => c.status === 'Online' || c.status === 'Demo').length,
      totalCameras: state.cameras.length,
      activeAstronautCount: activeMission?.activeAstronauts.length || 0,
      openAlertsCount: openAlerts.length,
      totalActivitiesLogged: state.activityEvents.length,
      deviationsCount: activeRun?.deviationsCount || 0,
      completionPct: activeRun?.overallCompletionPct || 0,
    },
    recentActivities,
    recentAlerts: state.alerts.slice(0, 6),
    activityDistribution,
    fpsHistory: state.metrics.fpsHistory.slice(-20),
  });
});

// MISSIONS
apiRouter.get('/missions', requireAuth, (_req, res) => {
  res.json({ missions: taraStore.getState().missions });
});

apiRouter.patch(
  '/missions/:id/active-experiment',
  requireAuth,
  requireRole('Administrator', 'Mission Operator'),
  (req, res) => {
    const state = taraStore.getState();
    const mission = state.missions.find((m) => m.id === req.params.id);
    if (!mission) {
      res.status(404).json({ error: 'Mission not found.' });
      return;
    }
    const experimentId = typeof req.body?.experimentId === 'string' ? req.body.experimentId : '';
    const exp = state.experiments.find((e) => e.id === experimentId);
    if (!exp) {
      res.status(404).json({ error: 'Experiment not found.' });
      return;
    }
    mission.activeExperimentId = exp.id;
    exp.status = 'Active';
    taraStore.save();
    res.json({ mission });
  }
);

// EXPERIMENTS CRUD
apiRouter.get('/experiments', requireAuth, (_req, res) => {
  res.json({ experiments: taraStore.getState().experiments });
});

apiRouter.post(
  '/experiments',
  requireAuth,
  requireRole('Administrator', 'Mission Operator'),
  (req, res) => {
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    const missionId = typeof body.missionId === 'string' ? body.missionId : 'mis-bas-01';
    const assignedCameraId =
      typeof body.assignedCameraId === 'string' ? body.assignedCameraId : 'cam-crm-01';

    if (!name || !code) {
      res.status(400).json({ error: 'Experiment name and Experiment ID code are required.' });
      return;
    }

    const rawSteps = Array.isArray(body.steps) ? body.steps : [];
    if (rawSteps.length === 0) {
      res.status(400).json({ error: 'At least one procedure verification step is required.' });
      return;
    }

    const steps: ExperimentStepDefinition[] = rawSteps.map((s: Record<string, unknown>, idx: number) => ({
      id: typeof s.id === 'string' && s.id ? s.id : `step-${Date.now()}-${idx + 1}`,
      order: idx + 1,
      title: String(s.title || `Step ${idx + 1}`).trim(),
      description: String(s.description || '').trim(),
      expectedActivity: (s.expectedActivity as ActivityCategory) || 'Manipulating equipment',
      requiredObject: typeof s.requiredObject === 'string' && s.requiredObject.trim() ? s.requiredObject.trim() : undefined,
      requiredInteraction: s.requiredInteraction as ExperimentStepDefinition['requiredInteraction'],
      required: s.required !== false,
      optional: Boolean(s.optional),
      minConfidence: Math.max(0.3, Math.min(0.99, Number(s.minConfidence) || 0.72)),
      minHoldSeconds: Math.max(0.5, Math.min(60, Number(s.minHoldSeconds) || 2)),
      maxDurationSeconds: Math.max(10, Math.min(600, Number(s.maxDurationSeconds) || 60)),
      waitingPeriodSeconds: Math.max(0, Math.min(120, Number(s.waitingPeriodSeconds) || 0)),
      allowedGapSeconds: s.allowedGapSeconds !== undefined && s.allowedGapSeconds !== '' ? Math.max(0, Math.min(60, Number(s.allowedGapSeconds))) : undefined,
      allowRepeat: Boolean(s.allowRepeat),
      dependsOnStepIds: Array.isArray(s.dependsOnStepIds) ? s.dependsOnStepIds.map((x) => String(x)).filter(Boolean) : undefined,
      requiresManualConfirmation: Boolean(s.requiresManualConfirmation),
      recoveryInstruction: typeof s.recoveryInstruction === 'string' && s.recoveryInstruction.trim() ? s.recoveryInstruction.trim() : undefined,
    }));

    const now = new Date().toISOString();
    const created: ExperimentRecord = {
      id: `exp-${crypto.randomUUID().slice(0, 8)}`,
      code,
      name,
      description,
      missionId,
      expectedDurationMinutes: Math.max(1, Number(body.expectedDurationMinutes) || 15),
      assignedCameraId,
      requiredEquipment: Array.isArray(body.requiredEquipment)
        ? body.requiredEquipment.map((x: unknown) => String(x).trim()).filter(Boolean)
        : [],
      completionCriteria: String(body.completionCriteria || 'Verify all required workflow steps.'),
      steps,
      status: 'Scheduled',
      createdAt: now,
      updatedAt: now,
    };

    const state = taraStore.getState();
    state.experiments.unshift(created);
    state.verificationRuns.unshift(createVerificationRun(created, 'demo'));
    taraStore.save();
    res.status(201).json({ experiment: created });
  }
);

apiRouter.put(
  '/experiments/:id',
  requireAuth,
  requireRole('Administrator', 'Mission Operator'),
  (req, res) => {
    const state = taraStore.getState();
    const idx = state.experiments.findIndex((e) => e.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Experiment not found.' });
      return;
    }

    const existing = state.experiments[idx];
    const body = req.body || {};
    const updatedSteps: ExperimentStepDefinition[] = Array.isArray(body.steps)
      ? body.steps.map((s: Record<string, unknown>, i: number) => ({
          id: typeof s.id === 'string' && s.id ? s.id : `step-${Date.now()}-${i + 1}`,
          order: i + 1,
          title: String(s.title || `Step ${i + 1}`).trim(),
          description: String(s.description || '').trim(),
          expectedActivity: (s.expectedActivity as ActivityCategory) || 'Manipulating equipment',
          requiredObject:
            typeof s.requiredObject === 'string' && s.requiredObject.trim()
              ? s.requiredObject.trim()
              : undefined,
          requiredInteraction: s.requiredInteraction as ExperimentStepDefinition['requiredInteraction'],
          required: s.required !== false,
          optional: Boolean(s.optional),
          minConfidence: Math.max(0.3, Math.min(0.99, Number(s.minConfidence) || 0.72)),
          minHoldSeconds: Math.max(0.5, Math.min(60, Number(s.minHoldSeconds) || 2)),
          maxDurationSeconds: Math.max(10, Math.min(600, Number(s.maxDurationSeconds) || 60)),
          waitingPeriodSeconds: Math.max(0, Math.min(120, Number(s.waitingPeriodSeconds) || 0)),
          allowedGapSeconds: s.allowedGapSeconds !== undefined && s.allowedGapSeconds !== '' ? Math.max(0, Math.min(60, Number(s.allowedGapSeconds))) : undefined,
          allowRepeat: Boolean(s.allowRepeat),
          dependsOnStepIds: Array.isArray(s.dependsOnStepIds) ? s.dependsOnStepIds.map((x) => String(x)).filter(Boolean) : undefined,
          requiresManualConfirmation: Boolean(s.requiresManualConfirmation),
          recoveryInstruction: typeof s.recoveryInstruction === 'string' && s.recoveryInstruction.trim() ? s.recoveryInstruction.trim() : undefined,
        }))
      : existing.steps;

    const updated: ExperimentRecord = {
      ...existing,
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : existing.name,
      code: typeof body.code === 'string' && body.code.trim() ? body.code.trim().toUpperCase() : existing.code,
      description: typeof body.description === 'string' ? body.description.trim() : existing.description,
      missionId: typeof body.missionId === 'string' ? body.missionId : existing.missionId,
      expectedDurationMinutes: Number(body.expectedDurationMinutes) || existing.expectedDurationMinutes,
      assignedCameraId: typeof body.assignedCameraId === 'string' ? body.assignedCameraId : existing.assignedCameraId,
      requiredEquipment: Array.isArray(body.requiredEquipment)
        ? body.requiredEquipment.map((x: unknown) => String(x).trim()).filter(Boolean)
        : existing.requiredEquipment,
      completionCriteria:
        typeof body.completionCriteria === 'string' ? body.completionCriteria : existing.completionCriteria,
      status: body.status || existing.status,
      steps: updatedSteps,
      updatedAt: new Date().toISOString(),
    };

    state.experiments[idx] = updated;
    // Refresh verification run structure if steps changed
    const runIdx = state.verificationRuns.findIndex((r) => r.experimentId === updated.id);
    if (runIdx !== -1) {
      state.verificationRuns[runIdx] = createVerificationRun(updated, state.verificationRuns[runIdx].source);
    }
    taraStore.save();
    res.json({ experiment: updated });
  }
);

apiRouter.delete(
  '/experiments/:id',
  requireAuth,
  requireRole('Administrator', 'Mission Operator'),
  (req, res) => {
    const state = taraStore.getState();
    const before = state.experiments.length;
    state.experiments = state.experiments.filter((e) => e.id !== req.params.id);
    if (state.experiments.length === before) {
      res.status(404).json({ error: 'Experiment not found.' });
      return;
    }
    state.verificationRuns = state.verificationRuns.filter((r) => r.experimentId !== req.params.id);
    taraStore.save();
    res.json({ deleted: true });
  }
);

// EXPERIMENT VERIFICATION ENGINE
apiRouter.get('/verification/runs', requireAuth, (_req, res) => {
  res.json({ runs: taraStore.getState().verificationRuns });
});

apiRouter.get('/verification/:experimentId/state', requireAuth, (req, res) => {
  const state = taraStore.getState();
  const run = state.verificationRuns.find((r) => r.experimentId === req.params.experimentId);
  if (!run) {
    res.status(404).json({ error: 'Verification run not found.' });
    return;
  }
  const deviations = state.alerts.filter((a) => a.experimentId === req.params.experimentId);
  const activities = state.activityEvents.filter((a) => a.experimentId === req.params.experimentId).slice(0, 60);
  res.json({ run, deviations, activities });
});

apiRouter.post(
  '/verification/:experimentId/start',
  requireAuth,
  requireRole('Administrator', 'Mission Operator', 'Researcher'),
  (req, res) => {
    const state = taraStore.getState();
    const exp = state.experiments.find((e) => e.id === req.params.experimentId);
    if (!exp) {
      res.status(404).json({ error: 'Experiment not found.' });
      return;
    }
    const source = req.body?.source === 'client-cv' || req.body?.source === 'fastapi' ? req.body.source : 'demo';
    const fresh = createVerificationRun(exp, source, undefined, state.config.activeModelId);
    const idx = state.verificationRuns.findIndex((r) => r.experimentId === exp.id);
    if (idx === -1) state.verificationRuns.unshift(fresh);
    else state.verificationRuns[idx] = fresh;
    exp.status = 'Active';
    aiBridge.resetLegacySession(exp.id);
    taraStore.save();
    aiBridge.emitEvent('experiment.step.started', { experimentId: exp.id, run: fresh });
    aiBridge.emitEvent('experiment:step_started', { experimentId: exp.id, run: fresh });
    res.json({ run: fresh });
  }
);

apiRouter.post(
  '/verification/:experimentId/pause',
  requireAuth,
  requireRole('Administrator', 'Mission Operator'),
  (req: AuthenticatedRequest, res) => {
    const state = taraStore.getState();
    const runIdx = state.verificationRuns.findIndex((r) => r.experimentId === req.params.experimentId);
    if (runIdx === -1) {
      res.status(404).json({ error: 'Verification run not found.' });
      return;
    }
    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Paused by operator.';
    const updated = pauseVerificationRun(
      state.verificationRuns[runIdx],
      req.user?.name || 'Operator',
      new Date().toISOString(),
      reason
    );
    state.verificationRuns[runIdx] = updated;
    taraStore.save();
    aiBridge.emitEvent('experiment:paused', { experimentId: req.params.experimentId, run: updated });
    res.json({ run: updated });
  }
);

apiRouter.post(
  '/verification/:experimentId/resume',
  requireAuth,
  requireRole('Administrator', 'Mission Operator'),
  (req: AuthenticatedRequest, res) => {
    const state = taraStore.getState();
    const runIdx = state.verificationRuns.findIndex((r) => r.experimentId === req.params.experimentId);
    if (runIdx === -1) {
      res.status(404).json({ error: 'Verification run not found.' });
      return;
    }
    const updated = resumeVerificationRun(
      state.verificationRuns[runIdx],
      req.user?.name || 'Operator',
      new Date().toISOString()
    );
    state.verificationRuns[runIdx] = updated;
    taraStore.save();
    aiBridge.emitEvent('experiment.step.started', { experimentId: req.params.experimentId, run: updated });
    aiBridge.emitEvent('experiment:step_started', { experimentId: req.params.experimentId, run: updated });
    res.json({ run: updated });
  }
);

apiRouter.post(
  ['/verification/:experimentId/reset', '/verification/:experimentId/restart'],
  requireAuth,
  requireRole('Administrator', 'Mission Operator', 'Researcher'),
  (req, res) => {
    const state = taraStore.getState();
    const exp = state.experiments.find((e) => e.id === req.params.experimentId);
    if (!exp) {
      res.status(404).json({ error: 'Experiment not found.' });
      return;
    }
    const source = req.body?.source === 'client-cv' || req.body?.source === 'fastapi' ? req.body.source : 'demo';
    const fresh = createVerificationRun(exp, source, undefined, state.config.activeModelId);
    const idx = state.verificationRuns.findIndex((r) => r.experimentId === exp.id);
    if (idx === -1) {
      state.verificationRuns.unshift(fresh);
    } else {
      state.verificationRuns[idx] = fresh;
    }
    aiBridge.resetLegacySession(exp.id);
    taraStore.save();
    aiBridge.emitEvent('experiment.step.started', { experimentId: exp.id, run: fresh });
    aiBridge.emitEvent('experiment:step_started', { experimentId: exp.id, run: fresh });
    res.json({ run: fresh });
  }
);

apiRouter.post(
  '/verification/:experimentId/confirm-step',
  requireAuth,
  requireRole('Administrator', 'Mission Operator'),
  (req: AuthenticatedRequest, res) => {
    const state = taraStore.getState();
    const runIdx = state.verificationRuns.findIndex((r) => r.experimentId === req.params.experimentId);
    if (runIdx === -1) {
      res.status(404).json({ error: 'Verification run not found.' });
      return;
    }
    const stepId = typeof req.body?.stepId === 'string' ? req.body.stepId : '';
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 300)
        : 'Operator visually confirmed step completion.';
    if (!stepId) {
      res.status(400).json({ error: 'stepId is required.' });
      return;
    }

    const updated = confirmVerificationStep(
      state.verificationRuns[runIdx],
      stepId,
      req.user?.name || 'Operator',
      new Date().toISOString(),
      reason,
      req.user?.role
    );
    state.verificationRuns[runIdx] = updated;
    taraStore.save();
    aiBridge.emitEvent('experiment.step.completed', {
      experimentId: req.params.experimentId,
      run: updated,
    });
    aiBridge.emitEvent('experiment:step_completed', {
      experimentId: req.params.experimentId,
      run: updated,
    });
    res.json({ run: updated });
  }
);

apiRouter.post(
  '/verification/:experimentId/override-step',
  requireAuth,
  requireRole('Administrator', 'Mission Operator'),
  (req: AuthenticatedRequest, res) => {
    const state = taraStore.getState();
    const runIdx = state.verificationRuns.findIndex((r) => r.experimentId === req.params.experimentId);
    if (runIdx === -1) {
      res.status(404).json({ error: 'Verification run not found.' });
      return;
    }
    const stepId = typeof req.body?.stepId === 'string' ? req.body.stepId : '';
    const newStatus = req.body?.newStatus as StepVerificationStatus | undefined;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
    const allowedStatuses: StepVerificationStatus[] = [
      'Completed',
      'Skipped',
      'Deviated',
      'Failed',
      'In Progress',
      'Awaiting Confirmation',
    ];
    if (!stepId || !newStatus || !allowedStatuses.includes(newStatus) || reason.length < 3) {
      res.status(400).json({
        error: 'stepId, valid newStatus, and an audit reason (min 3 chars) are required for operator overrides.',
      });
      return;
    }

    const updated = overrideVerificationStep({
      run: state.verificationRuns[runIdx],
      stepId,
      newStatus,
      operatorName: req.user?.name || 'Operator',
      operatorRole: req.user?.role,
      reason,
      timestamp: new Date().toISOString(),
    });
    state.verificationRuns[runIdx] = updated;
    taraStore.save();
    aiBridge.emitEvent('experiment.step.completed', {
      experimentId: req.params.experimentId,
      run: updated,
    });
    aiBridge.emitEvent('experiment:step_completed', {
      experimentId: req.params.experimentId,
      run: updated,
    });
    res.json({ run: updated });
  }
);

apiRouter.post(
  '/verification/:experimentId/retry-step',
  requireAuth,
  requireRole('Administrator', 'Mission Operator'),
  (req: AuthenticatedRequest, res) => {
    const state = taraStore.getState();
    const runIdx = state.verificationRuns.findIndex((r) => r.experimentId === req.params.experimentId);
    if (runIdx === -1) {
      res.status(404).json({ error: 'Verification run not found.' });
      return;
    }
    const stepId = typeof req.body?.stepId === 'string' ? req.body.stepId : '';
    if (!stepId) {
      res.status(400).json({ error: 'stepId is required.' });
      return;
    }

    const updated = retryVerificationStep(
      state.verificationRuns[runIdx],
      stepId,
      new Date().toISOString(),
      req.user?.name || 'Operator'
    );
    state.verificationRuns[runIdx] = updated;
    taraStore.save();
    aiBridge.emitEvent('experiment.step.started', {
      experimentId: req.params.experimentId,
      run: updated,
    });
    aiBridge.emitEvent('experiment:step_started', {
      experimentId: req.params.experimentId,
      run: updated,
    });
    res.json({ run: updated });
  }
);

apiRouter.get('/models', requireAuth, (_req, res) => {
  const state = taraStore.getState();
  res.json({
    activeModelId: state.config.activeModelId,
    models: aiBridge.getModelCatalog(),
    thresholds: state.config.thresholds,
  });
});

// AI FRAME OBSERVATION INGESTION (Client CV / FastAPI / Demo Stream)
apiRouter.post('/ai/ingest-observation', requireAuth, (req, res) => {
  const body = req.body || {};
  const cameraId = typeof body.cameraId === 'string' ? body.cameraId : 'cam-crm-01';
  const source =
    body.source === 'fastapi' || body.source === 'client-cv' || body.source === 'demo'
      ? body.source
      : 'demo';

  const result = aiBridge.ingestFrameObservation({
    cameraId,
    experimentId: typeof body.experimentId === 'string' ? body.experimentId : undefined,
    source,
    fps: Number(body.fps) || 15,
    latencyMs: Number(body.latencyMs) || 32,
    rawActivity: (body.rawActivity as ActivityCategory) || 'Standing',
    rawConfidence: Math.max(0.1, Math.min(0.99, Number(body.rawConfidence) || 0.78)),
    astronautTrackId: typeof body.astronautTrackId === 'string' ? body.astronautTrackId : 'AST-01',
    personsCount: Number(body.personsCount) || 1,
    objectsDetected: Array.isArray(body.objectsDetected) ? body.objectsDetected : [],
    interactions: Array.isArray(body.interactions) ? body.interactions : [],
    deltaSec: Math.max(0.1, Math.min(10, Number(body.deltaSec) || 1)),
    videoTimestampSec: typeof body.videoTimestampSec === 'number' ? Math.max(0, body.videoTimestampSec) : undefined,
    evidence: body.evidence && typeof body.evidence === 'object' ? body.evidence : undefined,
    modelVersion: typeof body.modelVersion === 'string' ? body.modelVersion : undefined,
    legacyLandmarks: Array.isArray(body.legacyLandmarks) ? body.legacyLandmarks : undefined,
    legacyDetections: Array.isArray(body.legacyDetections) ? body.legacyDetections : undefined,
  });

  res.json(result);
});

// ============================================================================
// AUTHORITATIVE LEGACY TARA PIPELINE API ROUTES (/api/legacy/*)
// ============================================================================

apiRouter.get('/legacy/groups', requireAuth, (_req, res) => {
  const groups = aiBridge.getLegacyGroups();
  res.json({
    groups: Object.keys(groups),
    definitions: groups,
  });
});

apiRouter.get('/legacy/status', requireAuth, (req, res) => {
  const experimentId = typeof req.query.experimentId === 'string' ? req.query.experimentId : undefined;
  res.json(aiBridge.getLegacyStatus(experimentId));
});

apiRouter.post('/legacy/evaluate', requireAuth, async (req, res) => {
  const body = req.body || {};
  const result = await aiBridge.evaluateLegacyPayload({
    experimentId: typeof body.experimentId === 'string' ? body.experimentId : undefined,
    groupName: typeof body.groupName === 'string' ? body.groupName : undefined,
    landmarks: Array.isArray(body.landmarks) ? body.landmarks : undefined,
    detections: Array.isArray(body.detections) ? body.detections : [],
    overrideActivity: typeof body.activity === 'string' ? body.activity : undefined,
    overrideConfidence: typeof body.confidence === 'number' ? body.confidence : undefined,
    width: typeof body.width === 'number' ? body.width : 640,
    height: typeof body.height === 'number' ? body.height : 480,
    fps: typeof body.fps === 'number' ? body.fps : 30,
  });
  res.json(result);
});

apiRouter.post('/legacy/reset', requireAuth, (req, res) => {
  const key =
    typeof req.body?.experimentId === 'string'
      ? req.body.experimentId
      : typeof req.body?.groupName === 'string'
        ? req.body.groupName
        : 'exp-legacy-isro-red-yellow-box';
  aiBridge.resetLegacySession(key);
  res.json({ ok: true, status: aiBridge.getLegacyStatus(key) });
});

apiRouter.get('/legacy/logs', requireAuth, (req, res) => {
  const dateStr = typeof req.query.date === 'string' ? req.query.date : undefined;
  res.json({ events: aiBridge.getLegacyLogs(dateStr) });
});

apiRouter.post('/legacy/logs/append', requireAuth, (req, res) => {
  const b = req.body || {};
  const entry = {
    timestamp:
      typeof b.timestamp === 'string' && b.timestamp.trim()
        ? b.timestamp.trim().slice(0, 32)
        : new Date().toISOString().replace('T', ' ').slice(0, 19),
    step_id: Number(b.step_id) || 1,
    expected_activity: typeof b.expected_activity === 'string' ? b.expected_activity.slice(0, 120) : '',
    detected_activity: typeof b.detected_activity === 'string' ? b.detected_activity.slice(0, 120) : 'Unknown',
    confidence: Math.max(0, Math.min(1, Number(b.confidence) || 0)),
    status: b.status === 'OUT_OF_SEQUENCE' ? ('OUT_OF_SEQUENCE' as const) : ('COMPLETED' as const),
  };
  aiBridge.appendLegacyLog(entry);
  res.status(201).json({ entry });
});

apiRouter.get('/legacy/dataset/stats', requireAuth, (req, res) => {
  const groupName =
    typeof req.query.group === 'string' && req.query.group
      ? req.query.group
      : 'ISRO Red & Yellow Box BAS Experiment';
  res.json({
    group: groupName,
    stats: aiBridge.getLegacyDatasetStats(groupName),
  });
});

apiRouter.post('/legacy/dataset/save', requireAuth, (req, res) => {
  const b = req.body || {};
  const groupName =
    typeof b.groupName === 'string' && b.groupName
      ? b.groupName
      : 'ISRO Red & Yellow Box BAS Experiment';
  const label = typeof b.label === 'string' && b.label ? b.label : 'Unknown';
  const imageBase64 = typeof b.imageBase64 === 'string' ? b.imageBase64 : undefined;
  const metadata = b.metadata && typeof b.metadata === 'object' ? b.metadata : {};
  const out = aiBridge.saveLegacyDatasetSample({ groupName, label, imageBase64, metadata });
  res.status(201).json(out);
});

apiRouter.post('/legacy/dataset/clear', requireAuth, (req, res) => {
  const b = req.body || {};
  const groupName = typeof b.groupName === 'string' ? b.groupName : undefined;
  const groupOnly = Boolean(b.groupOnly);
  const out = aiBridge.clearLegacyDataset(groupName, groupOnly);
  res.json(out);
});

apiRouter.post('/legacy/process-frame', requireAuth, async (req, res) => {
  const b = req.body || {};
  const imageBase64 = typeof b.imageBase64 === 'string' ? b.imageBase64 : '';
  const groupName =
    typeof b.groupName === 'string' && b.groupName
      ? b.groupName
      : 'ISRO Red & Yellow Box BAS Experiment';
  if (!imageBase64) {
    res.status(400).json({ error: 'imageBase64 is required.' });
    return;
  }
  const out = await aiBridge.proxyLegacyFrameToPython({ imageBase64, groupName });
  if (!out.online) {
    res.status(503).json({ online: false, error: 'Python YOLOv8n AI microservice is offline.' });
    return;
  }
  res.json(out);
});

apiRouter.get('/legacy/telemetry', requireAuth, (req, res) => {
  const experimentId = typeof req.query.experimentId === 'string' ? req.query.experimentId : undefined;
  res.json(aiBridge.getLegacyStatus(experimentId).telemetry);
});

apiRouter.get('/legacy/report/:experimentId', requireAuth, (req: AuthenticatedRequest, res) => {
  const html = aiBridge.generateLegacyHtmlReport(
    String(req.params.experimentId),
    req.user?.name || 'ISRO Astronaut Crew Payload Specialist'
  );
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

apiRouter.post('/monitoring/session-state', requireAuth, (req, res) => {
  const { status, cameraId, source } = req.body || {};
  const state = taraStore.getState();
  const cam = state.cameras.find((c) => c.id === cameraId);
  if (cam) {
    cam.status = status === 'started' ? (source === 'demo' ? 'Demo' : 'Online') : 'Offline';
    cam.lastHeartbeatAt = new Date().toISOString();
    taraStore.save();
  }
  if (status === 'started') {
    aiBridge.emitEvent('monitoring.started', { cameraId, source, timestamp: new Date().toISOString() });
  } else if (status === 'stopped') {
    aiBridge.resetCameraWindow(cameraId || 'cam-crm-01');
    aiBridge.emitEvent('monitoring.stopped', { cameraId, timestamp: new Date().toISOString() });
  }
  res.json({ ok: true });
});

// ACTIVITIES & INTERACTIONS
apiRouter.get('/activities', requireAuth, (req, res) => {
  const state = taraStore.getState();
  const activityFilter = typeof req.query.activity === 'string' ? req.query.activity : '';
  const sourceFilter = typeof req.query.source === 'string' ? req.query.source : '';
  const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 80));

  let items = state.activityEvents;
  if (activityFilter && activityFilter !== 'All') {
    items = items.filter((a) => a.activity === activityFilter);
  }
  if (sourceFilter && sourceFilter !== 'All') {
    items = items.filter((a) => a.source === sourceFilter);
  }

  res.json({
    activities: items.slice(0, limit),
    interactions: state.interactionEvents.slice(0, 50),
    categories: state.config.activityCategories,
    activeModelId: state.config.activeModelId,
  });
});

// ALERTS & INCIDENTS
apiRouter.get('/alerts', requireAuth, (req, res) => {
  const state = taraStore.getState();
  const severity = typeof req.query.severity === 'string' ? req.query.severity : '';
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const missionId = typeof req.query.missionId === 'string' ? req.query.missionId : '';

  let alerts = state.alerts;
  if (severity && severity !== 'All') {
    alerts = alerts.filter((a) => a.severity === severity);
  }
  if (status && status !== 'All') {
    alerts = alerts.filter((a) => a.status === status);
  }
  if (missionId && missionId !== 'All') {
    alerts = alerts.filter((a) => a.missionId === missionId);
  }

  res.json({ alerts });
});

apiRouter.patch(
  '/alerts/:id/status',
  requireAuth,
  requireRole('Administrator', 'Mission Operator', 'Researcher'),
  (req: AuthenticatedRequest, res) => {
    const state = taraStore.getState();
    const alert = state.alerts.find((a) => a.id === req.params.id);
    if (!alert) {
      res.status(404).json({ error: 'Alert not found.' });
      return;
    }

    const nextStatus = req.body?.status;
    if (nextStatus !== 'Acknowledged' && nextStatus !== 'Resolved' && nextStatus !== 'Open') {
      res.status(400).json({ error: 'Invalid status value.' });
      return;
    }

    const now = new Date().toISOString();
    alert.status = nextStatus;
    if (nextStatus === 'Acknowledged') {
      alert.acknowledgedBy = req.user?.name || 'Operator';
      alert.acknowledgedAt = now;
    } else if (nextStatus === 'Resolved') {
      alert.resolvedBy = req.user?.name || 'Operator';
      alert.resolvedAt = now;
    }

    taraStore.save();
    aiBridge.emitEvent('alert.updated', alert);
    res.json({ alert });
  }
);

apiRouter.post(
  '/alerts/:id/notes',
  requireAuth,
  requireRole('Administrator', 'Mission Operator', 'Researcher'),
  (req: AuthenticatedRequest, res) => {
    const state = taraStore.getState();
    const alert = state.alerts.find((a) => a.id === req.params.id);
    if (!alert) {
      res.status(404).json({ error: 'Alert not found.' });
      return;
    }

    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text) {
      res.status(400).json({ error: 'Investigation note text cannot be empty.' });
      return;
    }

    const note: AlertNote = {
      id: `note-${Date.now()}`,
      authorName: req.user?.name || 'Operator',
      authorRole: req.user?.role || 'Mission Operator',
      text,
      createdAt: new Date().toISOString(),
    };
    alert.notes.push(note);
    taraStore.save();
    res.status(201).json({ alert, note });
  }
);

// VIDEO RECORDINGS
apiRouter.get('/recordings', requireAuth, (_req, res) => {
  res.json({ recordings: taraStore.getState().recordings });
});

apiRouter.post(
  '/recordings/upload',
  requireAuth,
  requireRole('Administrator', 'Mission Operator', 'Researcher'),
  uploadRecording.single('video'),
  (req: AuthenticatedRequest, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Please select a valid video file to upload.' });
      return;
    }

    const title =
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim()
        : req.file.originalname.replace(/\.[^.]+$/, '');
    const missionId = typeof req.body?.missionId === 'string' ? req.body.missionId : 'mis-bas-01';
    const experimentId =
      typeof req.body?.experimentId === 'string' && req.body.experimentId
        ? req.body.experimentId
        : undefined;
    const cameraId = typeof req.body?.cameraId === 'string' ? req.body.cameraId : 'cam-crm-02';
    const durationSec = Math.max(1, Number(req.body?.durationSec) || 30);

    const record: RecordingRecord = {
      id: `rec-${crypto.randomUUID().slice(0, 8)}`,
      title,
      filename: req.file.filename,
      url: `/uploads/recordings/${req.file.filename}`,
      missionId,
      experimentId,
      cameraId,
      durationSec,
      sizeBytes: req.file.size,
      mimeType: req.file.mimetype || 'video/mp4',
      source: 'client-cv',
      uploadedBy: req.user?.name || 'Operator',
      createdAt: new Date().toISOString(),
      hasDetectionOverlays: true,
      markers: [
        {
          timestampSec: 2,
          type: 'activity',
          label: 'Uploaded Footage Indexed',
          confidence: 0.9,
          details: `Ingested ${req.file.originalname} (${(req.file.size / 1024 / 1024).toFixed(2)} MB).`,
        },
      ],
    };

    const state = taraStore.getState();
    state.recordings.unshift(record);
    taraStore.save();
    res.status(201).json({ recording: record });
  }
);

apiRouter.delete(
  '/recordings/:id',
  requireAuth,
  requireRole('Administrator', 'Mission Operator'),
  (req, res) => {
    const state = taraStore.getState();
    const rec = state.recordings.find((r) => r.id === req.params.id);
    if (!rec) {
      res.status(404).json({ error: 'Recording not found.' });
      return;
    }
    if (rec.filename && !rec.filename.endsWith('.synth')) {
      const target = path.resolve(RECORDINGS_DIR, rec.filename);
      if (target.startsWith(RECORDINGS_DIR + path.sep) && fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    }
    state.recordings = state.recordings.filter((r) => r.id !== req.params.id);
    taraStore.save();
    res.json({ deleted: true });
  }
);

// DATASET MANAGEMENT
apiRouter.get('/datasets', requireAuth, (_req, res) => {
  const datasets = taraStore.getState().datasets.map((ds) => ({
    ...ds,
    readiness: validateDatasetReadiness(ds),
  }));
  res.json({ datasets });
});

apiRouter.post(
  '/datasets',
  requireAuth,
  requireRole('Administrator', 'Researcher', 'Mission Operator'),
  (req: AuthenticatedRequest, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const classes: ActivityCategory[] = Array.isArray(req.body?.classes) && req.body.classes.length > 0
      ? req.body.classes
      : ['Picking up an object', 'Manipulating equipment', 'Placing an object'];

    if (!name) {
      res.status(400).json({ error: 'Dataset name is required.' });
      return;
    }

    const now = new Date().toISOString();
    const dataset: DatasetRecord = {
      id: `ds-${crypto.randomUUID().slice(0, 8)}`,
      name,
      description,
      version: '0.1.0-raw',
      stage: 'Raw Footage',
      classes,
      samples: [],
      createdBy: req.user?.name || 'Researcher',
      createdAt: now,
      updatedAt: now,
    };

    taraStore.getState().datasets.unshift(dataset);
    taraStore.save();
    res.status(201).json({ dataset, readiness: validateDatasetReadiness(dataset) });
  }
);

apiRouter.post(
  '/datasets/:id/samples',
  requireAuth,
  requireRole('Administrator', 'Researcher', 'Mission Operator'),
  uploadDatasetSample.single('file'),
  (req, res) => {
    const state = taraStore.getState();
    const dataset = state.datasets.find((d) => d.id === req.params.id);
    if (!dataset) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }

    const activityClass = (req.body?.activityClass as ActivityCategory) || dataset.classes[0] || 'Standing';
    const durationSec = Math.max(1, Number(req.body?.durationSec) || 10);
    const extractedFramesCount = Math.max(5, Math.round(durationSec * 15));
    const filename = req.file ? req.file.originalname : String(req.body?.filename || '').trim();

    if (!filename) {
      res.status(400).json({ error: 'A video sample file or sample filename is required.' });
      return;
    }

    const sample: DatasetSample = {
      id: `smp-${crypto.randomUUID().slice(0, 8)}`,
      filename,
      url: req.file ? `/uploads/datasets/${req.file.filename}` : undefined,
      sizeBytes: req.file ? req.file.size : Number(req.body?.sizeBytes) || 2_400_000,
      extractedFramesCount,
      durationSec,
      activityClass,
      annotations: [],
      uploadedAt: new Date().toISOString(),
    };

    dataset.samples.unshift(sample);
    if (!dataset.classes.includes(activityClass)) {
      dataset.classes.push(activityClass);
    }
    dataset.stage = 'Extracted Frames';
    dataset.updatedAt = new Date().toISOString();
    taraStore.save();

    res.status(201).json({ dataset, sample, readiness: validateDatasetReadiness(dataset) });
  }
);

apiRouter.post(
  '/datasets/:id/samples/:sampleId/annotations',
  requireAuth,
  requireRole('Administrator', 'Researcher', 'Mission Operator'),
  (req: AuthenticatedRequest, res) => {
    const state = taraStore.getState();
    const dataset = state.datasets.find((d) => d.id === req.params.id);
    if (!dataset) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    const sample = dataset.samples.find((s) => s.id === req.params.sampleId);
    if (!sample) {
      res.status(404).json({ error: 'Dataset sample not found.' });
      return;
    }

    const startFrame = Math.max(0, Number(req.body?.frameIndex) || 0);
    const endFrame =
      req.body?.endFrameIndex !== undefined && req.body?.endFrameIndex !== ''
        ? Math.max(startFrame, Number(req.body.endFrameIndex))
        : undefined;
    const startTs = Math.max(0, Number(req.body?.timestampSec) || 0);
    const endTs =
      req.body?.endTimestampSec !== undefined && req.body?.endTimestampSec !== ''
        ? Math.max(startTs, Number(req.body.endTimestampSec))
        : undefined;

    const annotation: DatasetAnnotation = {
      id: `ann-${Date.now()}-${Math.floor(Math.random() * 999)}`,
      frameIndex: startFrame,
      endFrameIndex: endFrame,
      timestampSec: startTs,
      endTimestampSec: endTs,
      activityClass: (req.body?.activityClass as ActivityCategory) || sample.activityClass,
      objectLabel: typeof req.body?.objectLabel === 'string' && req.body.objectLabel.trim() ? req.body.objectLabel.trim() : undefined,
      interactionType: typeof req.body?.interactionType === 'string' && req.body.interactionType.trim()
        ? (req.body.interactionType.trim() as InteractionType)
        : undefined,
      notes: typeof req.body?.notes === 'string' && req.body.notes.trim() ? req.body.notes.trim().slice(0, 240) : undefined,
      annotatedBy: req.user?.name || 'Annotator',
      verified: true,
      createdAt: new Date().toISOString(),
    };

    sample.annotations.push(annotation);
    const readiness = validateDatasetReadiness(dataset);
    dataset.stage = readiness.isReady ? 'Model-Ready' : 'Annotated';
    dataset.updatedAt = new Date().toISOString();
    taraStore.save();

    res.status(201).json({ dataset, annotation, readiness });
  }
);

apiRouter.put(
  '/datasets/:id/samples/:sampleId/annotations/:annotationId',
  requireAuth,
  requireRole('Administrator', 'Researcher', 'Mission Operator'),
  (req: AuthenticatedRequest, res) => {
    const state = taraStore.getState();
    const dataset = state.datasets.find((d) => d.id === req.params.id);
    const sample = dataset?.samples.find((s) => s.id === req.params.sampleId);
    const ann = sample?.annotations.find((a) => a.id === req.params.annotationId);
    if (!dataset || !sample || !ann) {
      res.status(404).json({ error: 'Annotation not found.' });
      return;
    }

    if (req.body?.frameIndex !== undefined) ann.frameIndex = Math.max(0, Number(req.body.frameIndex));
    if (req.body?.endFrameIndex !== undefined) ann.endFrameIndex = Math.max(ann.frameIndex, Number(req.body.endFrameIndex));
    if (req.body?.timestampSec !== undefined) ann.timestampSec = Math.max(0, Number(req.body.timestampSec));
    if (req.body?.endTimestampSec !== undefined) ann.endTimestampSec = Math.max(ann.timestampSec, Number(req.body.endTimestampSec));
    if (typeof req.body?.activityClass === 'string') ann.activityClass = req.body.activityClass as ActivityCategory;
    if (typeof req.body?.objectLabel === 'string') ann.objectLabel = req.body.objectLabel.trim() || undefined;
    if (typeof req.body?.interactionType === 'string') {
      ann.interactionType = (req.body.interactionType.trim() || undefined) as InteractionType | undefined;
    }
    ann.updatedAt = new Date().toISOString();

    const readiness = validateDatasetReadiness(dataset);
    dataset.stage = readiness.isReady ? 'Model-Ready' : 'Annotated';
    dataset.updatedAt = ann.updatedAt;
    taraStore.save();
    res.json({ dataset, annotation: ann, readiness });
  }
);

apiRouter.delete(
  '/datasets/:id/samples/:sampleId/annotations/:annotationId',
  requireAuth,
  requireRole('Administrator', 'Researcher', 'Mission Operator'),
  (req, res) => {
    const state = taraStore.getState();
    const dataset = state.datasets.find((d) => d.id === req.params.id);
    const sample = dataset?.samples.find((s) => s.id === req.params.sampleId);
    if (!dataset || !sample) {
      res.status(404).json({ error: 'Dataset or sample not found.' });
      return;
    }
    const before = sample.annotations.length;
    sample.annotations = sample.annotations.filter((a) => a.id !== req.params.annotationId);
    if (sample.annotations.length === before) {
      res.status(404).json({ error: 'Annotation not found.' });
      return;
    }
    const readiness = validateDatasetReadiness(dataset);
    dataset.stage = readiness.isReady ? 'Model-Ready' : 'Annotated';
    dataset.updatedAt = new Date().toISOString();
    taraStore.save();
    res.json({ dataset, readiness });
  }
);

// ANALYTICS & CSV EXPORT
apiRouter.get('/analytics', requireAuth, (req, res) => {
  const state = taraStore.getState();
  const missionId = typeof req.query.missionId === 'string' ? req.query.missionId : '';
  const experimentId = typeof req.query.experimentId === 'string' ? req.query.experimentId : '';
  const severity = typeof req.query.severity === 'string' ? req.query.severity : '';

  let activities = state.activityEvents;
  let alerts = state.alerts;
  let runs = state.verificationRuns;

  if (missionId && missionId !== 'All') {
    activities = activities.filter((a) => a.missionId === missionId);
    alerts = alerts.filter((a) => a.missionId === missionId);
    runs = runs.filter((r) => r.missionId === missionId);
  }
  if (experimentId && experimentId !== 'All') {
    activities = activities.filter((a) => a.experimentId === experimentId);
    alerts = alerts.filter((a) => a.experimentId === experimentId);
    runs = runs.filter((r) => r.experimentId === experimentId);
  }
  if (severity && severity !== 'All') {
    alerts = alerts.filter((a) => a.severity === severity);
  }

  const activityByType = new Map<string, { activity: string; count: number; totalDuration: number; confSum: number }>();
  for (const ev of activities) {
    const cur = activityByType.get(ev.activity) || {
      activity: ev.activity,
      count: 0,
      totalDuration: 0,
      confSum: 0,
    };
    cur.count += 1;
    cur.totalDuration += ev.durationSec;
    cur.confSum += ev.confidence;
    activityByType.set(ev.activity, cur);
  }

  const alertBySeverity: Record<AlertSeverity, number> = {
    Informational: 0,
    Low: 0,
    Medium: 0,
    High: 0,
    Critical: 0,
  };
  const alertByCategory = new Map<string, number>();
  for (const a of alerts) {
    alertBySeverity[a.severity] = (alertBySeverity[a.severity] || 0) + 1;
    alertByCategory.set(a.category, (alertByCategory.get(a.category) || 0) + 1);
  }

  const completedRuns = runs.filter((r) => r.status === 'Completed').length;
  const avgCompletionPct =
    runs.length > 0
      ? Math.round(runs.reduce((acc, r) => acc + r.overallCompletionPct, 0) / runs.length)
      : 0;
  const totalDeviations = runs.reduce((acc, r) => acc + r.deviationsCount, 0);

  const fpsHist = state.metrics.fpsHistory;
  const avgFps =
    fpsHist.length > 0
      ? Number((fpsHist.reduce((acc, x) => acc + x.fps, 0) / fpsHist.length).toFixed(1))
      : 0;
  const avgLatencyMs =
    fpsHist.length > 0
      ? Math.round(fpsHist.reduce((acc, x) => acc + x.latencyMs, 0) / fpsHist.length)
      : 0;

  res.json({
    activityAnalytics: Array.from(activityByType.values()).map((x) => ({
      activity: x.activity,
      count: x.count,
      totalDurationSec: Number(x.totalDuration.toFixed(1)),
      avgConfidencePct: Math.round((x.confSum / Math.max(1, x.count)) * 100),
    })),
    experimentAnalytics: {
      totalRuns: runs.length,
      completedRuns,
      incompleteRuns: runs.length - completedRuns,
      avgCompletionPct,
      totalDeviations,
      runsSummary: runs.map((r) => ({
        code: r.experimentCode,
        name: r.experimentName,
        completionPct: r.overallCompletionPct,
        deviations: r.deviationsCount,
        status: r.status,
      })),
    },
    alertAnalytics: {
      totalAlerts: alerts.length,
      bySeverity: Object.entries(alertBySeverity).map(([sev, count]) => ({ severity: sev, count })),
      byCategory: Array.from(alertByCategory.entries()).map(([category, count]) => ({ category, count })),
    },
    systemAnalytics: {
      avgFps,
      avgLatencyMs,
      processingFailures: state.metrics.processingFailures,
      camerasOnline: state.cameras.filter((c) => c.status === 'Online' || c.status === 'Demo').length,
      totalCameras: state.cameras.length,
      fpsTrend: fpsHist.slice(-24),
    },
  });
});

apiRouter.get('/analytics/export.csv', requireAuth, (_req, res: Response) => {
  const state = taraStore.getState();
  const lines = [
    ['RecordType', 'Timestamp', 'MissionId', 'ExperimentId', 'CategoryOrActivity', 'SeverityOrConfidence', 'Source', 'Summary']
      .map(csvEscape)
      .join(','),
  ];

  for (const act of state.activityEvents) {
    lines.push(
      [
        'ACTIVITY',
        act.timestamp,
        act.missionId,
        act.experimentId || '',
        act.activity,
        `${Math.round(act.confidence * 100)}%`,
        act.source,
        act.summary,
      ]
        .map(csvEscape)
        .join(',')
    );
  }
  for (const alt of state.alerts) {
    lines.push(
      [
        'ALERT',
        alt.timestamp,
        alt.missionId,
        alt.experimentId || '',
        alt.category,
        alt.severity,
        alt.source,
        `${alt.alertCode}: ${alt.title} (${alt.status})`,
      ]
        .map(csvEscape)
        .join(',')
    );
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="tara-mission-report.csv"');
  res.send(lines.join('\n'));
});

// CAMERAS & SYSTEM CONFIG
apiRouter.get('/cameras', requireAuth, (_req, res) => {
  res.json({ cameras: taraStore.getState().cameras });
});

apiRouter.post(
  '/cameras',
  requireAuth,
  requireRole('Administrator', 'Mission Operator'),
  (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const moduleLocation = typeof req.body?.moduleLocation === 'string' ? req.body.moduleLocation.trim() : '';
    if (!name || !moduleLocation) {
      res.status(400).json({ error: 'Camera name and module location are required.' });
      return;
    }

    const cam: CameraRecord = {
      id: `cam-${crypto.randomUUID().slice(0, 6)}`,
      name,
      moduleLocation,
      sourceType: req.body?.sourceType || 'stream',
      streamUrl: typeof req.body?.streamUrl === 'string' ? req.body.streamUrl.trim() : undefined,
      resolution: typeof req.body?.resolution === 'string' ? req.body.resolution : '1280x720',
      targetFps: Math.max(1, Math.min(60, Number(req.body?.targetFps) || 15)),
      status: 'Offline',
      lastHeartbeatAt: new Date().toISOString(),
    };
    taraStore.getState().cameras.push(cam);
    taraStore.save();
    res.status(201).json({ camera: cam });
  }
);

apiRouter.delete(
  '/cameras/:id',
  requireAuth,
  requireRole('Administrator'),
  (req, res) => {
    const state = taraStore.getState();
    state.cameras = state.cameras.filter((c) => c.id !== req.params.id);
    taraStore.save();
    res.json({ deleted: true });
  }
);

apiRouter.get('/settings', requireAuth, (_req, res) => {
  res.json({
    config: taraStore.getState().config,
    health: aiBridge.getSystemHealth(),
  });
});

apiRouter.put(
  '/settings',
  requireAuth,
  requireRole('Administrator', 'Mission Operator'),
  async (req, res) => {
    const state = taraStore.getState();
    const body = req.body || {};

    if (typeof body.aiServiceUrl === 'string' && body.aiServiceUrl.trim()) {
      try {
        const u = new URL(body.aiServiceUrl.trim());
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          state.config.aiServiceUrl = u.toString().replace(/\/$/, '');
        }
      } catch {
        res.status(400).json({ error: 'Invalid AI service URL.' });
        return;
      }
    }

    if (body.inferenceResolution) state.config.inferenceResolution = body.inferenceResolution;
    if (typeof body.targetFps === 'number') {
      state.config.targetFps = Math.max(1, Math.min(60, body.targetFps));
    }
    if (typeof body.temporalWindowFrames === 'number') {
      state.config.temporalWindowFrames = Math.max(5, Math.min(60, body.temporalWindowFrames));
    }
    if (typeof body.minActivityConfidence === 'number') {
      state.config.minActivityConfidence = Math.max(0.3, Math.min(0.99, body.minActivityConfidence));
      state.config.thresholds.activity = state.config.minActivityConfidence;
    }
    if (body.thresholds && typeof body.thresholds === 'object') {
      const clamp = (v: unknown, fallback: number) =>
        typeof v === 'number' && Number.isFinite(v) ? Math.max(0.15, Math.min(0.99, Number(v))) : fallback;
      state.config.thresholds = {
        person: clamp(body.thresholds.person, state.config.thresholds.person),
        object: clamp(body.thresholds.object, state.config.thresholds.object),
        pose: clamp(body.thresholds.pose, state.config.thresholds.pose),
        activity: clamp(body.thresholds.activity, state.config.thresholds.activity),
        interaction: clamp(body.thresholds.interaction, state.config.thresholds.interaction),
        stepVerification: clamp(body.thresholds.stepVerification, state.config.thresholds.stepVerification),
      };
      state.config.minActivityConfidence = state.config.thresholds.activity;
    }
    if (typeof body.alertCooldownSeconds === 'number') {
      state.config.alertCooldownSeconds = Math.max(2, Math.min(300, body.alertCooldownSeconds));
    }
    if (typeof body.enableBrowserNotifications === 'boolean') {
      state.config.enableBrowserNotifications = body.enableBrowserNotifications;
    }
    if (typeof body.enableVoiceAlerts === 'boolean') {
      state.config.enableVoiceAlerts = body.enableVoiceAlerts;
    }
    if (typeof body.activeModelId === 'string' && body.activeModelId.trim()) {
      state.config.activeModelId = body.activeModelId.trim();
    }
    if (Array.isArray(body.activityCategories) && body.activityCategories.length > 0) {
      state.config.activityCategories = body.activityCategories;
    }

    taraStore.save();
    await aiBridge.checkFastApiHealth();
    res.json({ config: state.config, health: aiBridge.getSystemHealth() });
  }
);

// USER & ACCESS MANAGEMENT (STRICT ADMIN-ONLY SERVER RBAC)
apiRouter.get('/users', requireAuth, requireRole('Administrator'), (_req, res) => {
  const users = taraStore.getState().users.map(toPublicUser);
  res.json({ users });
});

apiRouter.post('/users', requireAuth, requireRole('Administrator'), async (req, res) => {
  const state = taraStore.getState();
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const role = (req.body?.role as UserRole) || 'Mission Operator';
  const callsign =
    typeof req.body?.callsign === 'string' && req.body.callsign.trim()
      ? req.body.callsign.trim().toUpperCase()
      : `BAS-${state.users.length + 1}`;

  if (!name || !email || !email.includes('@') || password.length < 8) {
    res.status(400).json({ error: 'Name, valid email, and password (min 8 chars) are required.' });
    return;
  }
  if (state.users.some((u) => u.email === email)) {
    res.status(409).json({ error: 'User with this email already exists.' });
    return;
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const user: UserRecord = {
    id: `usr-${crypto.randomUUID().slice(0, 8)}`,
    name,
    email,
    passwordHash,
    role,
    callsign,
    active: true,
    createdAt: new Date().toISOString(),
  };

  state.users.push(user);
  taraStore.save();
  res.status(201).json({ user: toPublicUser(user) });
});

apiRouter.patch('/users/:id', requireAuth, requireRole('Administrator'), (req, res) => {
  const state = taraStore.getState();
  const user = state.users.find((u) => u.id === req.params.id);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const validRoles: UserRole[] = ['Administrator', 'Mission Operator', 'Researcher', 'Viewer'];
  if (req.body?.role && validRoles.includes(req.body.role)) {
    user.role = req.body.role;
  }
  if (typeof req.body?.active === 'boolean') {
    user.active = req.body.active;
  }
  taraStore.save();
  res.json({ user: toPublicUser(user) });
});

// Centralized Multer / API Error Handler
apiRouter.use(
  (err: Error, _req: express.Request, res: Response, _next: express.NextFunction) => {
    console.error('[TARA API Error]', err.message);
    res.status(400).json({ error: err.message || 'Invalid request.' });
  }
);
