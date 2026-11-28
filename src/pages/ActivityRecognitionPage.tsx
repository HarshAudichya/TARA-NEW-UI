import { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, Check, Cpu, Filter, Hand, Plus, Sliders } from 'lucide-react';
import {
  DEFAULT_ACTIVITY_CATEGORIES,
  DEFAULT_CONFIDENCE_THRESHOLDS,
  type ActivityCategory,
  type ActivityEventRecord,
  type ConfidenceThresholds,
  type InteractionObservation,
  type ModelDescriptorInfo,
} from '../../shared/types';
import { apiRequest } from '../lib/api';
import { useTaraStore } from '../store/useTaraStore';

interface ActivitiesResponse {
  activities: ActivityEventRecord[];
  interactions: InteractionObservation[];
  categories: ActivityCategory[];
  activeModelId: string;
}

interface ModelsResponse {
  activeModelId: string;
  models: ModelDescriptorInfo[];
  thresholds: ConfidenceThresholds;
}

const THRESHOLD_LABELS: Array<{ key: keyof ConfidenceThresholds; label: string }> = [
  { key: 'person', label: 'Person Detection' },
  { key: 'object', label: 'Object Detection' },
  { key: 'pose', label: 'Pose Landmark Quality' },
  { key: 'activity', label: 'Activity Recognition' },
  { key: 'interaction', label: 'HOI Verification' },
  { key: 'stepVerification', label: 'Step Verification' },
];

