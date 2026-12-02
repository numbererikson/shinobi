import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { Mic, Square, Loader2, Trash2, Save, Sparkles, CheckCircle2, AlertCircle, Upload, Users } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { errorMessage } from '../lib/api';
import { notifyUnfiledChanged } from '../lib/unfiled';
import { processMeetingFile, releaseRecorder, saveVoiceNote, startRecording, transcribeBlob, voiceExtractDecisions, type MeetingProcessResult } from '../lib/voice';
import type { Project } from '../lib/types';

type Phase =
  | { kind: 'idle' }
  /** Waiting for the browser's microphone permission. */
  | { kind: 'starting' }
  | { kind: 'recording'; startedAt: number; recorder: MediaRecorder }
  | { kind: 'recorded'; blob: Blob; durationMs: number }
  | { kind: 'transcribing' }
  | { kind: 'transcribed'; blob: Blob; text: string; provider: string; model: string; durationMs: number }
  | { kind: 'saving' }
  | { kind: 'done'; message: string; link?: { to: string; label: string } }
  | { kind: 'error'; message: string };

const PROJECT_KEY = 'voice-project-id';

// Browser storage can be switched off; the last project then simply is not remembered.
function readStoredProject(): string | null {
  try {
    return window.localStorage.getItem(PROJECT_KEY);
  } catch {
    return null;
  }
}

function storeProject(id: number | null): void {
  try {
    if (id !== null) window.localStorage.setItem(PROJECT_KEY, String(id));
    else window.localStorage.removeItem(PROJECT_KEY);
  } catch {
    /* not remembered */
  }
}

const projectOptionLabel = (p: Project): string => `${p.workspace ? `[${p.workspace}] ` : ''}${p.title}`;

const fieldLabel = 'block text-[11px] uppercase tracking-wider text-text-muted mb-2';
const fieldInput = 'w-full bg-panel-2 border border-border rounded px-3 py-2 text-sm text-text focus:outline-none focus:border-accent';

