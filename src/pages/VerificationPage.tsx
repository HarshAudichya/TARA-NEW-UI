import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  Pause,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import {
  DEFAULT_ACTIVITY_CATEGORIES,
  INTERACTION_TYPES_LIST,
  type ActivityCategory,
  type ExperimentRecord,
  type InteractionObservation,
  type InteractionType,
  type StepVerificationStatus,
  type VerificationRunState,
} from '../../shared/types';
import { apiRequest } from '../lib/api';
import { useTaraStore } from '../store/useTaraStore';

const OVERRIDE_STATUSES: StepVerificationStatus[] = [
  'Completed',
  'Skipped',
  'Deviated',
  'Failed',
  'In Progress',
  'Awaiting Confirmation',
];

export function VerificationPage() {
  const { liveRuns, upsertLiveRun, user } = useTaraStore();
  const [experiments, setExperiments] = useState<ExperimentRecord[]>([]);
  const [runs, setRuns] = useState<VerificationRunState[]>([]);
  const [selectedExpId, setSelectedExpId] = useState<string>('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Authorized Operator Override state
  const [overrideStepId, setOverrideStepId] = useState<string | null>(null);
  const [overrideStatus, setOverrideStatus] = useState<StepVerificationStatus>('Completed');
  const [overrideReason, setOverrideReason] = useState('');

  // Interactive Rule Engine Observation Test Bench
  const [testActivity, setTestActivity] = useState<ActivityCategory>('Walking');
  const [testObject, setTestObject] = useState('Bottle_01');
  const [testInteraction, setTestInteraction] = useState<InteractionType>('holding');
  const [testConfidence, setTestConfidence] = useState(0.9);
  const [testDeltaSec, setTestDeltaSec] = useState(2.5);
  const [testVideoSec, setTestVideoSec] = useState(26);
  const [submitting, setSubmitting] = useState(false);

  const canOperate = user?.role === 'Administrator' || user?.role === 'Mission Operator';

  const loadData = async () => {
    try {
      const [expRes, runRes] = await Promise.all([
        apiRequest<{ experiments: ExperimentRecord[] }>('/api/experiments'),
        apiRequest<{ runs: VerificationRunState[] }>('/api/verification/runs'),
      ]);
      setExperiments(expRes.experiments);
      setRuns(runRes.runs);
      if (!selectedExpId && expRes.experiments[0]) {
        setSelectedExpId(expRes.experiments[0].id);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load verification runs.');
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const currentRun = useMemo(() => {
    if (!selectedExpId) return runs[0] || null;
    return liveRuns[selectedExpId] || runs.find((r) => r.experimentId === selectedExpId) || null;
  }, [liveRuns, runs, selectedExpId]);

  const currentExperiment = useMemo(
    () => experiments.find((e) => e.id === selectedExpId) || null,
    [experiments, selectedExpId]
  );

  const availableActivities = useMemo(() => {
    const expActs = currentExperiment ? currentExperiment.steps.map((s) => s.expectedActivity) : [];
    return Array.from(new Set<ActivityCategory>([...expActs, ...DEFAULT_ACTIVITY_CATEGORIES]));
  }, [currentExperiment]);

  useEffect(() => {
    if (!currentExperiment) return;
    const activeIdx = currentRun?.currentStepIndex ?? 0;
    const step = currentExperiment.steps[activeIdx] || currentExperiment.steps[0];
    if (step) {
      setTestActivity(step.expectedActivity);
      setTestObject(step.requiredObject || '');
    }
  }, [currentExperiment?.id]);

  const handleConfirmStep = async (stepId: string) => {
    if (!selectedExpId) return;
    try {
      const res = await apiRequest<{ run: VerificationRunState }>(
        `/api/verification/${selectedExpId}/confirm-step`,
        {
          method: 'POST',
          body: JSON.stringify({
            stepId,
            reason: 'Authorized operator visual confirmation.',
          }),
        }
      );
      upsertLiveRun(res.run);
      setMessage('Step manually confirmed — original AI prediction preserved in audit trail.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Manual confirmation failed.');
    }
  };

  const handleOverrideSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedExpId || !overrideStepId) return;
    try {
      const res = await apiRequest<{ run: VerificationRunState }>(
        `/api/verification/${selectedExpId}/override-step`,
        {
          method: 'POST',
          body: JSON.stringify({
            stepId: overrideStepId,
            newStatus: overrideStatus,
            reason: overrideReason.trim(),
          }),
        }
      );
      upsertLiveRun(res.run);
      setOverrideStepId(null);
      setOverrideReason('');
      setMessage('Operator override logged with original AI prediction preserved.');
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Override failed.');
    }
  };

  const handleRetryStep = async (stepId: string) => {
    if (!selectedExpId) return;
    try {
      const res = await apiRequest<{ run: VerificationRunState }>(
        `/api/verification/${selectedExpId}/retry-step`,
        {
          method: 'POST',
          body: JSON.stringify({ stepId }),
        }
      );
      upsertLiveRun(res.run);
      setMessage('Deviation cleared — step reopened for retry recovery.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry request failed.');
    }
  };

  const handlePauseOrResume = async () => {
    if (!selectedExpId || !currentRun) return;
    const isPaused = currentRun.status === 'Paused';
    try {
      const res = await apiRequest<{ run: VerificationRunState }>(
        `/api/verification/${selectedExpId}/${isPaused ? 'resume' : 'pause'}`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      upsertLiveRun(res.run);
      setMessage(isPaused ? 'Verification state machine resumed.' : 'Verification state machine paused.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle pause state.');
    }
  };

  const handleResetRun = async () => {
    if (!selectedExpId) return;
    try {
      const res = await apiRequest<{ run: VerificationRunState }>(
        `/api/verification/${selectedExpId}/restart`,
        {
          method: 'POST',
          body: JSON.stringify({ source: 'demo' }),
        }
      );
      upsertLiveRun(res.run);
      setMessage('Verification run restarted from Step 01.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restart failed.');
    }
  };

  const handleSubmitObservation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedExpId) return;
    setSubmitting(true);
    setError(null);
    try {
      const interactions: InteractionObservation[] = testObject.trim()
        ? [
            {
              id: `hoi-bench-${Date.now()}`,
              timestamp: new Date().toISOString(),
              personTrackId: 'AST-01',
              objectTrackId: 'OBJ-01',
              objectLabel: testObject.trim(),
              interactionType: testInteraction,
              spatialRelation: 'hand_contact',
              distanceNorm: 0.08,
              durationSec: testDeltaSec,
              confidence: testConfidence,
              status: 'verified',
              source: 'demo',
            },
          ]
        : [];

      const res = await apiRequest<{ verificationRun: VerificationRunState | null }>(
        '/api/ai/ingest-observation',
        {
          method: 'POST',
          body: JSON.stringify({
            cameraId: currentExperiment?.assignedCameraId || 'cam-crm-01',
            experimentId: selectedExpId,
            source: 'demo',
            fps: 15,
            latencyMs: 26,
            rawActivity: testActivity,
            rawConfidence: testConfidence,
            astronautTrackId: 'AST-01',
            personsCount: 1,
            objectsDetected: testObject.trim() ? [testObject.trim()] : [],
            interactions,
            deltaSec: testDeltaSec,
            videoTimestampSec: testVideoSec,
          }),
        }
      );

      if (res.verificationRun) {
        upsertLiveRun(res.verificationRun);
        setMessage(
          `Evaluated observation (${testActivity}, ${Math.round(testConfidence * 100)}%, T+${testVideoSec}s) in deterministic rule engine.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Observation evaluation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#F37321]">
            VERIFY STAGE · DETERMINISTIC EXPERIMENT SEQUENCE STATE MACHINE (NO LLM)
          </p>
          <h1 className="font-display text-2xl font-semibold text-white mt-1">
            Experiment Verification &amp; Evidence Console
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={selectedExpId}
            onChange={(e) => setSelectedExpId(e.target.value)}
            className="bg-[#000000] border border-[#22252E] px-3 py-2.5 text-xs font-mono text-white outline-none focus:border-[#F37321]"
          >
            {experiments.map((exp) => (
              <option key={exp.id} value={exp.id}>
                {exp.code} — {exp.name}
              </option>
            ))}
          </select>

          {canOperate && currentRun && currentRun.status !== 'Completed' && (
            <button onClick={() => void handlePauseOrResume()} className="btn-hud-secondary">
              {currentRun.status === 'Paused' ? (
                <>
                  <Play className="w-3.5 h-3.5 text-[#22C55E]" /> Resume
                </>
              ) : (
                <>
                  <Pause className="w-3.5 h-3.5 text-[#F59E0B]" /> Pause
                </>
              )}
            </button>
          )}

          <button onClick={() => void handleResetRun()} className="btn-hud-secondary">
            <RefreshCw className="w-3.5 h-3.5" /> Restart Run
          </button>
        </div>
      </section>

      {error && (
        <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 px-4 py-3 text-xs text-[#FCA5A5]">
          {error}
        </div>
      )}
      {message && (
        <div className="bg-[#F37321]/10 border border-[#F37321]/40 px-4 py-3 text-xs text-[#FDBA74]">
          {message}
        </div>
      )}

      {currentRun && (
        <section className="bg-[#0A0B0E] border border-[#22252E] p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#22252E]">
            <div>
              <p className="font-mono text-xs text-[#F37321]">
                {currentRun.experimentCode} · STATE: {currentRun.status.toUpperCase()} ·
                SOURCE: {currentRun.source.toUpperCase()}
                {currentRun.modelVersion ? ` · ${currentRun.modelVersion}` : ''}
              </p>
              <h2 className="font-display text-xl text-white font-medium mt-1">
                {currentRun.experimentName}
              </h2>
            </div>
            <div className="flex items-center gap-6 font-mono tabular-nums text-xs">
              <div>
                <span className="text-[#64748B] block text-[10px]">COMPLETION</span>
                <span className="text-lg text-white font-semibold">
                  {currentRun.overallCompletionPct}%
                </span>
              </div>
              <div>
                <span className="text-[#64748B] block text-[10px]">DEVIATIONS</span>
                <span
                  className={`text-lg font-semibold ${
                    currentRun.deviationsCount > 0 ? 'text-[#EF4444]' : 'text-[#22C55E]'
                  }`}
                >
                  {currentRun.deviationsCount}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-4 h-1.5 w-full bg-[#000000] overflow-hidden">
            <div
              className="h-full bg-[#F37321] transition-all duration-300"
              style={{ width: `${currentRun.overallCompletionPct}%` }}
            />
          </div>

          {/* Step-by-Step Verification Table with Multi-Signal Evidence & Override */}
          <div className="mt-5 space-y-3">
            {currentRun.steps.map((step, idx) => {
              const stepDef = currentExperiment?.steps.find((d) => d.id === step.stepId);
              const isCurrent = idx === currentRun.currentStepIndex;
              const outcomeColor =
                step.outcome === 'confirmed'
                  ? 'text-[#22C55E]'
                  : step.outcome === 'deviated'
                    ? 'text-[#EF4444]'
                    : step.outcome === 'probable'
                      ? 'text-[#F37321]'
                      : 'text-[#F59E0B]';

              return (
                <div
                  key={step.stepId}
                  className={`border p-4 transition-colors ${
                    step.status === 'Deviated' || step.status === 'Failed'
                      ? 'border-[#EF4444]/60 bg-[#EF4444]/5'
                      : isCurrent
                        ? 'border-[#F37321]/60 bg-[#14161D]/70'
                        : 'border-[#22252E] bg-[#000000]'
                  }`}
                >
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                        <span className="text-[#F37321] tabular-nums">
                          STEP {String(step.order).padStart(2, '0')}
                        </span>
                        <span className="text-[#475569]">·</span>
                        <span className="text-white font-sans font-medium text-sm">
                          {step.title}
                        </span>
                        {stepDef?.optional && (
                          <span className="text-[10px] border border-[#475569] px-1.5 py-0.5 text-[#94A3B8]">
                            OPTIONAL
                          </span>
                        )}
                        <span className="text-[#475569]">·</span>
                        <span className={`uppercase ${outcomeColor}`}>{step.status}</span>
                        <span className="text-[#475569]">/</span>
                        <span className={`uppercase ${outcomeColor}`}>{step.outcome}</span>
                      </div>

                      <p className="text-xs text-[#CBD5E1] mt-1.5">
                        <span className="text-[#64748B] font-mono">EXPECTED:</span>{' '}
                        {step.expectedActivity}
                        {stepDef?.requiredObject ? ` on ${stepDef.requiredObject}` : ''}
                        {stepDef?.requiredInteraction ? ` (${stepDef.requiredInteraction})` : ''}
                        {' · '}
                        <span className="text-[#64748B] font-mono">OBSERVED:</span>{' '}
                        {step.observedActivity || 'None yet'}
                      </p>

                      <p className="text-xs text-[#94A3B8] mt-1 font-mono">
                        Decision Reasoning: {step.explanation}
                      </p>

                      {/* Multi-Signal Evidence Breakdown */}
                      {step.evidence && step.evidence.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-2">
                          {step.evidence.map((ev, eIdx) => (
                            <div
                              key={`${step.stepId}-ev-${eIdx}`}
                              className={`px-2 py-1 text-[10px] font-mono border ${
                                ev.passed
                                  ? 'border-[#22C55E]/40 bg-[#22C55E]/5 text-[#86EFAC]'
                                  : 'border-[#F59E0B]/40 bg-[#F59E0B]/5 text-[#FCD34D]'
                              }`}
                            >
                              {ev.signal.toUpperCase()}: {ev.observed} (req {ev.expected})
                            </div>
                          ))}
                        </div>
                      )}

                      {step.manualOverride && (
                        <div className="mt-2 text-[11px] font-mono text-[#FDBA74] border-l-2 border-[#F37321] pl-2.5">
                          Operator Override ({step.manualOverride.operatorName}): {step.manualOverride.reason} ·
                          Preserved AI State: {step.manualOverride.originalAiStatus} (
                          {Math.round(step.manualOverride.originalAiConfidence * 100)}%)
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <div className="font-mono text-xs tabular-nums text-right text-[#94A3B8] mr-1">
                        <div>Conf {Math.round(step.verificationConfidence * 100)}%</div>
                        <div>
                          Hold {step.accumulatedMatchSeconds.toFixed(1)}s /{' '}
                          {stepDef?.minHoldSeconds || 2}s
                        </div>
                      </div>

                      {step.videoTimestampSec !== undefined && (
                        <Link
                          to={`/recordings?t=${Math.floor(step.videoTimestampSec)}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-mono border border-[#22252E] text-[#CBD5E1] hover:border-[#F37321] hover:text-white"
                        >
                          <ExternalLink className="w-3 h-3 text-[#F37321]" /> T+
                          {step.videoTimestampSec.toFixed(1)}s
                        </Link>
                      )}

                      {canOperate && step.status !== 'Completed' && (
                        <button
                          onClick={() => void handleConfirmStep(step.stepId)}
                          className="btn-hud-secondary py-1.5 px-3 text-[11px]"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#22C55E]" /> Confirm
                        </button>
                      )}

                      {canOperate && (
                        <button
                          onClick={() => {
                            setOverrideStepId(step.stepId);
                            setOverrideStatus(step.status === 'Completed' ? 'Deviated' : 'Completed');
                            setOverrideReason('');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-mono uppercase border border-[#22252E] text-[#94A3B8] hover:border-[#F37321] hover:text-white"
                        >
                          <SlidersHorizontal className="w-3 h-3" /> Override
                        </button>
                      )}

                      {canOperate && (step.status === 'Deviated' || step.status === 'Failed') && (
                        <button
                          onClick={() => void handleRetryStep(step.stepId)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-mono uppercase border border-[#F59E0B]/60 text-[#FCD34D] hover:bg-[#F59E0B]/15"
                        >
                          <AlertTriangle className="w-3.5 h-3.5" /> Retry
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Inline Authorized Operator Override Form */}
                  {overrideStepId === step.stepId && (
                    <form
                      onSubmit={handleOverrideSubmit}
                      className="mt-3 pt-3 border-t border-[#F37321]/40 grid grid-cols-1 md:grid-cols-6 gap-2.5 items-end"
                    >
                      <div className="md:col-span-2">
                        <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
                          Override Target Status
                        </label>
                        <select
                          value={overrideStatus}
                          onChange={(e) => setOverrideStatus(e.target.value as StepVerificationStatus)}
                          className="w-full bg-[#0A0B0E] border border-[#22252E] px-2.5 py-2 text-xs font-mono text-white"
                        >
                          {OVERRIDE_STATUSES.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="md:col-span-3">
                        <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
                          Audit Reason (Original AI Prediction Will Be Preserved) *
                        </label>
                        <input
                          required
                          minLength={3}
                          value={overrideReason}
                          onChange={(e) => setOverrideReason(e.target.value)}
                          placeholder="e.g. Verified Bottle_01 grasp on secondary camera angle during wrist occlusion"
                          className="w-full bg-[#0A0B0E] border border-[#22252E] px-3 py-2 text-xs text-white outline-none focus:border-[#F37321]"
                        />
                      </div>
                      <div className="flex gap-2">
                        <button type="submit" className="btn-hud-primary py-2 px-3 flex-1 justify-center">
                          Apply
                        </button>
                        <button
                          type="button"
                          onClick={() => setOverrideStepId(null)}
                          className="btn-hud-secondary py-2 px-2.5"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Operator Override & Control Audit Trail */}
      {currentRun && currentRun.auditLog && currentRun.auditLog.length > 0 && (
        <section className="bg-[#0A0B0E] border border-[#22252E] p-5">
          <h2 className="font-display text-base font-medium text-white flex items-center gap-2 border-b border-[#22252E] pb-3 mb-3">
            <ClipboardList className="w-4 h-4 text-[#F37321]" /> Operator Verification Audit Log (
            {currentRun.auditLog.length})
          </h2>
          <div className="space-y-2 max-h-56 overflow-y-auto">
            {currentRun.auditLog.map((entry) => (
              <div
                key={entry.id}
                className="bg-[#000000] border border-[#22252E] p-3 text-xs font-mono"
              >
                <div className="flex flex-wrap justify-between gap-2 text-white">
                  <span>
                    <span className="text-[#F37321] uppercase">{entry.action}</span> ·{' '}
                    {entry.stepTitle} → <span className="text-[#22C55E]">{entry.newStatus}</span>
                  </span>
                  <span className="text-[#64748B] tabular-nums">
                    {entry.operatorName} ·{' '}
                    {new Date(entry.timestamp).toLocaleTimeString('en-GB', { hour12: false })}
                  </span>
                </div>
                <p className="text-[#CBD5E1] font-sans mt-1">Reason: {entry.reason}</p>
                <p className="text-[11px] text-[#64748B] mt-0.5">
                  Original AI Prediction Preserved: status={entry.originalAiStatus}, activity=
                  {entry.originalAiActivity || 'none'}, conf=
                  {Math.round(entry.originalAiConfidence * 100)}%
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Rule Engine Observation Test Bench */}
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5">
        <div className="flex items-center justify-between border-b border-[#22252E] pb-3 mb-4">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#64748B]">
              DETERMINISTIC RULE ENGINE DIAGNOSTIC
            </p>
            <h2 className="font-display text-lg font-medium text-white mt-0.5 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#F37321]" /> Submit Multi-Signal Observation to Engine
            </h2>
          </div>
        </div>

        <form onSubmit={handleSubmitObservation} className="grid grid-cols-1 md:grid-cols-7 gap-3 items-end">
          <div className="md:col-span-2">
            <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
              Observed Activity
            </label>
            <select
              value={testActivity}
              onChange={(e) => setTestActivity(e.target.value as ActivityCategory)}
              className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs text-white outline-none focus:border-[#F37321]"
            >
              {availableActivities.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
              Object Target
            </label>
            <input
              value={testObject}
              onChange={(e) => setTestObject(e.target.value)}
              placeholder="Bottle_01"
              className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white outline-none focus:border-[#F37321]"
            />
          </div>
          <div>
            <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
              HOI Relation
            </label>
            <select
              value={testInteraction}
              onChange={(e) => setTestInteraction(e.target.value as InteractionType)}
              className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white outline-none"
            >
              {INTERACTION_TYPES_LIST.map((it) => (
                <option key={it} value={it}>
                  {it}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <div>
              <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
                Conf
              </label>
              <input
                type="number"
                step="0.05"
                min={0.2}
                max={0.99}
                value={testConfidence}
                onChange={(e) => setTestConfidence(Number(e.target.value))}
                className="w-full bg-[#000000] border border-[#22252E] px-2 py-2 text-xs font-mono text-white"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
                Hold(s)
              </label>
              <input
                type="number"
                step="0.5"
                min={0.5}
                max={10}
                value={testDeltaSec}
                onChange={(e) => setTestDeltaSec(Number(e.target.value))}
                className="w-full bg-[#000000] border border-[#22252E] px-2 py-2 text-xs font-mono text-white"
              />
            </div>
          </div>
          <div>
            <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
              Video T(s)
            </label>
            <input
              type="number"
              min={0}
              max={600}
              value={testVideoSec}
              onChange={(e) => setTestVideoSec(Number(e.target.value))}
              className="w-full bg-[#000000] border border-[#22252E] px-2.5 py-2 text-xs font-mono text-white"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="btn-hud-primary justify-center py-2"
          >
            <Send className="w-3.5 h-3.5" /> Evaluate
          </button>
        </form>
      </section>
    </div>
  );
}
