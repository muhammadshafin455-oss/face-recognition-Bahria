import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeftRight,
  Camera,
  CameraOff,
  Eye,
  Hand,
  Pause,
  Play,
  PlugZap,
  RefreshCw,
  ScanFace,
  Square,
  UserCheck,
} from "lucide-react";
import { ApiError, errorMessage } from "@/api/client";
import { api, qk } from "@/api/endpoints";
import type { FrameResultOut, LivenessMode, SessionCounts, SessionDetailOut, TrackOut } from "@/api/types";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, Dialog } from "@/components/ui/Dialog";
import { Card, Field, PageHeader, Select, Textarea } from "@/components/ui/Layout";
import { Banner, EmptyState, ErrorState, Skeleton } from "@/components/ui/States";
import { StatusChip, statusSpec } from "@/components/ui/StatusChip";
import { useToast } from "@/components/ui/Toast";
import { fmtElapsed, fmtNum, fmtTime, humanize } from "@/lib/format";
import { useCamera } from "@/lib/useCamera";

const BASE_INTERVAL_MS = 250; // ~4 fps
const CHALLENGE_INTERVAL_MS = 100; // ~10 fps while a challenge is active so blinks aren't missed
const STALE_OVERLAY_MS = 1500;

const LIVENESS_LABEL: Record<LivenessMode, string> = {
  NONE: "None (evaluation only — never auto-marks)",
  ACTIVE: "Active challenge only",
  PASSIVE: "Passive texture only",
  HYBRID: "Hybrid (passive → challenge if uncertain)",
  STRICT: "Strict (both required for everyone)",
};

const TRACK_COLOR: Record<string, string> = {
  success: "rgb(74 222 128)",
  warning: "rgb(251 191 36)",
  danger: "rgb(251 113 133)",
  info: "rgb(96 165 250)",
  neutral: "rgb(180 180 190)",
  brand: "rgb(253 164 175)",
};

const CHALLENGE_TEXT: Record<string, string> = {
  BLINK: "Blink slowly",
  TURN_LEFT: "Turn your head to your left, then back",
  TURN_RIGHT: "Turn your head to your right, then back",
};

/** Only VERIFIED / ALREADY_MARKED tracks may display a name (PRD §5.6). */
export function trackLabel(t: TrackOut): string {
  const spec = statusSpec(t.status);
  const base = spec.label ?? humanize(t.status);
  if ((t.status === "VERIFIED" || t.status === "ALREADY_MARKED") && t.label) return `${base}: ${t.label}`;
  return base;
}

function drawOverlay(canvas: HTMLCanvasElement, video: HTMLVideoElement, tracks: TrackOut[], mirrored: boolean) {
  const rect = video.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Map normalized frame coordinates to the displayed (object-contain) video area.
  const vw = video.videoWidth || 16;
  const vh = video.videoHeight || 9;
  const scale = Math.min(w / vw, h / vh);
  const dw = vw * scale;
  const dh = vh * scale;
  const ox = (w - dw) / 2;
  const oy = (h - dh) / 2;

  ctx.font = '600 12px Manrope, ui-sans-serif, system-ui';
  ctx.textBaseline = "top";
  for (const t of tracks) {
    const nx = mirrored ? 1 - t.box.x - t.box.width : t.box.x;
    const x = ox + nx * dw;
    const y = oy + t.box.y * dh;
    const bw = t.box.width * dw;
    const bh = t.box.height * dh;
    const color = TRACK_COLOR[statusSpec(t.status).tone] ?? TRACK_COLOR.neutral!;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    // Thin corner brackets rather than full boxes (precision-instrument look).
    const c = Math.min(18, bw / 4, bh / 4);
    ctx.beginPath();
    ctx.moveTo(x, y + c); ctx.lineTo(x, y); ctx.lineTo(x + c, y);
    ctx.moveTo(x + bw - c, y); ctx.lineTo(x + bw, y); ctx.lineTo(x + bw, y + c);
    ctx.moveTo(x + bw, y + bh - c); ctx.lineTo(x + bw, y + bh); ctx.lineTo(x + bw - c, y + bh);
    ctx.moveTo(x + c, y + bh); ctx.lineTo(x, y + bh); ctx.lineTo(x, y + bh - c);
    ctx.stroke();
    ctx.globalAlpha = 0.35;
    ctx.strokeRect(x, y, bw, bh);
    ctx.globalAlpha = 1;

    const lines = [trackLabel(t)];
    if (t.message) lines.push(t.message);
    const pad = 5;
    const lh = 16;
    const tw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + pad * 2;
    const th = lines.length * lh + pad;
    let ly = y + bh + 4;
    if (ly + th > h) ly = Math.max(0, y - th - 4);
    const lx = Math.min(Math.max(0, x), w - tw);
    ctx.fillStyle = "rgba(9, 9, 11, 0.85)";
    ctx.fillRect(lx, ly, tw, th);
    ctx.fillStyle = color;
    ctx.fillRect(lx, ly, 2, th);
    lines.forEach((l, i) => {
      ctx.fillStyle = i === 0 ? color : "rgb(250 250 250)";
      ctx.font = i === 0 ? '600 12px Manrope, ui-sans-serif, system-ui' : '500 12px Manrope, ui-sans-serif, system-ui';
      ctx.fillText(l, lx + pad + 2, ly + pad / 2 + i * lh + 1);
    });
  }
}

