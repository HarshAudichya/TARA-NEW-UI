import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  Edit3,
  Plus,
  Tag,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  DEFAULT_ACTIVITY_CATEGORIES,
  INTERACTION_TYPES_LIST,
  type ActivityCategory,
  type DatasetAnnotation,
  type DatasetReadinessReport,
  type DatasetRecord,
  type InteractionType,
} from '../../shared/types';
import { apiRequest } from '../lib/api';
import { useTaraStore } from '../store/useTaraStore';

interface DatasetWithReadiness extends DatasetRecord {
  readiness: DatasetReadinessReport;
}

export function DatasetManagerPage() {
  const { user } = useTaraStore();
  const [datasets, setDatasets] = useState<DatasetWithReadiness[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Create dataset form
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [creating, setCreating] = useState(false);

  // Upload sample form
  const [sampleFile, setSampleFile] = useState<File | null>(null);
  const [sampleFilename, setSampleFilename] = useState('');
  const [sampleClass, setSampleClass] = useState<ActivityCategory>('Picking up an object');
  const [sampleDuration, setSampleDuration] = useState(12);
  const [uploadingSample, setUploadingSample] = useState(false);

  // Sequence-range annotation form (create or edit)
  const [annotSampleId, setAnnotSampleId] = useState<string>('');
  const [editingAnnotId, setEditingAnnotId] = useState<string | null>(null);
  const [annotStartFrame, setAnnotStartFrame] = useState(15);
  const [annotEndFrame, setAnnotEndFrame] = useState(60);
  const [annotStartTime, setAnnotStartTime] = useState(1.0);
  const [annotEndTime, setAnnotEndTime] = useState(4.0);
  const [annotClass, setAnnotClass] = useState<ActivityCategory>('Picking up an object');
  const [annotObject, setAnnotObject] = useState('Bottle_01');
  const [annotInteraction, setAnnotInteraction] = useState<InteractionType | ''>('picking_up');
  const [savingAnnot, setSavingAnnot] = useState(false);

  const canModify = user?.role !== 'Viewer';

  const loadDatasets = async () => {
    try {
      const res = await apiRequest<{ datasets: DatasetWithReadiness[] }>('/api/datasets');
      setDatasets(res.datasets);
      if (!selectedId && res.datasets[0]) {
        setSelectedId(res.datasets[0].id);
        if (res.datasets[0].samples[0]) {
          setAnnotSampleId(res.datasets[0].samples[0].id);
        }
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load datasets.');
    }
  };

  useEffect(() => {
    void loadDatasets();
  }, []);

  const selected = datasets.find((d) => d.id === selectedId) || datasets[0] || null;

  useEffect(() => {
    if (selected?.samples[0] && !selected.samples.some((s) => s.id === annotSampleId)) {
      setAnnotSampleId(selected.samples[0].id);
    }
  }, [selected, annotSampleId]);

  const handleCreateDataset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const res = await apiRequest<{ dataset: DatasetRecord; readiness: DatasetReadinessReport }>(
        '/api/datasets',
        {
          method: 'POST',
          body: JSON.stringify({
            name: newName.trim(),
            description: newDesc.trim(),
            classes: [
              'Walking',
              'Picking up an object',
              'Manipulating equipment',
              'Placing an object',
              'Interacting with a control panel',
            ],
          }),
        }
      );
      const next: DatasetWithReadiness = { ...res.dataset, readiness: res.readiness };
      setDatasets((prev) => [next, ...prev]);
      setSelectedId(next.id);
      setNewName('');
      setNewDesc('');
      setMessage(`Created dataset "${next.name}" (v${next.version}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create dataset.');
    } finally {
      setCreating(false);
    }
  };

  const handleAddSample = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setUploadingSample(true);
    setError(null);
    try {
      let res: { dataset: DatasetRecord; readiness: DatasetReadinessReport };
      if (sampleFile) {
        const fd = new FormData();
        fd.append('file', sampleFile);
        fd.append('activityClass', sampleClass);
        fd.append('durationSec', String(sampleDuration));
        res = await apiRequest(`/api/datasets/${selected.id}/samples`, {
          method: 'POST',
          body: fd,
        });
      } else {
        res = await apiRequest(`/api/datasets/${selected.id}/samples`, {
          method: 'POST',
          body: JSON.stringify({
            filename: sampleFilename.trim() || `bas-clip-${Date.now()}.mp4`,
            activityClass: sampleClass,
            durationSec: sampleDuration,
          }),
        });
      }
      setDatasets((prev) =>
        prev.map((d) => (d.id === selected.id ? { ...res.dataset, readiness: res.readiness } : d))
      );
      setSampleFile(null);
      setSampleFilename('');
      setMessage('Added sample and indexed frame count.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to ingest sample.');
    } finally {
      setUploadingSample(false);
    }
  };

  const handleSaveAnnotation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !annotSampleId) return;
    setSavingAnnot(true);
    setError(null);
    try {
      const payload = {
        frameIndex: annotStartFrame,
        endFrameIndex: Math.max(annotStartFrame, annotEndFrame),
        timestampSec: annotStartTime,
        endTimestampSec: Math.max(annotStartTime, annotEndTime),
        activityClass: annotClass,
        objectLabel: annotObject.trim() || undefined,
        interactionType: annotInteraction || undefined,
      };
      const url = editingAnnotId
        ? `/api/datasets/${selected.id}/samples/${annotSampleId}/annotations/${editingAnnotId}`
        : `/api/datasets/${selected.id}/samples/${annotSampleId}/annotations`;
      const res = await apiRequest<{ dataset: DatasetRecord; readiness: DatasetReadinessReport }>(
        url,
        {
          method: editingAnnotId ? 'PUT' : 'POST',
          body: JSON.stringify(payload),
        }
      );
      setDatasets((prev) =>
        prev.map((d) => (d.id === selected.id ? { ...res.dataset, readiness: res.readiness } : d))
      );
      if (editingAnnotId) {
        setEditingAnnotId(null);
        setMessage('Sequence annotation updated and readiness recomputed.');
      } else {
        setAnnotStartFrame((f) => f + 30);
        setAnnotEndFrame((f) => f + 30);
        setAnnotStartTime((t) => Number((t + 2).toFixed(1)));
        setAnnotEndTime((t) => Number((t + 2).toFixed(1)));
        setMessage('Sequence-range annotation saved and readiness recomputed.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save annotation.');
    } finally {
      setSavingAnnot(false);
    }
  };

  const startEditAnnotation = (sampleId: string, ann: DatasetAnnotation) => {
    setAnnotSampleId(sampleId);
    setEditingAnnotId(ann.id);
    setAnnotStartFrame(ann.frameIndex);
    setAnnotEndFrame(ann.endFrameIndex ?? ann.frameIndex + 30);
    setAnnotStartTime(ann.timestampSec);
    setAnnotEndTime(ann.endTimestampSec ?? ann.timestampSec + 2);
    setAnnotClass(ann.activityClass);
    setAnnotObject(ann.objectLabel || '');
    setAnnotInteraction(ann.interactionType || '');
  };

  const handleDeleteAnnotation = async (sampleId: string, annotationId: string) => {
    if (!selected) return;
    try {
      const res = await apiRequest<{ dataset: DatasetRecord; readiness: DatasetReadinessReport }>(
        `/api/datasets/${selected.id}/samples/${sampleId}/annotations/${annotationId}`,
        { method: 'DELETE' }
      );
      setDatasets((prev) =>
        prev.map((d) => (d.id === selected.id ? { ...res.dataset, readiness: res.readiness } : d))
      );
      setMessage('Annotation removed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove annotation.');
    }
  };

  const handleExportManifest = () => {
    if (!selected) return;
    const blob = new Blob([JSON.stringify(selected, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selected.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-manifest.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <section className="bg-[#0A0B0E] border border-[#22252E] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#F37321]">
            CUSTOM HAR PIPELINE · SEQUENCE ANNOTATION &amp; LEAK-FREE DATASET READINESS
          </p>
          <h1 className="font-display text-2xl font-semibold text-white mt-1">
            Dataset Management &amp; TCN Training Preparation
          </h1>
        </div>
        {selected && (
          <button onClick={handleExportManifest} className="btn-hud-secondary py-2">
            <Download className="w-3.5 h-3.5" /> Export Dataset Manifest (JSON)
          </button>
        )}
      </section>

      {canModify && (
        <form
          onSubmit={handleCreateDataset}
          className="bg-[#0A0B0E] border border-[#22252E] p-4 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
        >
          <div>
            <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
              New Dataset Name *
            </label>
            <input
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="BAS Microgravity Fluid Handling v2"
              className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs text-white outline-none focus:border-[#F37321]"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block font-mono text-[10px] uppercase text-[#94A3B8] mb-1">
              Collection Protocol &amp; Scope
            </label>
            <input
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Multi-angle crew footage from CRM-01 and BIO-01 modules."
              className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs text-white outline-none focus:border-[#F37321]"
            />
          </div>
          <button type="submit" disabled={creating} className="btn-hud-primary justify-center py-2">
            <Plus className="w-3.5 h-3.5" /> {creating ? 'Creating…' : 'Create Dataset'}
          </button>
        </form>
      )}

      {error && (
        <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 px-4 py-2.5 text-xs text-[#FCA5A5]">
          {error}
        </div>
      )}
      {message && (
        <div className="bg-[#22C55E]/10 border border-[#22C55E]/40 px-4 py-2.5 text-xs text-[#86EFAC]">
          {message}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Dataset Selector List */}
        <section className="xl:col-span-4 bg-[#0A0B0E] border border-[#22252E] divide-y divide-[#22252E]">
          {datasets.map((ds) => (
            <button
              key={ds.id}
              type="button"
              onClick={() => setSelectedId(ds.id)}
              className={`w-full text-left p-4 transition-colors ${
                selected?.id === ds.id ? 'bg-[#14161D]' : 'hover:bg-[#14161D]/50'
              }`}
            >
              <div className="flex items-center justify-between font-mono text-[11px]">
                <span className="text-[#F37321]">{ds.version}</span>
                <span
                  className={ds.readiness.isReady ? 'text-[#22C55E] uppercase' : 'text-[#F59E0B] uppercase'}
                >
                  {ds.stage}
                </span>
              </div>
              <p className="text-sm font-medium text-white mt-1 flex items-center gap-2">
                <Database className="w-3.5 h-3.5 text-[#F37321]" /> {ds.name}
              </p>
              <p className="font-mono text-[11px] text-[#94A3B8] mt-1 tabular-nums">
                {ds.readiness.totalSamples} samples · {ds.readiness.totalAnnotations} sequence labels ·{' '}
                Readiness {ds.readiness.scorePct}%
              </p>
            </button>
          ))}
        </section>

        {/* Dataset Details + Readiness + Samples + Sequence Annotation */}
        <section className="xl:col-span-8 space-y-6">
          {selected && (
            <>
              {/* Honest Readiness Audit Panel */}
              <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#22252E] pb-3">
                  <div>
                    <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#64748B]">
                      HONEST TRAINING-READINESS AUDIT (VIDEO-LEVEL SPLIT ENFORCED)
                    </p>
                    <h2 className="font-display text-lg text-white font-medium mt-0.5">
                      {selected.name}
                    </h2>
                  </div>
                  <div className="font-mono text-xs tabular-nums">
                    {selected.readiness.isReady ? (
                      <span className="text-[#22C55E] flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4" /> MODEL-READY ({selected.readiness.scorePct}%)
                      </span>
                    ) : (
                      <span className="text-[#F59E0B] flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4" /> NOT TRAINING-READY (
                        {selected.readiness.scorePct}%)
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-4 mt-4 font-mono tabular-nums text-xs">
                  <div className="bg-[#000000] border border-[#22252E] p-3">
                    <span className="text-[#64748B] block text-[10px]">SAMPLES</span>
                    <span className="text-lg text-white">{selected.readiness.totalSamples}</span>
                  </div>
                  <div className="bg-[#000000] border border-[#22252E] p-3">
                    <span className="text-[#64748B] block text-[10px]">EXTRACTED FRAMES</span>
                    <span className="text-lg text-white">
                      {selected.readiness.totalExtractedFrames}
                    </span>
                  </div>
                  <div className="bg-[#000000] border border-[#22252E] p-3">
                    <span className="text-[#64748B] block text-[10px]">SEQUENCE LABELS</span>
                    <span className="text-lg text-[#F37321]">
                      {selected.readiness.totalAnnotations}
                    </span>
                  </div>
                </div>

                {selected.readiness.blockers.length > 0 && (
                  <div className="mt-4 bg-[#EF4444]/10 border border-[#EF4444]/35 p-3 space-y-1">
                    <p className="font-mono text-[10px] uppercase text-[#FCA5A5]">
                      Training Blockers (Dataset cannot train until resolved):
                    </p>
                    {selected.readiness.blockers.map((b, i) => (
                      <p key={i} className="text-xs text-[#FECACA]">
                        · {b}
                      </p>
                    ))}
                  </div>
                )}

                {selected.readiness.warnings.length > 0 && (
                  <div className="mt-3 bg-[#F59E0B]/10 border border-[#F59E0B]/35 p-3 space-y-1">
                    <p className="font-mono text-[10px] uppercase text-[#FCD34D]">
                      Dataset Quality &amp; Balance Warnings:
                    </p>
                    {selected.readiness.warnings.map((w, i) => (
                      <p key={i} className="text-xs text-[#FDE68A]">
                        · {w}
                      </p>
                    ))}
                  </div>
                )}
              </div>

              {/* Upload Video Sample */}
              {canModify && (
                <form
                  onSubmit={handleAddSample}
                  className="bg-[#0A0B0E] border border-[#22252E] p-5 space-y-3"
                >
                  <h3 className="font-mono text-xs uppercase tracking-[0.14em] text-[#F37321]">
                    Ingest Footage Sample &amp; Extract Frames
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
                    <div>
                      <label className="block font-mono text-[10px] text-[#94A3B8] mb-1">
                        Video File (Optional)
                      </label>
                      <input
                        type="file"
                        accept="video/*"
                        onChange={(e) => setSampleFile(e.target.files?.[0] || null)}
                        className="w-full bg-[#000000] border border-[#22252E] px-2 py-1.5 text-[11px] text-[#CBD5E1] file:mr-2 file:border-0 file:bg-[#14161D] file:px-2 file:py-0.5 file:text-[10px] file:font-mono file:text-white"
                      />
                    </div>
                    <div>
                      <label className="block font-mono text-[10px] text-[#94A3B8] mb-1">
                        Or Clip Reference Name
                      </label>
                      <input
                        value={sampleFilename}
                        onChange={(e) => setSampleFilename(e.target.value)}
                        placeholder="bas-crm01-grasp-04.mp4"
                        className="w-full bg-[#000000] border border-[#22252E] px-3 py-2 text-xs font-mono text-white outline-none"
                      />
                    </div>
                    <div>
                      <label className="block font-mono text-[10px] text-[#94A3B8] mb-1">
                        Primary Activity Class
                      </label>
                      <select
                        value={sampleClass}
                        onChange={(e) => setSampleClass(e.target.value as ActivityCategory)}
                        className="w-full bg-[#000000] border border-[#22252E] px-2.5 py-2 text-xs text-white outline-none"
                      >
                        {DEFAULT_ACTIVITY_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="submit"
                      disabled={uploadingSample}
                      className="btn-hud-primary justify-center py-2"
                    >
                      <Upload className="w-3.5 h-3.5" /> Add Sample
                    </button>
                  </div>
                </form>
              )}

              {/* Sequence-Range Annotation Workbench */}
              {canModify && selected.samples.length > 0 && (
                <form
                  onSubmit={handleSaveAnnotation}
                  className="bg-[#0A0B0E] border border-[#22252E] p-5 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="font-mono text-xs uppercase tracking-[0.14em] text-[#F37321]">
                      {editingAnnotId
                        ? 'Edit Ground-Truth Sequence Annotation'
                        : 'Add Ground-Truth Sequence-Range Annotation (Start → End)'}
                    </h3>
                    {editingAnnotId && (
                      <button
                        type="button"
                        onClick={() => setEditingAnnotId(null)}
                        className="text-xs font-mono text-[#94A3B8] hover:text-white"
                      >
                        Cancel Edit
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <label className="block font-mono text-[10px] text-[#94A3B8] mb-1">
                        Sample Clip
                      </label>
                      <select
                        value={annotSampleId}
                        onChange={(e) => setAnnotSampleId(e.target.value)}
                        className="w-full bg-[#000000] border border-[#22252E] px-2 py-2 text-xs font-mono text-white"
                      >
                        {selected.samples.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.filename}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-mono text-[10px] text-[#94A3B8] mb-1">
                        Frame Range (Start → End)
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          type="number"
                          min={0}
                          value={annotStartFrame}
                          onChange={(e) => setAnnotStartFrame(Number(e.target.value))}
                          className="w-1/2 bg-[#000000] border border-[#22252E] px-2 py-2 text-xs font-mono text-white"
                        />
                        <input
                          type="number"
                          min={annotStartFrame}
                          value={annotEndFrame}
                          onChange={(e) => setAnnotEndFrame(Number(e.target.value))}
                          className="w-1/2 bg-[#000000] border border-[#22252E] px-2 py-2 text-xs font-mono text-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block font-mono text-[10px] text-[#94A3B8] mb-1">
                        Time Range Sec (Start → End)
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          type="number"
                          step="0.1"
                          min={0}
                          value={annotStartTime}
                          onChange={(e) => setAnnotStartTime(Number(e.target.value))}
                          className="w-1/2 bg-[#000000] border border-[#22252E] px-2 py-2 text-xs font-mono text-white"
                        />
                        <input
                          type="number"
                          step="0.1"
                          min={annotStartTime}
                          value={annotEndTime}
                          onChange={(e) => setAnnotEndTime(Number(e.target.value))}
                          className="w-1/2 bg-[#000000] border border-[#22252E] px-2 py-2 text-xs font-mono text-white"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
                    <div>
                      <label className="block font-mono text-[10px] text-[#94A3B8] mb-1">
                        Activity Label
                      </label>
                      <select
                        value={annotClass}
                        onChange={(e) => setAnnotClass(e.target.value as ActivityCategory)}
                        className="w-full bg-[#000000] border border-[#22252E] px-2 py-2 text-xs text-white"
                      >
                        {DEFAULT_ACTIVITY_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-mono text-[10px] text-[#94A3B8] mb-1">
                        Object Label
                      </label>
                      <input
                        value={annotObject}
                        onChange={(e) => setAnnotObject(e.target.value)}
                        placeholder="Bottle_01"
                        className="w-full bg-[#000000] border border-[#22252E] px-2.5 py-2 text-xs font-mono text-white"
                      />
                    </div>
                    <div>
                      <label className="block font-mono text-[10px] text-[#94A3B8] mb-1">
                        HOI Interaction
                      </label>
                      <select
                        value={annotInteraction}
                        onChange={(e) => setAnnotInteraction(e.target.value as InteractionType | '')}
                        className="w-full bg-[#000000] border border-[#22252E] px-2 py-2 text-xs font-mono text-white"
                      >
                        <option value="">None</option>
                        {INTERACTION_TYPES_LIST.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="submit"
                      disabled={savingAnnot}
                      className="btn-hud-primary justify-center py-2"
                    >
                      <Tag className="w-3.5 h-3.5" />{' '}
                      {editingAnnotId ? 'Update Label' : 'Save Sequence'}
                    </button>
                  </div>
                </form>
              )}

              {/* Sample List & Inline Editable Sequence Annotations */}
              <div className="bg-[#0A0B0E] border border-[#22252E] p-5">
                <h3 className="font-mono text-xs uppercase tracking-[0.14em] text-[#94A3B8] mb-3">
                  Dataset Samples &amp; Annotated Sequences ({selected.samples.length})
                </h3>
                <div className="divide-y divide-[#22252E]">
                  {selected.samples.map((s) => (
                    <div key={s.id} className="py-3.5 space-y-2 text-xs">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <p className="font-mono text-white">{s.filename}</p>
                          <p className="text-[#94A3B8] mt-0.5">
                            Class: {s.activityClass} · {s.extractedFramesCount} frames · {s.durationSec}s
                          </p>
                        </div>
                        <span className="font-mono text-[#F37321] tabular-nums">
                          {s.annotations.length} sequence label(s)
                        </span>
                      </div>

                      {s.annotations.length > 0 && (
                        <div className="space-y-1.5 pl-3 border-l border-[#22252E]">
                          {s.annotations.map((ann) => (
                            <div
                              key={ann.id}
                              className="flex flex-wrap items-center justify-between gap-2 bg-[#000000] border border-[#22252E] px-2.5 py-1.5 font-mono text-[11px]"
                            >
                              <span className="text-[#CBD5E1] tabular-nums">
                                F{ann.frameIndex}
                                {ann.endFrameIndex !== undefined ? `–${ann.endFrameIndex}` : ''} (
                                {ann.timestampSec.toFixed(1)}s
                                {ann.endTimestampSec !== undefined
                                  ? `–${ann.endTimestampSec.toFixed(1)}s`
                                  : ''}
                                ) · <span className="text-white">{ann.activityClass}</span>
                                {ann.objectLabel ? ` · ${ann.objectLabel}` : ''}
                                {ann.interactionType ? ` [${ann.interactionType}]` : ''}
                              </span>
                              {canModify && (
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => startEditAnnotation(s.id, ann)}
                                    className="text-[#94A3B8] hover:text-[#F37321]"
                                    title="Edit annotation"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteAnnotation(s.id, ann.id)}
                                    className="text-[#94A3B8] hover:text-[#EF4444]"
                                    title="Delete annotation"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                  {selected.samples.length === 0 && (
                    <p className="text-xs text-[#64748B] py-4">No footage samples ingested yet.</p>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
