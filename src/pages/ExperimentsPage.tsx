import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Edit3,
  FlaskConical,
  PlayCircle,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_ACTIVITY_CATEGORIES,
  INTERACTION_TYPES_LIST,
  type ActivityCategory,
  type CameraRecord,
  type ExperimentRecord,
  type ExperimentStepDefinition,
  type MissionRecord,
} from '../../shared/types';
import { apiRequest } from '../lib/api';
import { useTaraStore } from '../store/useTaraStore';

const INTERACTION_TYPES = INTERACTION_TYPES_LIST;

function createEmptyStep(order: number): ExperimentStepDefinition {
  return {
    id: `step-draft-${Date.now()}-${order}`,
    order,
    title: '',
    description: '',
    expectedActivity: 'Manipulating equipment',
    requiredObject: '',
    requiredInteraction: undefined,
    required: true,
    optional: false,
    minConfidence: 0.72,
    minHoldSeconds: 2,
    maxDurationSeconds: 60,
    requiresManualConfirmation: false,
  };
}

export function ExperimentsPage() {
  const { user } = useTaraStore();
  const [experiments, setExperiments] = useState<ExperimentRecord[]>([]);
  const [missions, setMissions] = useState<MissionRecord[]>([]);
  const [cameras, setCameras] = useState<CameraRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [missionId, setMissionId] = useState('mis-bas-01');
  const [assignedCameraId, setAssignedCameraId] = useState('cam-crm-01');
  const [expectedDurationMinutes, setExpectedDurationMinutes] = useState(15);
  const [equipmentInput, setEquipmentInput] = useState('Bottle_01, Status_Console');
  const [completionCriteria, setCompletionCriteria] = useState(
    'All mandatory procedural steps verified in sequence without unresolved deviations.'
  );
  const [steps, setSteps] = useState<ExperimentStepDefinition[]>([createEmptyStep(1)]);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const canManage = user?.role === 'Administrator' || user?.role === 'Mission Operator';

  const loadAll = async () => {
    try {
      const [expRes, misRes, camRes] = await Promise.all([
        apiRequest<{ experiments: ExperimentRecord[] }>('/api/experiments'),
        apiRequest<{ missions: MissionRecord[] }>('/api/missions'),
        apiRequest<{ cameras: CameraRecord[] }>('/api/cameras'),
      ]);
      setExperiments(expRes.experiments);
      setMissions(misRes.missions);
      setCameras(camRes.cameras);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load experiments.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const openCreateForm = () => {
    setEditingId(null);
    setCode(`EXP-BAS-${String(experiments.length + 1).padStart(2, '0')}`);
    setName('');
    setDescription('');
    setMissionId(missions[0]?.id || 'mis-bas-01');
    setAssignedCameraId(cameras[0]?.id || 'cam-crm-01');
    setExpectedDurationMinutes(15);
    setEquipmentInput('Bottle_01, Status_Console');
    setCompletionCriteria('All mandatory steps verified with temporal stability.');
    setSteps([
      {
        ...createEmptyStep(1),
        title: 'Approach Experiment Rack',
        description: 'Astronaut moves into optical field at assigned workstation.',
        expectedActivity: 'Walking',
      },
      {
        ...createEmptyStep(2),
        title: 'Grasp Primary Specimen',
        description: 'Pick up required scientific container.',
        expectedActivity: 'Picking up an object',
        requiredObject: 'Bottle_01',
        requiredInteraction: 'holding',
      },
    ]);
    setEditorOpen(true);
    setFeedback(null);
  };

  const openEditForm = (exp: ExperimentRecord) => {
    setEditingId(exp.id);
    setCode(exp.code);
    setName(exp.name);
    setDescription(exp.description);
    setMissionId(exp.missionId);
    setAssignedCameraId(exp.assignedCameraId);
    setExpectedDurationMinutes(exp.expectedDurationMinutes);
    setEquipmentInput(exp.requiredEquipment.join(', '));
    setCompletionCriteria(exp.completionCriteria);
    setSteps(exp.steps.map((s) => ({ ...s })));
    setEditorOpen(true);
    setFeedback(null);
  };

  const updateStep = (index: number, patch: Partial<ExperimentStepDefinition>) => {
    setSteps((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  };

  const addStep = () => {
    setSteps((prev) => [...prev, createEmptyStep(prev.length + 1)]);
  };

  const removeStep = (index: number) => {
    setSteps((prev) =>
      prev.length > 1
        ? prev.filter((_, i) => i !== index).map((s, idx) => ({ ...s, order: idx + 1 }))
        : prev
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const payload = {
        code,
        name,
        description,
        missionId,
        assignedCameraId,
        expectedDurationMinutes: Number(expectedDurationMinutes),
        requiredEquipment: equipmentInput
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        completionCriteria,
        steps: steps.map((s, idx) => ({
          ...s,
          order: idx + 1,
          title: s.title.trim() || `Step ${idx + 1}`,
          requiredObject: s.requiredObject?.trim() || undefined,
          requiredInteraction: s.requiredInteraction || undefined,
        })),
      };

      if (editingId) {
        await apiRequest(`/api/experiments/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setFeedback(`Updated experiment protocol ${code}.`);
      } else {
        await apiRequest('/api/experiments', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback(`Created experiment protocol ${code} and initialized verification run.`);
      }
      setEditorOpen(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save experiment.');
    } finally {
      setSaving(false);
    }
  };

  const handleSetActive = async (exp: ExperimentRecord) => {
    try {
      await apiRequest(`/api/missions/${exp.missionId}/active-experiment`, {
        method: 'PATCH',
        body: JSON.stringify({ experimentId: exp.id }),
      });
      setFeedback(`${exp.code} is now the active mission experiment.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to activate experiment.');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiRequest(`/api/experiments/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      setFeedback('Experiment deleted from registry.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete experiment.');
    }
  };

  const activeMission = missions[0];

  return (
    <div className="space-y-6">
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#F37321]">
            MISSION PROTOCOLS · WORKFLOW AUTHORING
          </p>
          <h1 className="font-display text-2xl font-semibold text-white mt-1">
            Experiment Management
          </h1>
        </div>
        {canManage && (
          <button onClick={openCreateForm} className="btn-hud-primary">
            <Plus className="w-3.5 h-3.5" /> New Experiment Protocol
          </button>
        )}
      </section>

      {error && (
        <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 px-4 py-3 text-xs text-[#FCA5A5]">
          {error}
        </div>
      )}
      {feedback && (
        <div className="bg-[#22C55E]/10 border border-[#22C55E]/40 px-4 py-3 text-xs text-[#86EFAC] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" /> {feedback}
        </div>
      )}

      {/* Workflow Editor Drawer/Panel */}
      {editorOpen && (
        <form onSubmit={handleSave} className="bg-[#0A0B0E] border border-[#F37321]/50 p-6 space-y-5">
          <div className="flex items-center justify-between border-b border-[#22252E] pb-3">
            <h2 className="font-display text-lg font-medium text-white">
              {editingId ? `Edit Experiment Protocol (${code})` : 'Create Experiment Protocol'}
            </h2>
            <button
              type="button"
              onClick={() => setEditorOpen(false)}
              className="text-[#94A3B8] hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[#94A3B8] mb-1">
                Experiment Code *
              </label>
              <input
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="EXP-BAS-04"
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-sm text-white font-mono focus:border-[#F37321] outline-none"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[#94A3B8] mb-1">
                Experiment Name *
              </label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Microgravity Crystal Growth Calibration"
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-sm text-white focus:border-[#F37321] outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2">
              <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[#94A3B8] mb-1">
                Scientific Objective &amp; Description
              </label>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-sm text-white focus:border-[#F37321] outline-none"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[#94A3B8] mb-1">
                Expected Duration (min)
              </label>
              <input
                type="number"
                min={1}
                max={240}
                value={expectedDurationMinutes}
                onChange={(e) => setExpectedDurationMinutes(Number(e.target.value))}
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-sm text-white font-mono focus:border-[#F37321] outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[#94A3B8] mb-1">
                Assigned Camera
              </label>
              <select
                value={assignedCameraId}
                onChange={(e) => setAssignedCameraId(e.target.value)}
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-sm text-white font-mono outline-none"
              >
                {cameras.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[#94A3B8] mb-1">
                Required Equipment (comma-separated)
              </label>
              <input
                value={equipmentInput}
                onChange={(e) => setEquipmentInput(e.target.value)}
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-sm text-white font-mono focus:border-[#F37321] outline-none"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[#94A3B8] mb-1">
                Completion Criteria
              </label>
              <input
                value={completionCriteria}
                onChange={(e) => setCompletionCriteria(e.target.value)}
                className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-sm text-white focus:border-[#F37321] outline-none"
              />
            </div>
          </div>

          {/* Ordered Verification Steps Builder */}
          <div className="space-y-3 pt-2">
            <div className="flex items-center justify-between">
              <p className="font-mono text-xs uppercase tracking-[0.14em] text-[#F37321]">
                Ordered Verification Steps ({steps.length})
              </p>
              <button type="button" onClick={addStep} className="btn-hud-secondary py-1.5 px-3">
                <Plus className="w-3.5 h-3.5" /> Add Step
              </button>
            </div>

            {steps.map((step, idx) => (
              <div key={step.id} className="bg-[#000000] border border-[#22252E] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs text-[#F37321]">
                    STEP {String(idx + 1).padStart(2, '0')}
                  </span>
                  {steps.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeStep(idx)}
                      className="text-xs font-mono text-[#94A3B8] hover:text-[#EF4444]"
                    >
                      Remove
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <input
                    required
                    value={step.title}
                    onChange={(e) => updateStep(idx, { title: e.target.value })}
                    placeholder="Step title"
                    className="bg-[#0A0B0E] border border-[#22252E] px-3 py-2 text-xs text-white outline-none focus:border-[#F37321]"
                  />
                  <select
                    value={step.expectedActivity}
                    onChange={(e) =>
                      updateStep(idx, { expectedActivity: e.target.value as ActivityCategory })
                    }
                    className="bg-[#0A0B0E] border border-[#22252E] px-3 py-2 text-xs text-white outline-none"
                  >
                    {DEFAULT_ACTIVITY_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                  <input
                    value={step.requiredObject || ''}
                    onChange={(e) => updateStep(idx, { requiredObject: e.target.value })}
                    placeholder="Required object (e.g. Bottle_01)"
                    className="bg-[#0A0B0E] border border-[#22252E] px-3 py-2 text-xs text-white font-mono outline-none focus:border-[#F37321]"
                  />
                </div>

                <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
                  <select
                    value={step.requiredInteraction || ''}
                    onChange={(e) =>
                      updateStep(idx, {
                        requiredInteraction: (e.target.value ||
                          undefined) as ExperimentStepDefinition['requiredInteraction'],
                      })
                    }
                    className="bg-[#0A0B0E] border border-[#22252E] px-2.5 py-1.5 text-white outline-none"
                  >
                    <option value="">Any HOI</option>
                    {INTERACTION_TYPES.map((t) => (
                      <option key={t} value={t}>
                        HOI: {t}
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-1.5 text-[#94A3B8] font-mono">
                    Conf
                    <input
                      type="number"
                      step="0.05"
                      min={0.3}
                      max={0.99}
                      value={step.minConfidence}
                      onChange={(e) => updateStep(idx, { minConfidence: Number(e.target.value) })}
                      className="w-16 bg-[#0A0B0E] border border-[#22252E] px-2 py-1 text-white"
                    />
                  </label>
                  <label className="flex items-center gap-1.5 text-[#94A3B8] font-mono">
                    Hold(s)
                    <input
                      type="number"
                      step="0.5"
                      min={0.5}
                      max={60}
                      value={step.minHoldSeconds}
                      onChange={(e) => updateStep(idx, { minHoldSeconds: Number(e.target.value) })}
                      className="w-16 bg-[#0A0B0E] border border-[#22252E] px-2 py-1 text-white"
                    />
                  </label>
                  <label className="flex items-center gap-1.5 text-[#94A3B8] font-mono">
                    Max(s)
                    <input
                      type="number"
                      min={10}
                      max={600}
                      value={step.maxDurationSeconds}
                      onChange={(e) => updateStep(idx, { maxDurationSeconds: Number(e.target.value) })}
                      className="w-16 bg-[#0A0B0E] border border-[#22252E] px-2 py-1 text-white"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(step.requiresManualConfirmation)}
                      onChange={(e) =>
                        updateStep(idx, { requiresManualConfirmation: e.target.checked })
                      }
                    />
                    Manual Confirm
                  </label>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs pt-1 border-t border-[#22252E]/60">
                  <label className="flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(step.optional)}
                      onChange={(e) =>
                        updateStep(idx, { optional: e.target.checked, required: !e.target.checked })
                      }
                    />
                    Optional / Conditional Step
                  </label>
                  <label className="flex items-center gap-1.5 text-[#94A3B8] font-mono">
                    Wait(s)
                    <input
                      type="number"
                      min={0}
                      max={120}
                      value={step.waitingPeriodSeconds ?? 0}
                      onChange={(e) =>
                        updateStep(idx, { waitingPeriodSeconds: Number(e.target.value) })
                      }
                      className="w-16 bg-[#0A0B0E] border border-[#22252E] px-2 py-1 text-white"
                    />
                  </label>
                  <select
                    value={step.dependsOnStepIds?.[0] || ''}
                    onChange={(e) =>
                      updateStep(idx, {
                        dependsOnStepIds: e.target.value ? [e.target.value] : undefined,
                      })
                    }
                    className="bg-[#0A0B0E] border border-[#22252E] px-2.5 py-1 text-white outline-none"
                  >
                    <option value="">No Conditional Prerequisite</option>
                    {steps.slice(0, idx).map((prev, pIdx) => (
                      <option key={prev.id} value={prev.id}>
                        Depends on Step {pIdx + 1}: {prev.title || `Step ${pIdx + 1}`}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#22252E]">
            <button type="button" onClick={() => setEditorOpen(false)} className="btn-hud-secondary">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="btn-hud-primary">
              {saving ? 'Saving Protocol…' : editingId ? 'Save Changes' : 'Create Experiment'}
            </button>
          </div>
        </form>
      )}

      {/* Experiments List */}
      {loading ? (
        <div className="h-40 bg-[#0A0B0E] border border-[#22252E]" />
      ) : (
        <div className="space-y-4">
          {experiments.map((exp) => {
            const isActiveOnMission = activeMission?.activeExperimentId === exp.id;
            return (
              <article
                key={exp.id}
                className={`bg-[#0A0B0E] border p-5 ${
                  isActiveOnMission ? 'border-[#F37321]/60' : 'border-[#22252E]'
                }`}
              >
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                      <span className="text-[#F37321]">{exp.code}</span>
                      <span className="text-[#475569]">·</span>
                      <span
                        className={
                          isActiveOnMission ? 'text-[#22C55E] uppercase' : 'text-[#94A3B8] uppercase'
                        }
                      >
                        {isActiveOnMission ? 'ACTIVE MISSION PROTOCOL' : exp.status}
                      </span>
                      <span className="text-[#475569]">·</span>
                      <span className="text-[#94A3B8] tabular-nums">
                        {exp.steps.length} steps · {exp.expectedDurationMinutes} min
                      </span>
                    </div>
                    <h2 className="font-display text-xl font-medium text-white mt-1 flex items-center gap-2">
                      <FlaskConical className="w-4 h-4 text-[#F37321]" /> {exp.name}
                    </h2>
                    <p className="text-sm text-[#94A3B8] mt-1">{exp.description}</p>
                    <p className="text-xs font-mono text-[#64748B] mt-2">
                      Equipment: {exp.requiredEquipment.join(', ') || 'None specified'} · Camera:{' '}
                      {exp.assignedCameraId}
                    </p>
                  </div>

                  {canManage && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {!isActiveOnMission && (
                        <button
                          onClick={() => void handleSetActive(exp)}
                          className="btn-hud-secondary py-2 px-3"
                        >
                          <PlayCircle className="w-3.5 h-3.5 text-[#F37321]" /> Set Active
                        </button>
                      )}
                      <button
                        onClick={() => openEditForm(exp)}
                        className="btn-hud-secondary py-2 px-3"
                      >
                        <Edit3 className="w-3.5 h-3.5" /> Edit
                      </button>
                      {confirmDeleteId === exp.id ? (
                        <button
                          onClick={() => void handleDelete(exp.id)}
                          className="px-3 py-2 text-xs font-mono uppercase bg-[#EF4444]/20 border border-[#EF4444] text-[#FCA5A5]"
                        >
                          Confirm Delete
                        </button>
                      ) : (
                        <button
                          onClick={() => setConfirmDeleteId(exp.id)}
                          className="px-3 py-2 text-xs font-mono border border-[#22252E] text-[#94A3B8] hover:text-[#EF4444] hover:border-[#EF4444]/50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Ordered Workflow Steps Summary */}
                <div className="mt-4 pt-4 border-t border-[#22252E] grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                  {exp.steps.map((s) => (
                    <div key={s.id} className="bg-[#000000] border border-[#22252E] p-3 text-xs">
                      <div className="flex items-center justify-between font-mono text-[11px] text-[#F37321]">
                        <span>STEP {String(s.order).padStart(2, '0')}</span>
                        <span className="text-[#64748B] tabular-nums">
                          ≥{Math.round(s.minConfidence * 100)}% · {s.minHoldSeconds}s
                        </span>
                      </div>
                      <p className="text-white font-medium mt-1">{s.title}</p>
                      <p className="text-[#94A3B8] mt-0.5">
                        {s.expectedActivity}
                        {s.requiredObject ? ` · ${s.requiredObject}` : ''}
                        {s.requiredInteraction ? ` (${s.requiredInteraction})` : ''}
                      </p>
                    </div>
                  ))}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
