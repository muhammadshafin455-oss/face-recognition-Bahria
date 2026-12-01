import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, Check, CheckCircle2, Lightbulb, RefreshCw, RotateCcw, ScanFace, ShieldCheck, X } from "lucide-react";
import { ApiError, errorMessage } from "@/api/client";
import { api, qk } from "@/api/endpoints";
import type { EnrollmentStartOut, FrameQualityOut } from "@/api/types";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { Card, PageHeader } from "@/components/ui/Layout";
import { Banner, ErrorState, SkeletonRows } from "@/components/ui/States";
import { useToast } from "@/components/ui/Toast";
import { cx, fmtDate, humanize } from "@/lib/format";
import { useCamera } from "@/lib/useCamera";

const STEPS = ["Consent & purpose", "Camera setup", "Capture images", "Review & confirm"] as const;

const GUIDANCE = [
  "Look straight at the camera",
  "Turn slightly to your left",
  "Turn slightly to your right",
  "Tilt your chin up a little",
  "Tilt your chin down a little",
  "Smile",
  "Neutral expression",
  "Move a little closer",
  "Move a little further back",
  "Change lighting angle (step aside from window/lamp)",
];

interface Attempt {
  ok: boolean;
  reason: string | null;
}

export default function EnrollmentWizardPage() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const student = useQuery({ queryKey: qk.student(id), queryFn: () => api.students.get(id) });
  const engine = useQuery({ queryKey: qk.engine, queryFn: api.engine.status });
  const cam = useCamera();

  const [step, setStep] = useState(0);
  const [ack, setAck] = useState(false);
  const [deviceId, setDeviceId] = useState("");
  const [session, setSession] = useState<EnrollmentStartOut | null>(null);
  const [last, setLast] = useState<FrameQualityOut | null>(null);
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<unknown>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const sessionRef = useRef<EnrollmentStartOut | null>(null);
  const completedRef = useRef(false);
  sessionRef.current = session;

  // Cancel the temporary enrollment session (clears server-side frames) on unmount unless completed.
  useEffect(
    () => () => {
      const s = sessionRef.current;
      if (s && !completedRef.current) void api.enrollments.cancel(s.enrollmentId).catch(() => undefined);
    },
    [],
  );

  if (student.isError) return <div className="card"><ErrorState error={student.error} onRetry={() => student.refetch()} /></div>;
  if (!student.data) return <SkeletonRows rows={6} />;
  const s = student.data;
  const consent = s.consents.find((c) => !c.withdrawnAt);
  const accepted = last?.acceptedCount ?? 0;
  const required = last?.requiredCount ?? session?.requiredImages ?? 10;

  async function beginCapture() {
    setStartError(null);
    try {
      const res = await api.students.startEnrollment(id);
      setSession(res);
      setStep(2);
    } catch (e) {
      setStartError(e);
    }
  }

  async function captureOne() {
    if (!session || capturing) return;
    setCapturing(true);
    try {
      const blob = await cam.capture(1280, 0.9);
      if (!blob) {
        toast.error("No frame available", "Wait for the camera preview to appear.");
        return;
      }
      const r = await api.enrollments.frame(session.enrollmentId, blob);
      setLast(r);
      setAttempts((a) => [...a, { ok: r.accepted, reason: r.reason }]);
    } catch (e) {
      toast.error("Frame could not be processed", errorMessage(e));
    } finally {
      setCapturing(false);
    }
  }

  async function complete() {
    if (!session) return;
    setBusy(true);
    try {
      const r = await api.enrollments.complete(session.enrollmentId);
      completedRef.current = true;
      cam.stop();
      qc.invalidateQueries({ queryKey: qk.student(id) });
      qc.invalidateQueries({ queryKey: ["students"] });
      toast.success("Enrollment complete", `Encrypted template stored from ${r.imageCount} images${r.replacedPrevious ? "; previous template replaced" : ""}.`);
      nav(`/students/${id}`);
    } catch (e) {
      toast.error("Enrollment failed", errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    const sess = session;
    cam.stop();
    if (sess) await api.enrollments.cancel(sess.enrollmentId).catch(() => undefined);
    completedRef.current = true; // already cancelled
    nav(`/students/${id}`);
  }

  const nextGuidance = GUIDANCE[accepted % GUIDANCE.length];

  return (
    <>
      <PageHeader
        eyebrow="Biometric enrollment"
        title={s.name}
        subtitle={<span className="font-mono">{s.rollNumber}</span>}
        actions={<Button variant="ghost" icon={<X className="h-4 w-4" aria-hidden />} onClick={() => (session ? setConfirmCancel(true) : cancel())}>Cancel</Button>}
      />

      <ol className="mb-6 grid grid-cols-2 gap-2 md:grid-cols-4" aria-label="Enrollment steps">
        {STEPS.map((label, i) => (
          <li
            key={label}
            aria-current={i === step ? "step" : undefined}
            className={cx("flex items-center gap-2.5 rounded-control border px-3 py-2.5 text-sm", i === step ? "border-brand/50 bg-brand-soft text-text" : i < step ? "border-border text-text-secondary" : "border-border text-text-muted")}
          >
            <span className={cx("flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-xs", i < step ? "bg-success/15 text-success" : i === step ? "bg-brand text-white" : "bg-surface-raised")}>
              {i < step ? <Check className="h-3.5 w-3.5" aria-hidden /> : i + 1}
            </span>
            <span className="truncate font-semibold">{label}</span>
          </li>
        ))}
      </ol>

      {!consent && (
        <Banner tone="danger" className="mb-6">
          <strong>No active written consent.</strong> Enrollment is blocked. Record consent on the student's profile first.
        </Banner>
      )}
      {engine.data && !engine.data.ready && (
        <Banner tone="warning" className="mb-6">
          <strong>Local AI engine is not ready.</strong> {engine.data.components.filter((c) => !c.ready).map((c) => `${c.name}: ${c.detail}`).join(" · ")}
        </Banner>
      )}

      {step === 0 && (
        <Card title="Confirm consent, purpose and retention">
          <div className="space-y-4 text-sm text-text-secondary">
            <p>
              <strong className="text-text">Purpose.</strong> Images are used only to create a face template for attendance in this student's enrolled courses.
            </p>
            <p>
              <strong className="text-text">What is stored.</strong> Captured frames are processed in memory on this laptop and discarded. Only an encrypted numeric template is stored — never photos or video.
            </p>
            <p>
              <strong className="text-text">Retention.</strong> {consent ? <>Until <span className="font-mono text-text">{fmtDate(consent.retentionUntil)}</span> (consent <span className="font-mono">{consent.consentReference}</span>, policy {consent.policyVersion}).</> : "No consent on file."} The student may withdraw at any time without penalty and use manual attendance instead.
            </p>
            <label className="flex items-start gap-2.5 rounded-control border border-border p-3">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[rgb(225_29_72)]" checked={ack} onChange={(e) => setAck(e.target.checked)} disabled={!consent} />
              <span>I have verified the student's identity in person and confirmed they understand and agree to the above.</span>
            </label>
          </div>
          <div className="mt-5 flex justify-end">
            <Button variant="primary" disabled={!ack || !consent} onClick={() => setStep(1)}>Continue</Button>
          </div>
        </Card>
      )}

      {step >= 1 && step <= 2 && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          <Card className="xl:col-span-8" bodyClassName="p-0">
            <div className="relative aspect-video w-full overflow-hidden rounded-card bg-black">
              <video ref={cam.videoRef} className="h-full w-full -scale-x-100 object-cover" playsInline muted aria-label="Camera preview" />
              {cam.state !== "live" && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
                  <Camera className="h-8 w-8 text-text-muted" aria-hidden />
                  <p className="max-w-sm text-sm text-text-secondary">
                    {cam.error ?? (cam.state === "starting" ? "Starting camera…" : "Camera is off. Start it when the student is ready.")}
                  </p>
                </div>
              )}
              {cam.state === "live" && (
                <div className="pointer-events-none absolute inset-[18%_30%] rounded-[40%] border-2 border-dashed border-white/40" aria-hidden />
              )}
            </div>
          </Card>
          <div className="space-y-6 xl:col-span-4">
            {step === 1 && (
              <Card title="Camera setup">
                <ul className="mb-4 space-y-2 text-sm text-text-secondary">
                  <li className="flex gap-2"><Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />Even, front-facing light; avoid strong backlight.</li>
                  <li className="flex gap-2"><ScanFace className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden />Exactly one face in frame, filling the oval.</li>
                  <li className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />Remove sunglasses/masks; regular glasses are fine.</li>
                </ul>
                <label className="mb-3 block">
                  <span className="label">Camera</span>
                  <select className="input" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                    <option value="">Default camera</option>
                    {cam.devices.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}
                  </select>
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button icon={cam.state === "live" ? <RefreshCw className="h-4 w-4" aria-hidden /> : <Camera className="h-4 w-4" aria-hidden />} onClick={() => cam.start(deviceId || undefined)} loading={cam.state === "starting"}>
                    {cam.state === "live" ? "Restart camera" : "Start camera"}
                  </Button>
                  <Button variant="primary" disabled={cam.state !== "live" || !engine.data?.ready} onClick={beginCapture}>Begin capture</Button>
                </div>
                {startError != null && (
                  <Banner tone="danger" className="mt-4">
                    {startError instanceof ApiError && startError.code === "ENGINE_NOT_READY" ? "The local AI engine is not ready: " : ""}
                    {errorMessage(startError)}
                  </Banner>
                )}
              </Card>
            )}
            {step === 2 && (
              <Card title="Capture images" description={`Collect at least ${required} accepted images with varied pose, expression and lighting.`}>
                <div className="mb-4">
                  <div className="mb-1.5 flex items-baseline justify-between">
                    <span className="text-sm text-text-secondary">Accepted</span>
                    <span className="font-mono text-2xl tabular" aria-live="polite">{accepted}<span className="text-base text-text-muted">/{required}</span></span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-surface-raised" role="progressbar" aria-valuemin={0} aria-valuemax={required} aria-valuenow={accepted} aria-label="Accepted images">
                    <div className="h-full bg-success transition-all" style={{ width: `${Math.min(100, (accepted / required) * 100)}%` }} />
                  </div>
                </div>
                <p className="mb-4 rounded-control border border-border bg-canvas px-3 py-2 text-sm">
                  <span className="text-text-muted">Next pose: </span>
                  <span className="font-semibold">{nextGuidance}</span>
                </p>
                <div aria-live="polite" className="mb-4 min-h-[44px]">
                  {last && (
                    last.accepted ? (
                      <p className="flex items-center gap-2 text-sm text-success"><CheckCircle2 className="h-4 w-4" aria-hidden />Image accepted.</p>
                    ) : (
                      <p className="flex items-center gap-2 text-sm text-warning"><RotateCcw className="h-4 w-4" aria-hidden />Retake: {humanize(last.reason)}</p>
                    )
                  )}
                  {last?.quality && (
                    <p className="mt-1 font-mono text-[11px] text-text-muted">
                      {Object.entries(last.quality).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(" · ")}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" icon={<Camera className="h-4 w-4" aria-hidden />} loading={capturing} disabled={cam.state !== "live"} onClick={captureOne}>
                    Capture
                  </Button>
                  <Button disabled={accepted < required} onClick={() => setStep(3)}>Review</Button>
                </div>
                {cam.state !== "live" && cam.error && <Banner tone="danger" className="mt-4">{cam.error}</Banner>}
                <p className="mt-4 text-xs text-text-muted">Attempts: {attempts.length} · rejected {attempts.filter((a) => !a.ok).length}. Rejected frames (blurry, tiny, dark, multiple faces, near-duplicate) are discarded.</p>
              </Card>
            )}
          </div>
        </div>
      )}

      {step === 3 && (
        <Card title="Quality summary">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-control border border-border p-4"><p className="text-xs text-text-muted">Accepted images</p><p className="mt-1 font-mono text-2xl">{accepted}</p></div>
            <div className="rounded-control border border-border p-4"><p className="text-xs text-text-muted">Rejected attempts</p><p className="mt-1 font-mono text-2xl">{attempts.filter((a) => !a.ok).length}</p></div>
            <div className="rounded-control border border-border p-4"><p className="text-xs text-text-muted">Model</p><p className="mt-1 truncate font-mono text-sm">{session?.modelVersion}</p></div>
          </div>
          {s.template && <Banner tone="info" className="mt-4">This student already has a template. It will be replaced atomically only if this enrollment succeeds.</Banner>}
          <p className="mt-4 text-sm text-text-secondary">Confirming generates embeddings from the accepted frames, aggregates them into one normalized template and stores it encrypted. Temporary frames are then cleared.</p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button onClick={() => setStep(2)}>Capture more</Button>
            <Button variant="primary" loading={busy} onClick={complete}>Confirm enrollment</Button>
          </div>
        </Card>
      )}

      <ConfirmDialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        onConfirm={cancel}
        destructive
        title="Cancel enrollment?"
        confirmLabel="Cancel enrollment"
        body={<p>Captured frames will be discarded and no template will be stored.</p>}
      />
    </>
  );
}