export function Voice() {
  const { projects: allProjects } = useOutletContext<{ projects: Project[] }>();
  // Archived projects take no new notes. "No project" is a choice too: such a
  // note is kept on the Unfiled page.
  const projects = useMemo(() => allProjects.filter((p) => !p.archived_at), [allProjects]);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [projectId, setProjectId] = useState<number | null>(() => {
    const stored = readStoredProject();
    return stored && allProjects.some((p) => !p.archived_at && String(p.id) === stored) ? Number(stored) : null;
  });
  const [tags, setTags] = useState('voice');
  const [editText, setEditText] = useState('');
  const timerRef = useRef<number | null>(null);
  const [tick, setTick] = useState(0);
  // The live recorder, so leaving the page can switch the microphone off.
  const recorderRef = useRef<MediaRecorder | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (recorderRef.current) {
        releaseRecorder(recorderRef.current);
        recorderRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (phase.kind === 'recording') {
      timerRef.current = window.setInterval(() => setTick((t) => t + 1), 250);
    } else if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    return () => {
      if (timerRef.current !== null) clearInterval(timerRef.current);
    };
  }, [phase.kind]);

  // One address for the recording's player, made when the recording exists and
  // released when it is replaced or the page is left (not a new one per render).
  const recordedBlob = phase.kind === 'recorded' ? phase.blob : null;
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!recordedBlob) {
      setAudioUrl(null);
      return;
    }
    const url = URL.createObjectURL(recordedBlob);
    setAudioUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [recordedBlob]);

  function onProjectChange(id: number | null) {
    setProjectId(id);
    storeProject(id);
  }

  async function start() {
    if (phase.kind !== 'idle') return;
    setPhase({ kind: 'starting' });
    try {
      const recorder = await startRecording((blob, durationMs) => {
        recorderRef.current = null;
        if (mountedRef.current) setPhase({ kind: 'recorded', blob, durationMs });
      });
      if (!mountedRef.current) {
        // The page was left while the permission prompt was open.
        releaseRecorder(recorder);
        return;
      }
      recorderRef.current = recorder;
      setPhase({ kind: 'recording', startedAt: Date.now(), recorder });
    } catch (e) {
      if (mountedRef.current) setPhase({ kind: 'error', message: `Could not start recording: ${errorMessage(e)}` });
    }
  }

  function stop() {
    if (phase.kind !== 'recording') return;
    phase.recorder.stop();
  }

  async function transcribe() {
    if (phase.kind !== 'recorded') return;
    setPhase({ kind: 'transcribing' });
    try {
      const ext = phase.blob.type.includes('mp4') ? 'mp4' : phase.blob.type.includes('ogg') ? 'ogg' : 'webm';
      const res = await transcribeBlob(phase.blob, `recording.${ext}`);
      if (!res.ok || !res.text) {
        setPhase({ kind: 'error', message: res.error ?? 'The transcription came back empty.' });
        return;
      }
      setEditText(res.text);
      setPhase({
        kind: 'transcribed',
        blob: phase.blob,
        text: res.text,
        provider: res.provider ?? 'unknown',
        model: res.model ?? 'unknown',
        durationMs: phase.durationMs,
      });
    } catch (e) {
      setPhase({ kind: 'error', message: `Could not transcribe the recording: ${errorMessage(e)}` });
    }
  }

  async function saveAsNote() {
    if (phase.kind !== 'transcribed' || editText.trim() === '') return;
    setPhase({ kind: 'saving' });
    try {
      const tagList = tags.split(',').map((t) => t.trim()).filter(Boolean);
      const result = await saveVoiceNote({
        project_id: projectId ?? undefined,
        text: editText.trim(),
        tags: tagList.length > 0 ? tagList : ['voice'],
      });
      if (!result.ok) {
        setPhase({ kind: 'error', message: result.error ?? 'The note was not saved.' });
        return;
      }
      const noteId = result.note?.id;
      if (projectId === null) {
        // Saved without a project: it lives on the Unfiled page, which the sidebar now links.
        notifyUnfiledChanged();
        setPhase({
          kind: 'done',
          message: `Note${noteId ? ` #${noteId}` : ''} saved without a project.`,
          link: { to: noteId ? `/unfiled#note-${noteId}` : '/unfiled', label: 'Open Unfiled' },
        });
        return;
      }
      setPhase({
        kind: 'done',
        message: `Note${noteId ? ` #${noteId}` : ''} saved.`,
        link: { to: `/projects/${projectId}/notes`, label: 'Open the project’s notes' },
      });
    } catch (e) {
      setPhase({ kind: 'error', message: `Could not save the note: ${errorMessage(e)}` });
    }
  }

  async function saveAsDrafts() {
    if (phase.kind !== 'transcribed' || editText.trim() === '' || projectId === null) return;
    setPhase({ kind: 'saving' });
    try {
      const result = await voiceExtractDecisions({ project_id: projectId, text: editText.trim() });
      if (!result.ok) {
        setPhase({ kind: 'error', message: result.error ?? 'No decisions were extracted.' });
        return;
      }
      const count = result.drafts_extracted ?? 0;
      setPhase({
        kind: 'done',
        message: `${count} decision draft${count === 1 ? '' : 's'} created (${result.provider ?? 'unknown'}: ${result.model ?? 'unknown'}).`,
        link: { to: `/projects/${projectId}/decision-drafts`, label: 'Review the drafts' },
      });
    } catch (e) {
      setPhase({ kind: 'error', message: `Could not extract decisions: ${errorMessage(e)}` });
    }
  }

  function reset() {
    setPhase({ kind: 'idle' });
    setEditText('');
  }

  const elapsedSec = phase.kind === 'recording' ? Math.floor((Date.now() - phase.startedAt) / 1000) : 0;
  void tick;

  return (
    <div className="max-w-2xl mx-auto">
      <header className="border-b border-border pb-3 mb-6">
        <h1 className="text-2xl text-text flex items-center gap-2"><Mic className="w-6 h-6 text-accent" /> Voice capture</h1>
        <p className="text-text-muted text-xs mt-1">
          Record a voice memo, have it transcribed, then save it as a note or turn it into decision drafts for review.
        </p>
      </header>

      <div className="bg-panel border border-border rounded-lg p-6 mb-4">
        <label htmlFor="voice-project" className={fieldLabel}>Project</label>
        <select
          id="voice-project"
          value={projectId ?? ''}
          onChange={(e) => onProjectChange(e.target.value ? Number(e.target.value) : null)}
          className={fieldInput}
        >
          <option value="">No project (kept under Unfiled)</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>{projectOptionLabel(p)}</option>
          ))}
        </select>

        <div className="flex flex-col items-center my-8">
          {(phase.kind === 'idle' || phase.kind === 'starting') && (
            <>
              <Button
                variant="primary"
                onClick={() => void start()}
                disabled={phase.kind === 'starting'}
                aria-label="Start recording"
                className="w-32 h-32 rounded-full flex items-center justify-center text-base"
              >
                <Mic className="w-12 h-12" />
              </Button>
              {phase.kind === 'starting' && (
                <div className="mt-3 text-text-muted text-sm" role="status">Waiting for microphone permission…</div>
              )}
            </>
          )}
          {phase.kind === 'recording' && (
            <>
              <Button variant="danger" onClick={stop} aria-label="Stop recording" className="w-32 h-32 rounded-full flex items-center justify-center animate-pulse">
                <Square className="w-12 h-12" />
              </Button>
              <div className="mt-3 text-warning text-sm font-mono">Recording… {elapsedSec} s</div>
            </>
          )}
          {phase.kind === 'recorded' && (
            <>
              <div className="text-text text-sm">Recorded {Math.floor(phase.durationMs / 1000)} s</div>
              {audioUrl && <audio controls className="my-3 max-w-full" src={audioUrl} />}
              <div className="flex gap-2">
                <Button variant="default" onClick={reset} aria-label="Discard the recording" title="Discard"><Trash2 className="w-4 h-4" /></Button>
                <Button variant="primary" onClick={() => void transcribe()}>Transcribe</Button>
              </div>
            </>
          )}
          {phase.kind === 'transcribing' && (
            <div className="text-warning text-sm flex items-center gap-2" role="status"><Loader2 className="w-4 h-4 animate-spin" /> Transcribing…</div>
          )}
          {phase.kind === 'transcribed' && (
            <div className="w-full">
              <label htmlFor="voice-transcript" className={fieldLabel}>Transcript (edit before saving)</label>
              <textarea
                id="voice-transcript"
                value={editText}
                onChange={(e) => setEditText(e.target.value)}
                rows={6}
                className={`${fieldInput} font-mono`}
              />
              <div className="text-text-subtle text-[10px] mt-1">via {phase.provider}: {phase.model} · {Math.floor(phase.durationMs / 1000)} s of audio</div>

              <label htmlFor="voice-tags" className={`${fieldLabel} mt-4`}>Tags (comma-separated, for the note only)</label>
              <input
                id="voice-tags"
                type="text"
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                className={`${fieldInput} font-mono`}
              />

              {projectId === null && (
                <p className="text-xs text-text-muted mt-3">
                  No project is chosen: the note is kept under Unfiled. Extracting decisions needs a project.
                </p>
              )}
              <div className="flex gap-2 mt-4 flex-wrap">
                <Button variant="default" onClick={reset} className="flex items-center"><Trash2 className="w-4 h-4 mr-1" /> Discard</Button>
                <Button variant="primary" onClick={() => void saveAsNote()} disabled={editText.trim() === ''} className="flex items-center">
                  <Save className="w-4 h-4 mr-1" /> Save as note
                </Button>
                <Button variant="primary" onClick={() => void saveAsDrafts()} disabled={projectId === null || editText.trim() === ''} className="flex items-center">
                  <Sparkles className="w-4 h-4 mr-1" /> Extract decisions
                </Button>
              </div>
            </div>
          )}
          {phase.kind === 'saving' && (
            <div className="text-warning text-sm flex items-center gap-2" role="status"><Loader2 className="w-4 h-4 animate-spin" /> Saving…</div>
          )}
          {phase.kind === 'done' && (
            <div className="text-success text-sm flex items-center gap-2 flex-col" role="status">
              <div className="flex items-center gap-2"><CheckCircle2 className="w-4 h-4 flex-shrink-0" /> {phase.message}</div>
              {phase.link && <Link to={phase.link.to} className="text-accent hover:underline">{phase.link.label}</Link>}
              <Button variant="primary" onClick={reset} className="mt-3">Record another</Button>
            </div>
          )}
          {phase.kind === 'error' && (
            <div className="text-danger text-sm flex items-center gap-2 flex-col" role="alert">
              <div className="flex items-start gap-2"><AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" /> <span className="min-w-0 break-words">{phase.message}</span></div>
              <Button variant="default" onClick={reset} className="mt-3">Start over</Button>
            </div>
          )}
        </div>
      </div>

      <MeetingUploader projects={projects} defaultProjectId={projectId} />

      <div className="text-text-muted text-xs mt-6">
        <p>Requires a transcription provider: <code>SHINOBI_TRANSCRIPTION_PROVIDER</code> in <Link to="/settings" className="text-accent underline">Settings</Link> (or canonical <code>GROQ_API_KEY</code> / <code>OPENAI_API_KEY</code>).</p>
        <p className="mt-1">On a phone, add Shinobi to the Home Screen from the browser’s menu to open it like an app.</p>
      </div>
    </div>
  );
}