export function ActivityRecognitionPage() {
  const { liveActivities, liveInteractions, recentTransitions, user } = useTaraStore();
  const [data, setData] = useState<ActivitiesResponse | null>(null);
  const [models, setModels] = useState<ModelDescriptorInfo[]>([]);
  const [thresholds, setThresholds] = useState<ConfidenceThresholds>({
    ...DEFAULT_CONFIDENCE_THRESHOLDS,
  });
  const [activityFilter, setActivityFilter] = useState('All');
  const [sourceFilter, setSourceFilter] = useState('All');
  const [selectedCategories, setSelectedCategories] = useState<ActivityCategory[]>(
    DEFAULT_ACTIVITY_CATEGORIES
  );
  const [activeModelId, setActiveModelId] = useState('tara-skeleton-tcn-v2-baseline');
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);

  const canConfigure = user?.role === 'Administrator' || user?.role === 'Mission Operator';

  const loadActivities = async (act = activityFilter, src = sourceFilter) => {
    try {
      const qs = new URLSearchParams({ activity: act, source: src, limit: '100' });
      const [actRes, modelRes] = await Promise.all([
        apiRequest<ActivitiesResponse>(`/api/activities?${qs.toString()}`),
        apiRequest<ModelsResponse>('/api/models'),
      ]);
      setData(actRes);
      setSelectedCategories(actRes.categories);
      setActiveModelId(modelRes.activeModelId || actRes.activeModelId);
      setModels(modelRes.models);
      if (modelRes.thresholds) {
        setThresholds(modelRes.thresholds);
      }
    } catch {
      // ignore transient error
    }
  };

  useEffect(() => {
    void loadActivities(activityFilter, sourceFilter);
  }, [activityFilter, sourceFilter]);

  const combinedActivities = useMemo(() => {
    const base = data?.activities || [];
    const seen = new Set<string>();
    const out: ActivityEventRecord[] = [];
    for (const ev of [...liveActivities, ...base]) {
      if (seen.has(ev.id)) continue;
      if (activityFilter !== 'All' && ev.activity !== activityFilter) continue;
      if (sourceFilter !== 'All' && ev.source !== sourceFilter) continue;
      seen.add(ev.id);
      out.push(ev);
    }
    return out.slice(0, 80);
  }, [data?.activities, liveActivities, activityFilter, sourceFilter]);

  const combinedInteractions = useMemo(() => {
    const base = data?.interactions || [];
    const seen = new Set<string>();
    const out: InteractionObservation[] = [];
    for (const hoi of [...liveInteractions, ...base]) {
      if (seen.has(hoi.id)) continue;
      seen.add(hoi.id);
      out.push(hoi);
    }
    return out.slice(0, 20);
  }, [data?.interactions, liveInteractions]);

  const toggleCategory = (cat: ActivityCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? (prev.length > 1 ? prev.filter((c) => c !== cat) : prev) : [...prev, cat]
    );
  };

  const handleSaveModelAndTaxonomy = async () => {
    setSaving(true);
    setSaveNote(null);
    try {
      await apiRequest('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          activeModelId,
          activityCategories: selectedCategories,
          thresholds,
          minActivityConfidence: thresholds.activity,
        }),
      });
      setSaveNote('Recognition model, independent thresholds, and taxonomy saved to server configuration.');
    } catch (err) {
      setSaveNote(err instanceof Error ? err.message : 'Unable to save recognition configuration.');
    } finally {
      setSaving(false);
    }
  };

  const activeModelMeta = models.find((m) => m.modelId === activeModelId);

  return (
    <div className="space-y-6">
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#F37321]">
            UNDERSTAND &amp; INTERACT · TEMPORAL TCN/ST-GCN HAR &amp; HOI INTELLIGENCE
          </p>
          <h1 className="font-display text-2xl font-semibold text-white mt-1">
            Activity Recognition &amp; Interaction Intelligence
          </h1>
          {activeModelMeta && (
            <p className="font-mono text-[11px] text-[#94A3B8] mt-1">
              ACTIVE MODEL: <span className="text-white">{activeModelMeta.name}</span> ·{' '}
              <span className={activeModelMeta.trained ? 'text-[#22C55E]' : 'text-[#F59E0B]'}>
                {activeModelMeta.trained
                  ? `TRAINED CHECKPOINT (v${activeModelMeta.version})`
                  : 'UNTRAINED BASELINE (KINEMATIC + HOI FUSION ACTIVE)'}
              </span>
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-xs font-mono text-[#94A3B8]">
            <Filter className="w-3.5 h-3.5 text-[#F37321]" />
            <select
              value={activityFilter}
              onChange={(e) => setActivityFilter(e.target.value)}
              className="bg-[#000000] border border-[#22252E] px-2.5 py-2 text-white outline-none focus:border-[#F37321]"
            >
              <option value="All">All Activities</option>
              {DEFAULT_ACTIVITY_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="bg-[#000000] border border-[#22252E] px-2.5 py-2 text-white outline-none focus:border-[#F37321]"
            >
              <option value="All">All Sources</option>
              <option value="fastapi">FastAPI</option>
              <option value="client-cv">Client CV</option>
              <option value="demo">Demo Mode</option>
            </select>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left Column: Recognized Activity Stream + Transitions Timeline */}
        <div className="xl:col-span-8 space-y-6">
          <section className="bg-[#0A0B0E] border border-[#22252E] p-5">
            <div className="flex items-center justify-between border-b border-[#22252E] pb-3 mb-3">
              <h2 className="font-display text-lg font-medium text-white flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#F37321]" /> Recognized Activity Events (
                {combinedActivities.length})
              </h2>
              <span className="font-mono text-[11px] text-[#64748B]">
                SLIDING WINDOW + HYSTERESIS SMOOTHING
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#22252E] font-mono text-[10px] uppercase tracking-[0.14em] text-[#64748B]">
                    <th className="py-2.5 pr-3">UTC / Video T</th>
                    <th className="py-2.5 pr-3">Astronaut</th>
                    <th className="py-2.5 pr-3">Activity &amp; Multi-Signal Evidence</th>
                    <th className="py-2.5 pr-3">Confidence</th>
                    <th className="py-2.5 pr-3">Duration</th>
                    <th className="py-2.5">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#22252E]/70">
                  {combinedActivities.map((ev) => (
                    <tr key={ev.id} className="hover:bg-[#14161D]/50">
                      <td className="py-2.5 pr-3 font-mono tabular-nums text-[#94A3B8] whitespace-nowrap">
                        <div>{new Date(ev.timestamp).toLocaleTimeString('en-GB', { hour12: false })}</div>
                        {ev.videoTimestampSec !== undefined && (
                          <div className="text-[10px] text-[#64748B]">T+{ev.videoTimestampSec.toFixed(1)}s</div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-[#CBD5E1]">{ev.astronautTrackId}</td>
                      <td className="py-2.5 pr-3">
                        <div className="flex items-center gap-2">
                          <span className="text-white font-medium">{ev.activity}</span>
                          {ev.isUncertain && (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#F59E0B] border border-[#F59E0B]/40 px-1.5 py-0.5">
                              <AlertTriangle className="w-2.5 h-2.5" /> UNCERTAIN
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#64748B] truncate max-w-md">{ev.summary}</div>
                        {ev.evidence && (
                          <div className="font-mono text-[10px] text-[#94A3B8] mt-0.5 tabular-nums">
                            Pose {Math.round(ev.evidence.poseConfidence * 100)}% · Obj{' '}
                            {Math.round(ev.evidence.objectConfidence * 100)}% · HOI{' '}
                            {Math.round(ev.evidence.interactionConfidence * 100)}%
                            {ev.modelVersion ? ` · ${ev.modelVersion}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums text-[#F37321]">
                        {Math.round(ev.confidence * 100)}%
                      </td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums text-[#94A3B8]">
                        {ev.durationSec.toFixed(1)}s
                      </td>
                      <td className="py-2.5 font-mono uppercase text-[11px] text-[#94A3B8]">
                        {ev.source}
                      </td>
                    </tr>
                  ))}
                  {combinedActivities.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-[#64748B]">
                        No activity events match the selected filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Recent Activity Transitions Timeline */}
          <section className="bg-[#0A0B0E] border border-[#22252E] p-5">
            <h2 className="font-display text-base font-medium text-white border-b border-[#22252E] pb-3 mb-3">
              Recent Activity Transitions Timeline ({recentTransitions.length})
            </h2>
            {recentTransitions.length > 0 ? (
              <div className="space-y-2">
                {recentTransitions.slice(0, 10).map((tr, idx) => (
                  <div
                    key={`${tr.timestamp}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono tabular-nums"
                  >
                    <span className="text-[#94A3B8]">
                      {tr.fromActivity} <span className="text-[#F37321]">→</span>{' '}
                      <span className="text-white">{tr.toActivity}</span>
                    </span>
                    <span className="text-[#64748B]">
                      Prev {tr.previousDurationSec.toFixed(1)}s · {Math.round(tr.confidence * 100)}%
                      {tr.videoTimestampSec !== undefined ? ` · T+${tr.videoTimestampSec.toFixed(1)}s` : ''}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[#64748B]">
                Run Live Monitoring to observe real-time hysteresis-gated activity transitions without jitter.
              </p>
            )}
          </section>
        </div>

        {/* Right Column: Model Registry + Independent Thresholds + Taxonomy + HOI Feed */}
        <div className="xl:col-span-4 space-y-6">
          <section className="bg-[#0A0B0E] border border-[#22252E] p-5">
            <h2 className="font-display text-base font-medium text-white flex items-center gap-2 border-b border-[#22252E] pb-3">
              <Cpu className="w-4 h-4 text-[#F37321]" /> Temporal Model Registry
            </h2>
            <div className="mt-3 space-y-2.5">
              {models.map((model) => {
                const selected = activeModelId === model.modelId;
                return (
                  <button
                    key={model.modelId}
                    type="button"
                    disabled={!canConfigure}
                    onClick={() => setActiveModelId(model.modelId)}
                    className={`w-full text-left p-3 border transition-colors ${
                      selected
                        ? 'border-[#F37321] bg-[#F37321]/10'
                        : 'border-[#22252E] bg-[#000000] hover:border-[#3A3F4D]'
                    } disabled:opacity-70`}
                  >
                    <div className="flex items-center justify-between text-xs gap-2">
                      <span className="font-medium text-white">{model.name}</span>
                      {selected && <Check className="w-3.5 h-3.5 text-[#F37321] shrink-0" />}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] mt-1">
                      <span className="text-[#F37321] uppercase">
                        {model.architecture} · v{model.version}
                      </span>
                      <span className={`shrink-0 ${model.trained ? 'text-[#22C55E]' : 'text-[#F59E0B]'}`}>
                        {model.trained ? 'TRAINED' : 'UNTRAINED BASELINE'}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#94A3B8] mt-1">{model.notes}</p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Independent Confidence Thresholds */}
          <section className="bg-[#0A0B0E] border border-[#22252E] p-5">
            <h2 className="font-display text-base font-medium text-white flex items-center gap-2 border-b border-[#22252E] pb-3">
              <Sliders className="w-4 h-4 text-[#F37321]" /> Independent Confidence Thresholds
            </h2>
            <div className="mt-3 space-y-3">
              {THRESHOLD_LABELS.map((item) => (
                <div key={item.key}>
                  <div className="flex justify-between font-mono text-[11px] mb-1">
                    <span className="text-[#CBD5E1]">{item.label}</span>
                    <span className="text-[#F37321] tabular-nums">
                      {Math.round(thresholds[item.key] * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={0.95}
                    step={0.05}
                    disabled={!canConfigure}
                    value={thresholds[item.key]}
                    onChange={(e) =>
                      setThresholds((prev) => ({ ...prev, [item.key]: Number(e.target.value) }))
                    }
                    className="w-full accent-[#F37321]"
                  />
                </div>
              ))}
            </div>
          </section>

          <section className="bg-[#0A0B0E] border border-[#22252E] p-5">
            <h2 className="font-display text-base font-medium text-white flex items-center gap-2 border-b border-[#22252E] pb-3">
              <Plus className="w-4 h-4 text-[#F37321]" /> Active Activity Taxonomy (
              {selectedCategories.length}/{DEFAULT_ACTIVITY_CATEGORIES.length})
            </h2>
            <div className="mt-3 grid grid-cols-1 gap-1.5">
              {DEFAULT_ACTIVITY_CATEGORIES.map((cat) => {
                const active = selectedCategories.includes(cat);
                return (
                  <button
                    key={cat}
                    type="button"
                    disabled={!canConfigure}
                    onClick={() => toggleCategory(cat)}
                    className={`flex items-center justify-between px-3 py-1.5 text-xs border text-left transition-colors ${
                      active
                        ? 'border-[#F37321]/50 bg-[#14161D] text-white'
                        : 'border-[#22252E] bg-[#000000] text-[#64748B]'
                    }`}
                  >
                    <span>{cat}</span>
                    <span className="font-mono text-[10px] uppercase">
                      {active ? 'ENABLED' : 'MUTED'}
                    </span>
                  </button>
                );
              })}
            </div>

            {canConfigure && (
              <button
                onClick={() => void handleSaveModelAndTaxonomy()}
                disabled={saving}
                className="btn-hud-primary w-full justify-center mt-4"
              >
                {saving ? 'Saving Configuration…' : 'Save Model, Thresholds & Taxonomy'}
              </button>
            )}
            {saveNote && <p className="text-xs text-[#F37321] mt-2.5">{saveNote}</p>}
          </section>

          <section className="bg-[#0A0B0E] border border-[#22252E] p-5">
            <h2 className="font-display text-base font-medium text-white flex items-center gap-2 border-b border-[#22252E] pb-3">
              <Hand className="w-4 h-4 text-[#22C55E]" /> Recent HOI Detections
            </h2>
            <div className="mt-3 space-y-2 max-h-56 overflow-y-auto">
              {combinedInteractions.slice(0, 12).map((hoi, idx) => (
                <div
                  key={`${hoi.id}-${hoi.timestamp}-${idx}`}
                  className="bg-[#000000] border border-[#22252E] p-2.5 text-xs font-mono"
                >
                  <div className="flex justify-between text-white">
                    <span>
                      {hoi.personTrackId} · {hoi.interactionType}
                    </span>
                    <span className="text-[#F37321]">{hoi.objectLabel}</span>
                  </div>
                  <p className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                    {hoi.spatialRelation} · dwell {hoi.durationSec.toFixed(1)}s · {hoi.status}
                    {hoi.coMotionScore !== undefined && hoi.coMotionScore > 0
                      ? ` · co-motion ${Math.round(hoi.coMotionScore * 100)}%`
                      : ''}
                  </p>
                </div>
              ))}
              {combinedInteractions.length === 0 && (
                <p className="text-xs text-[#64748B]">
                  No human-object interaction records logged yet. Run Live Monitoring to populate HOI telemetry.
                </p>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