// ------------------------------------------------------------------ setup
function SetupPanel({ onStarted, presetCourse }: { onStarted: (id: string) => void; presetCourse: string }) {
  const toast = useToast();
  const engine = useQuery({ queryKey: qk.engine, queryFn: api.engine.status, refetchInterval: 15_000 });
  const settings = useQuery({ queryKey: qk.settings, queryFn: api.settings.get });
  const courses = useQuery({ queryKey: qk.courses(false), queryFn: () => api.courses.list(false) });
  const [courseId, setCourseId] = useState(presetCourse);
  const [mode, setMode] = useState<LivenessMode | "">("");
  const course = useQuery({ queryKey: qk.course(courseId), queryFn: () => api.courses.get(courseId), enabled: !!courseId });
  const modes = engine.data?.availableLivenessModes ?? [];
  const effectiveMode: LivenessMode | "" = mode || (settings.data && modes.includes(settings.data.defaultLivenessMode) ? settings.data.defaultLivenessMode : modes.find((m) => m !== "NONE") ?? "");

  const start = useMutation({
    mutationFn: () => api.sessions.start({ courseId, livenessMode: effectiveMode as LivenessMode }),
    onSuccess: (s) => {
      toast.success("Session started", `${s.course.code}: roster of ${s.counts.roster} frozen.`);
      onStarted(s.id);
    },
    onError: (e) => toast.error("Could not start session", errorMessage(e)),
  });

  const roster = course.data?.roster ?? [];
  const eligible = roster.filter((r) => r.consent === "ACTIVE" && r.biometricStatus === "ENROLLED").length;
  const existing = course.data?.activeSessionId;
  const cfg = engine.data?.activeConfig as { validated?: boolean } | null | undefined;

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
      <Card className="xl:col-span-8" title="Before you start">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Course" htmlFor="live-course" required>
            <Select id="live-course" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
              <option value="">Select a course…</option>
              {courses.data?.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
            </Select>
          </Field>
          <Field label="Liveness configuration" htmlFor="live-mode" required hint="Only modes whose models are ready are listed.">
            <Select id="live-mode" value={effectiveMode} onChange={(e) => setMode(e.target.value as LivenessMode)} disabled={modes.length === 0}>
              {modes.length === 0 && <option value="">No liveness mode available</option>}
              {modes.map((m) => <option key={m} value={m}>{LIVENESS_LABEL[m] ?? m}</option>)}
            </Select>
          </Field>
        </div>
        {effectiveMode === "NONE" && (
          <Banner tone="warning" className="mt-4">With liveness set to None, decisions are logged for evaluation only and <strong>never</strong> create attendance automatically.</Banner>
        )}

        {courseId && (
          <div className="mt-5 grid grid-cols-3 gap-3">
            {[
              { l: "On roster", v: roster.length },
              { l: "Eligible for AI", v: eligible, hint: "consent + template" },
              { l: "Manual only", v: roster.length - eligible },
            ].map((k) => (
              <div key={k.l} className="rounded-control border border-border p-3">
                <p className="text-xs text-text-muted">{k.l}</p>
                <p className="mt-1 font-mono text-xl tabular">{course.isLoading ? "…" : k.v}</p>
              </div>
            ))}
          </div>
        )}
        {courseId && course.data && roster.length === 0 && <Banner tone="danger" className="mt-4">This course has an empty roster. Add students before starting attendance.</Banner>}
        {courseId && course.data && roster.length > 0 && eligible === 0 && (
          <Banner tone="warning" className="mt-4">No rostered student has both consent and a face template. Automatic marking will not occur; use manual attendance.</Banner>
        )}
        {existing && <Banner tone="info" className="mt-4">This course already has an active session. <button className="font-semibold underline" onClick={() => onStarted(existing)}>Open it</button>.</Banner>}

        <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
          <p className="mr-auto text-xs text-text-muted">Starting freezes the roster snapshot. The camera only turns on when you press Start camera.</p>
          <Button
            variant="primary"
            icon={<ScanFace className="h-4 w-4" aria-hidden />}
            disabled={!courseId || !effectiveMode || roster.length === 0 || !!existing}
            loading={start.isPending}
            onClick={() => start.mutate()}
          >
            Start session
          </Button>
        </div>
      </Card>
      <Card className="xl:col-span-4" title="Engine status">
        {engine.isError ? (
          <ErrorState error={engine.error} onRetry={() => engine.refetch()} />
        ) : !engine.data ? (
          <Skeleton className="h-40" />
        ) : (
          <>
            {cfg && cfg.validated === false && (
              <Banner tone="warning" className="mb-4" icon={<AlertTriangle className="h-4 w-4" aria-hidden />}>Using unvalidated default thresholds — development only</Banner>
            )}
            <ul className="space-y-3">
              {engine.data.components.map((c) => (
                <li key={c.name} className="flex items-start justify-between gap-3">
                  <div className="min-w-0"><p className="text-sm font-semibold">{c.name}</p><p className="text-xs text-text-muted">{c.detail}</p></div>
                  <StatusChip status={c.ready ? "READY" : "NOT_READY"} />
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ manual attendance
function ManualDialog({ session, open, onClose }: { session: SessionDetailOut; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [studentId, setStudentId] = useState("");
  const [reason, setReason] = useState("Verified in person by teacher");
  const candidates = session.attendance.filter((a) => a.status !== "PRESENT");
  const row = session.attendance.find((a) => a.studentId === studentId);
  const mut = useMutation({
    mutationFn: () => api.sessions.mark(session.id, studentId, { status: "PRESENT", reason: reason.trim(), expectedVersion: row?.version ?? null }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: qk.session(session.id) });
      toast.success("Marked present manually", r.name);
      setStudentId("");
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) {
        qc.invalidateQueries({ queryKey: qk.session(session.id) });
        toast.error("Record changed", "Someone else updated this record. The list has been refreshed — try again.");
      } else toast.error("Could not mark attendance", errorMessage(e));
    },
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Manual attendance"
      description="For students without consent/enrollment, those who cannot complete a challenge, or when the camera is unavailable."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!studentId || reason.trim().length < 3} loading={mut.isPending} onClick={() => mut.mutate()}>Mark present</Button></>}
    >
      <div className="space-y-4">
        <Field label="Student" htmlFor="m-student" required>
          <Select id="m-student" value={studentId} onChange={(e) => setStudentId(e.target.value)}>
            <option value="">Select from roster…</option>
            {candidates.map((a) => <option key={a.studentId} value={a.studentId}>{a.name} ({a.rollNumber})</option>)}
          </Select>
        </Field>
        <Field label="Reason" htmlFor="m-reason" required hint="Recorded in the audit trail.">
          <Textarea id="m-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ running session
function RunningSession({ sessionId }: { sessionId: string }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const cam = useCamera();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [deviceId, setDeviceId] = useState(() => {
    try {
      return localStorage.getItem("sa.cameraPreference") ?? "";
    } catch {
      return "";
    }
  });
  const [result, setResult] = useState<FrameResultOut | null>(null);
  const [lastAt, setLastAt] = useState(0);
  const [loopError, setLoopError] = useState<ApiError | null>(null);
  const [engineDown, setEngineDown] = useState(false);
  const [paused, setPaused] = useState(false);
  const [manual, setManual] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [announcement, setAnnouncement] = useState("");
  const lastAnnounced = useRef<Map<string, string>>(new Map());
  const seq = useRef(0);
  const inFlight = useRef(false);
  const challengeActive = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const loopErrorRef = useRef<ApiError | null>(null);
  loopErrorRef.current = loopError;

  const session = useQuery({ queryKey: qk.session(sessionId), queryFn: () => api.sessions.get(sessionId), refetchInterval: 5000 });
  const decisions = useQuery({ queryKey: qk.decisions(sessionId), queryFn: () => api.sessions.decisions(sessionId, 30), refetchInterval: 2000, enabled: session.data?.status === "ACTIVE" });
  const engine = useQuery({ queryKey: qk.engine, queryFn: api.engine.status, refetchInterval: engineDown ? 5000 : 30_000 });
  const s = session.data;
  const active = s?.status === "ACTIVE";
  const cfg = engine.data?.activeConfig as { validated?: boolean } | null | undefined;

  useEffect(() => {
    if (s) setPaused(s.paused);
  }, [s?.paused]);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (engine.data?.ready && engineDown) {
      setEngineDown(false);
      setLoopError(null);
    }
  }, [engine.data?.ready, engineDown]);

  // Announce meaningful per-track changes for screen readers (aria-live).
  const announce = useCallback((r: FrameResultOut) => {
    const parts: string[] = [];
    const seen = new Set<string>();
    for (const t of r.tracks) {
      seen.add(t.trackId);
      const key = `${t.status}|${t.message ?? ""}|${t.challenge?.action ?? ""}`;
      if (lastAnnounced.current.get(t.trackId) !== key) {
        lastAnnounced.current.set(t.trackId, key);
        if (t.status === "DETECTING") continue;
        parts.push([trackLabel(t), t.message].filter(Boolean).join(". "));
      }
    }
    for (const k of Array.from(lastAnnounced.current.keys())) if (!seen.has(k)) lastAnnounced.current.delete(k);
    if (parts.length) setAnnouncement(parts.join(". "));
  }, []);

  // Frame loop: one request in flight at most; 4 fps normally, 10 fps during challenges.
  useEffect(() => {
    if (!active || paused || engineDown || cam.state !== "live") return;
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      if (cancelled) return;
      const started = performance.now();
      if (!inFlight.current) {
        const blob = await cam.capture(960, 0.8);
        if (blob && !cancelled) {
          inFlight.current = true;
          const ctrl = new AbortController();
          abortRef.current = ctrl;
          const sequence = ++seq.current;
          try {
            const r = await api.sessions.frame(sessionId, blob, sequence, new Date().toISOString(), ctrl.signal);
            if (!cancelled) {
              setLoopError(null);
              if (r.processed) {
                setResult(r);
                setLastAt(Date.now());
                challengeActive.current = r.tracks.some((t) => t.status === "CHALLENGE");
                announce(r);
              } else if (r.droppedReason === "PAUSED") {
                setPaused(true);
              }
              // other droppedReason values (BUSY/STALE/OUT_OF_ORDER/RATE_LIMITED) are normal backpressure.
              if (!r.processed && r.counts) setResult((prev) => (prev ? { ...prev, counts: r.counts } : prev));
            }
          } catch (e) {
            if (!cancelled && !(e instanceof DOMException && e.name === "AbortError")) {
              const err = e instanceof ApiError ? e : new ApiError(0, "NETWORK_ERROR", errorMessage(e));
              setLoopError(err);
              if (err.code === "ENGINE_NOT_READY") setEngineDown(true);
              if (err.code === "SESSION_CLOSED" || (err.status === 409 && /closed/i.test(err.message))) {
                qc.invalidateQueries({ queryKey: qk.session(sessionId) });
                cancelled = true;
              }
            }
          } finally {
            inFlight.current = false;
          }
        }
      }
      if (cancelled) return;
      const interval = challengeActive.current ? CHALLENGE_INTERVAL_MS : BASE_INTERVAL_MS;
      const backoff = loopErrorRef.current ? 2000 : 0;
      timer = window.setTimeout(tick, Math.max(0, interval - (performance.now() - started)) + backoff);
    };
    timer = window.setTimeout(tick, 0);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      abortRef.current?.abort();
      inFlight.current = false;
    };
  }, [active, paused, engineDown, cam.state, cam.capture, sessionId, announce, qc]);

  // Overlay rendering; drop stale boxes so we never show an outdated decision.
  const stale = !result || now - lastAt > STALE_OVERLAY_MS;
  useEffect(() => {
    const canvas = canvasRef.current;
    const video = cam.videoRef.current;
    if (!canvas || !video) return;
    drawOverlay(canvas, video, stale || paused || cam.state !== "live" ? [] : result?.tracks ?? [], true);
  }, [result, stale, paused, cam.state, cam.videoRef]);

  useEffect(() => {
    const onResize = () => {
      const canvas = canvasRef.current;
      const video = cam.videoRef.current;
      if (canvas && video) drawOverlay(canvas, video, result?.tracks ?? [], true);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [result, cam.videoRef]);

  const pauseMut = useMutation({
    mutationFn: () => (paused ? api.sessions.resume(sessionId) : api.sessions.pause(sessionId)),
    onSuccess: (r) => {
      setPaused(r.paused);
      qc.setQueryData(qk.session(sessionId), (old: SessionDetailOut | undefined) => (old ? { ...old, paused: r.paused } : old));
    },
    onError: (e) => toast.error("Could not change processing state", errorMessage(e)),
  });

  const closeMut = useMutation({
    mutationFn: () => api.sessions.close(sessionId),
    onSuccess: (r) => {
      cam.stop();
      qc.invalidateQueries({ queryKey: ["sessions"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("Session closed", `${r.markedAbsent} marked absent${r.unresolvedReviews ? ` · ${r.unresolvedReviews} reviews still pending` : ""}.`);
      nav(`/sessions/${sessionId}`);
    },
    onError: (e) => toast.error("Could not close session", errorMessage(e)),
  });

  if (session.isError) return <div className="card"><ErrorState error={session.error} onRetry={() => session.refetch()} /></div>;
  if (!s) return <Skeleton className="h-[480px] rounded-card" />;

  if (!active) {
    return (
      <div className="card">
        <EmptyState title="This session is closed" body="Automatic marking is disabled after close. Corrections can still be made from the session detail page." action={<Button variant="primary" onClick={() => nav(`/sessions/${sessionId}`)}>Open session details</Button>} />
      </div>
    );
  }

  const counts: SessionCounts = result?.counts ?? s.counts;
  const challengeTrack = !stale ? result?.tracks.find((t) => t.status === "CHALLENGE" && t.challenge) : undefined;
  const msLeft = challengeTrack?.challenge ? new Date(challengeTrack.challenge.expiresAt).getTime() - now : 0;

  return (
    <>
      <PageHeader
        eyebrow={<span className="font-mono">{s.course.code}</span>}
        title={s.course.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <StatusChip status={paused ? "PAUSED" : "ACTIVE"} label={paused ? "Processing paused" : "Session active"} />
            <span className="font-mono tabular text-text-secondary" aria-label="Elapsed time">{fmtElapsed(s.startedAt, now)}</span>
            <span className="text-text-muted">· Liveness: {LIVENESS_LABEL[s.livenessMode] ?? s.livenessMode}</span>
          </span>
        }
        actions={<Button variant="danger" icon={<Square className="h-4 w-4" aria-hidden />} onClick={() => setConfirmEnd(true)}>End session</Button>}
      />

      {cfg && cfg.validated === false && (
        <Banner tone="warning" className="mb-4" icon={<AlertTriangle className="h-4 w-4" aria-hidden />}>Using unvalidated default thresholds — development only</Banner>
      )}
      {(engineDown || (engine.data && !engine.data.ready)) && (
        <Banner tone="danger" className="mb-4" icon={<PlugZap className="h-4 w-4" aria-hidden />}>
          <strong>Local AI engine unavailable.</strong> No automatic attendance will be recorded. {engine.data?.components.filter((c) => !c.ready).map((c) => `${c.name}: ${c.detail}`).join(" · ")} Manual attendance remains available.
        </Banner>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <section className="min-w-0 xl:col-span-8" aria-label="Camera">
          <div className="card overflow-hidden">
            <div className="relative aspect-video w-full bg-black">
              <video ref={cam.videoRef} className="h-full w-full -scale-x-100 object-contain" playsInline muted aria-label="Live camera feed" />
              <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden />
              {cam.state !== "live" && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
                  <CameraOff className="h-8 w-8 text-text-muted" aria-hidden />
                  <p className="max-w-md text-sm text-text-secondary">{cam.error ?? (cam.state === "starting" ? "Starting camera…" : "Camera is off. Nothing is captured until you start it.")}</p>
                </div>
              )}
              {paused && cam.state === "live" && (
                <div className="absolute inset-x-0 top-0 flex justify-center p-3">
                  <span className="rounded-full border border-warning/40 bg-black/80 px-3 py-1 text-xs font-semibold text-warning">Processing paused — no frames are sent</span>
                </div>
              )}
              {challengeTrack?.challenge && (
                <div className="absolute inset-x-0 top-0 flex justify-center p-3">
                  <div className="flex items-center gap-3 rounded-card border border-brand/50 bg-black/85 px-4 py-2.5 shadow-xl">
                    {challengeTrack.challenge.action === "BLINK" ? <Eye className="h-5 w-5 text-brand-text" aria-hidden /> : challengeTrack.challenge.action.startsWith("TURN") ? <ArrowLeftRight className="h-5 w-5 text-brand-text" aria-hidden /> : <Hand className="h-5 w-5 text-brand-text" aria-hidden />}
                    <div>
                      <p className="text-sm font-semibold">{challengeTrack.message ?? CHALLENGE_TEXT[challengeTrack.challenge.action] ?? humanize(challengeTrack.challenge.action)}</p>
                      <p className="font-mono text-xs text-text-muted">{Math.max(0, msLeft / 1000).toFixed(1)}s remaining</p>
                    </div>
                  </div>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-border p-3">
              <label className="min-w-[180px] flex-1 sm:max-w-xs">
                <span className="sr-only">Camera</span>
                <Select value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                  <option value="">Default camera</option>
                  {cam.devices.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}
                </Select>
              </label>
              {cam.state === "live" ? (
                <Button icon={<CameraOff className="h-4 w-4" aria-hidden />} onClick={cam.stop}>Stop camera</Button>
              ) : (
                <Button variant="primary" icon={cam.state === "idle" ? <Camera className="h-4 w-4" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />} loading={cam.state === "starting"} onClick={() => cam.start(deviceId || undefined)}>
                  {cam.state === "idle" ? "Start camera" : "Retry camera"}
                </Button>
              )}
              <Button icon={paused ? <Play className="h-4 w-4" aria-hidden /> : <Pause className="h-4 w-4" aria-hidden />} loading={pauseMut.isPending} onClick={() => pauseMut.mutate()}>
                {paused ? "Resume" : "Pause"}
              </Button>
              <Button icon={<UserCheck className="h-4 w-4" aria-hidden />} onClick={() => setManual(true)}>Manual attendance</Button>
              <span className="ml-auto font-mono text-xs text-text-muted">
                {result?.latencyMs != null ? `${result.latencyMs.toFixed(0)} ms/frame` : ""}
              </span>
            </div>
            {loopError && !engineDown && (
              <div className="border-t border-border p-3">
                <Banner tone="danger">
                  {loopError.isNetwork ? "Lost connection to the local server — retrying. " : `${loopError.message} `}
                  No attendance is recorded while this persists.
                </Banner>
              </div>
            )}
          </div>
          <div className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</div>
        </section>

        <aside className="space-y-6 xl:col-span-4" aria-label="Session progress">
          <Card title="Roster snapshot" description="Counts use the roster frozen at session start">
            <div className="grid grid-cols-3 gap-3">
              <div><p className="text-xs text-text-muted">Present</p><p className="font-mono text-2xl text-success tabular">{counts.present}</p></div>
              <div><p className="text-xs text-text-muted">Unmarked</p><p className="font-mono text-2xl tabular">{counts.unmarked}</p></div>
              <div><p className="text-xs text-text-muted">Pending review</p><p className="font-mono text-2xl text-warning tabular">{counts.pendingReviews}</p></div>
            </div>
            <div className="mt-4 h-2 overflow-hidden rounded-full bg-surface-raised" role="progressbar" aria-label="Present of roster" aria-valuemin={0} aria-valuemax={counts.roster} aria-valuenow={counts.present}>
              <div className="h-full bg-success transition-all" style={{ width: `${counts.roster ? (counts.present / counts.roster) * 100 : 0}%` }} />
            </div>
            <p className="mt-1.5 font-mono text-xs text-text-muted">{counts.present} of {counts.roster} on roster</p>
          </Card>
          <Card title="Recent decisions" bodyClassName="p-0">
            {!decisions.data ? (
              <div className="p-5"><Skeleton className="h-32" /></div>
            ) : decisions.data.length === 0 ? (
              <EmptyState title="No decisions yet" body="Decisions appear as faces are processed." />
            ) : (
              <ul className="max-h-[420px] divide-y divide-border/60 overflow-y-auto" aria-label="Decision feed">
                {decisions.data.map((d) => (
                  <li key={d.id} className="px-4 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <StatusChip status={d.outcome} />
                      <span className="font-mono text-[11px] text-text-muted">{fmtTime(d.createdAt)}</span>
                    </div>
                    <p className="mt-1 truncate text-[13px] text-text-secondary">
                      {(d.outcome === "VERIFIED" || d.outcome === "ALREADY_MARKED") && d.studentName ? <span className="font-semibold text-text">{d.studentName} · </span> : null}
                      {humanize(d.reasonCode)}
                      {d.score != null && <span className="font-mono text-text-muted"> · similarity score {fmtNum(d.score, 3)}</span>}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </aside>
      </div>

      <ManualDialog session={s} open={manual} onClose={() => setManual(false)} />
      <ConfirmDialog
        open={confirmEnd}
        onClose={() => setConfirmEnd(false)}
        onConfirm={() => closeMut.mutate()}
        loading={closeMut.isPending}
        title="End this session?"
        confirmLabel="End session"
        body={
          <div className="space-y-2">
            <p>The camera stops and automatic marking is disabled.</p>
            <ul className="space-y-1 font-mono text-xs">
              <li>Present: {counts.present}</li>
              <li>Will be marked absent: {counts.unmarked}</li>
              <li>Pending reviews: {counts.pendingReviews}</li>
            </ul>
            {counts.pendingReviews > 0 && <p className="text-warning">{counts.pendingReviews} review item(s) remain unresolved. You can still resolve them after closing; corrections are audited.</p>}
          </div>
        }
      />
    </>
  );
}

export default function LiveAttendancePage() {
  const [params, setParams] = useSearchParams();
  const sessionId = params.get("session");
  const presetCourse = params.get("course") ?? "";
  const key = useMemo(() => sessionId ?? "setup", [sessionId]);
  return (
    <div key={key}>
      {sessionId ? (
        <RunningSession sessionId={sessionId} />
      ) : (
        <>
          <PageHeader title="Live attendance" subtitle="Choose a course and liveness configuration, then start the camera explicitly." />
          <SetupPanel presetCourse={presetCourse} onStarted={(id) => setParams({ session: id })} />
        </>
      )}
    </div>
  );
}