interface MeetingUploaderProps {
  projects: Project[];
  defaultProjectId: number | null;
}

function MeetingUploader({ projects, defaultProjectId }: MeetingUploaderProps) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [projectId, setProjectId] = useState<number | null>(defaultProjectId);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MeetingProcessResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { setProjectId(defaultProjectId); }, [defaultProjectId]);

  async function upload() {
    if (!file || projectId === null) {
      setErr('Pick an audio file and a project.');
      return;
    }
    setBusy(true);
    setErr(null);
    setResult(null);
    try {
      const opts: Parameters<typeof processMeetingFile>[0] = { file, project_id: projectId };
      if (title.trim()) opts.title = title.trim();
      const r = await processMeetingFile(opts);
      if (!r.ok) {
        setErr(r.error ?? 'The meeting was not processed.');
        return;
      }
      setResult(r);
    } catch (e) {
      setErr(`Could not process the meeting: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setFile(null);
    setTitle('');
    setResult(null);
    setErr(null);
  }

  return (
    <div className="bg-panel border border-border rounded-lg p-6 mt-6">
      <h2 className="text-sm text-text mb-2 flex items-center gap-2">
        <Users className="w-4 h-4 text-accent" /> Meeting capture (upload longer audio)
      </h2>
      <p className="text-text-muted text-xs mb-4">
        Upload a meeting recording (.mp3, .m4a, .wav or .webm; up to about 25 MB on the Groq free tier). It is transcribed,
        the transcript is saved as a note tagged <code>meeting</code>, and the decisions found in it wait as drafts on the project’s Drafts tab.
      </p>

      <label htmlFor="meeting-project" className={fieldLabel}>Project</label>
      <select
        id="meeting-project"
        value={projectId ?? ''}
        onChange={(e) => setProjectId(e.target.value ? Number(e.target.value) : null)}
        className={`${fieldInput} mb-3`}
      >
        <option value="">Pick a project…</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>{projectOptionLabel(p)}</option>
        ))}
      </select>

      <label htmlFor="meeting-title" className={fieldLabel}>Title (optional)</label>
      <input
        id="meeting-title"
        type="text"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="e.g. Standup 2026-05-24"
        className={`${fieldInput} placeholder:text-text-dim mb-3`}
      />

      <label htmlFor="meeting-file" className={fieldLabel}>Audio file</label>
      <input
        id="meeting-file"
        type="file"
        accept="audio/*,.mp3,.m4a,.wav,.webm,.ogg"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        className="block w-full text-sm text-text-muted file:mr-3 file:py-1.5 file:px-3 file:rounded file:border-0 file:bg-accent file:text-bg file:cursor-pointer mb-3"
      />
      {file && (
        <div className="text-text-subtle text-[11px] mb-3 break-words">
          {file.name} · {(file.size / 1024 / 1024).toFixed(2)} MB
          {file.size > 25 * 1024 * 1024 && (
            <span className="text-warning ml-2">Over 25 MB: Groq and OpenAI refuse files this large. Split it first, for example with ffmpeg.</span>
          )}
        </div>
      )}

      <div className="flex gap-2">
        <Button variant="primary" onClick={() => void upload()} disabled={busy || !file || projectId === null} className="flex items-center">
          {busy ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Upload className="w-4 h-4 mr-1" />}
          {busy ? 'Processing…' : 'Process meeting'}
        </Button>
        {(result || err) && (
          <Button variant="default" onClick={reset}>Start over</Button>
        )}
      </div>

      {err && (
        <div className="mt-4 px-3 py-2 rounded text-sm flex items-start gap-2 bg-danger/20 text-danger border border-danger/40" role="alert">
          <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" /> <span className="min-w-0 break-words">{err}</span>
        </div>
      )}
      {result && (
        <div className="mt-4 px-3 py-2 rounded text-sm bg-success/20 text-success border border-success/40" role="status">
          <div className="flex items-center gap-2 mb-2"><CheckCircle2 className="w-4 h-4" /> Meeting processed</div>
          <div className="text-xs text-text grid grid-cols-[8rem_minmax(0,1fr)] gap-y-1 [&>div]:break-words">
            <div className="text-text-muted">Title</div><div>{result.title}</div>
            <div className="text-text-muted">Transcript</div><div>{result.transcript_chars?.toLocaleString()} characters · {result.audio_duration_seconds?.toFixed(0) ?? '?'} s of audio · via {result.transcription_provider}: {result.transcription_model}</div>
            <div className="text-text-muted">Drafts extracted</div><div>{result.drafts_extracted ?? 0} via {result.extractor_provider}: {result.extractor_model}</div>
            <div className="text-text-muted">Note</div><div>#{result.note_id}</div>
          </div>
          {projectId !== null && (
            <Link to={`/projects/${projectId}/decision-drafts`} className="inline-block mt-2 text-accent hover:underline text-xs">
              Review the drafts →
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
