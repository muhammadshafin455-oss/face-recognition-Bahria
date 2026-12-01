import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Camera, Cpu, KeyRound, RefreshCw } from "lucide-react";
import { ApiError, errorMessage } from "@/api/client";
import { api, qk } from "@/api/endpoints";
import type { LivenessMode, SettingsPatchIn } from "@/api/types";
import { useAuth } from "@/auth/AuthProvider";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { Card, DefinitionList, Field, Input, PageHeader, Select } from "@/components/ui/Layout";
import { Banner, ErrorState, SkeletonRows } from "@/components/ui/States";
import { StatusChip } from "@/components/ui/StatusChip";
import { useToast } from "@/components/ui/Toast";
import { fmtNum, setDisplayTimezone } from "@/lib/format";

const CAMERA_PREF_KEY = "sa.cameraPreference";

function readPref(): string {
  try { return localStorage.getItem(CAMERA_PREF_KEY) ?? ""; } catch { return ""; }
}

function PasswordCard() {
  const toast = useToast();
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const mut = useMutation({
    mutationFn: () => api.auth.changePassword({ currentPassword: cur, newPassword: next }),
    onSuccess: () => { toast.success("Password changed"); setCur(""); setNext(""); setConfirm(""); setErr(null); },
    onError: (e) => setErr(e instanceof ApiError && e.status === 401 ? "Current password is incorrect." : errorMessage(e)),
  });
  const mismatch = confirm.length > 0 && next !== confirm;
  return (
    <Card title="Change password" actions={<KeyRound className="h-4 w-4 text-text-muted" aria-hidden />}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); mut.mutate(); }} noValidate>
        <Field label="Current password" htmlFor="pw-cur" required><Input id="pw-cur" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
        <Field label="New password" htmlFor="pw-new" required hint="At least 10 characters"><Input id="pw-new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        <Field label="Confirm new password" htmlFor="pw-conf" required error={mismatch ? "Passwords do not match" : undefined}><Input id="pw-conf" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} invalid={mismatch} /></Field>
        {err && <Banner tone="danger">{err}</Banner>}
        <Button type="submit" variant="primary" disabled={!cur || next.length < 10 || next !== confirm} loading={mut.isPending}>Update password</Button>
      </form>
    </Card>
  );
}

export default function SettingsPage() {
  const { hasRole, user } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useQuery({ queryKey: qk.settings, queryFn: api.settings.get });
  const engine = useQuery({ queryKey: qk.engine, queryFn: api.engine.status });
  const [form, setForm] = useState<{ retentionDays: string; defaultLivenessMode: LivenessMode; testMode: boolean; cameraDefault: string }>({ retentionDays: "", defaultLivenessMode: "HYBRID", testMode: false, cameraDefault: "" });
  const [cameraPref, setCameraPref] = useState(readPref());
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (settings.data) {
      setDisplayTimezone(settings.data.timezone);
      setForm({ retentionDays: String(settings.data.retentionDays), defaultLivenessMode: settings.data.defaultLivenessMode, testMode: settings.data.testMode, cameraDefault: settings.data.cameraDefault ?? "" });
    }
  }, [settings.data]);
  useEffect(() => {
    navigator.mediaDevices?.enumerateDevices?.().then((d) => setDevices(d.filter((x) => x.kind === "videoinput"))).catch(() => undefined);
  }, []);

  const patch: SettingsPatchIn = {};
  if (settings.data) {
    if (Number(form.retentionDays) !== settings.data.retentionDays) patch.retentionDays = Number(form.retentionDays);
    if (form.defaultLivenessMode !== settings.data.defaultLivenessMode) patch.defaultLivenessMode = form.defaultLivenessMode;
    if (form.testMode !== settings.data.testMode) patch.testMode = form.testMode;
    if ((form.cameraDefault || null) !== settings.data.cameraDefault) patch.cameraDefault = form.cameraDefault || null;
  }
  const dirty = Object.keys(patch).length > 0;
  const dangerous = patch.retentionDays !== undefined || patch.testMode !== undefined || patch.defaultLivenessMode !== undefined;
  const retentionInvalid = !(Number(form.retentionDays) >= 1 && Number(form.retentionDays) <= 3650);

  const mut = useMutation({
    mutationFn: () => api.settings.patch({ ...patch, confirm: true }),
    onSuccess: (s) => { qc.setQueryData(qk.settings, s); toast.success("Settings saved", "The change is recorded in the audit log."); setConfirming(false); },
    onError: (e) => { toast.error("Could not save settings", errorMessage(e)); setConfirming(false); },
  });

  const cfg = engine.data?.activeConfig as { version?: string; validated?: boolean; tReject?: number; tAccept?: number; margin?: number; temporalFrames?: number; livenessPolicy?: { mode?: string } } | null | undefined;

  return (
    <>
      <PageHeader title="Settings" subtitle={isAdmin ? "System configuration. Dangerous changes require confirmation and are audited." : "Your preferences. System settings are managed by an administrator."} />
      {settings.data?.testMode && (
        <Banner tone="warning" className="mb-6" icon={<AlertTriangle className="h-4 w-4" aria-hidden />}><strong>Test mode is on.</strong> Records created now are isolated from real attendance.</Banner>
      )}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card title="Engine status" description="Local AI models on this laptop" actions={<Button size="sm" variant="ghost" icon={<RefreshCw className="h-4 w-4" aria-hidden />} onClick={() => engine.refetch()}>Recheck</Button>}>
          <div id="engine" />
          {engine.isError ? <ErrorState error={engine.error} onRetry={() => engine.refetch()} /> : !engine.data ? <SkeletonRows rows={4} /> : (
            <>
              <ul className="mb-5 space-y-3">
                {engine.data.components.map((c) => (
                  <li key={c.name} className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 text-sm font-semibold"><Cpu className="h-3.5 w-3.5 text-text-muted" aria-hidden />{c.name}</p>
                      <p className="text-xs text-text-muted">{c.detail}{c.version && <span className="ml-1 font-mono">({c.version})</span>}</p>
                    </div>
                    <StatusChip status={c.ready ? "READY" : "NOT_READY"} />
                  </li>
                ))}
              </ul>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">Active decision configuration</p>
              {cfg ? (
                <>
                  {cfg.validated === false && <Banner tone="warning" className="mb-3">Using unvalidated default thresholds — development only</Banner>}
                  <DefinitionList items={[
                    { term: "Version", value: <span className="font-mono">{cfg.version ?? "—"}</span> },
                    { term: "Liveness", value: cfg.livenessPolicy?.mode ?? "—" },
                    { term: "T_reject / T_accept", value: <span className="font-mono">{fmtNum(cfg.tReject ?? null, 3)} / {fmtNum(cfg.tAccept ?? null, 3)}</span> },
                    { term: "Margin · frames", value: <span className="font-mono">{fmtNum(cfg.margin ?? null, 3)} · {cfg.temporalFrames ?? "—"}</span> },
                  ]} />
                </>
              ) : <p className="text-sm text-text-muted">No configuration loaded.</p>}
            </>
          )}
        </Card>

        {isAdmin ? (
          <Card title="System settings">
            {settings.isError ? <ErrorState error={settings.error} onRetry={() => settings.refetch()} /> : !settings.data ? <SkeletonRows rows={4} /> : (
              <form className="grid grid-cols-1 gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (dangerous) setConfirming(true); else mut.mutate(); }} noValidate>
                <Field label="Timezone" htmlFor="st-tz" hint="Set via backend TIMEZONE"><Input id="st-tz" value={settings.data.timezone} disabled /></Field>
                <Field label="Environment" htmlFor="st-env"><Input id="st-env" value={settings.data.appEnv} disabled className="font-mono" /></Field>
                <Field label="Biometric retention (days)" htmlFor="st-ret" error={retentionInvalid ? "1–3650 days" : undefined}>
                  <Input id="st-ret" type="number" min={1} max={3650} className="font-mono" value={form.retentionDays} onChange={(e) => setForm((f) => ({ ...f, retentionDays: e.target.value }))} invalid={retentionInvalid} />
                </Field>
                <Field label="Default liveness mode" htmlFor="st-live">
                  <Select id="st-live" value={form.defaultLivenessMode} onChange={(e) => setForm((f) => ({ ...f, defaultLivenessMode: e.target.value as LivenessMode }))}>
                    {(["HYBRID", "STRICT", "ACTIVE", "PASSIVE", "NONE"] as LivenessMode[]).map((m) => <option key={m} value={m}>{m}</option>)}
                  </Select>
                </Field>
                <Field label="Default classroom camera" htmlFor="st-cam" hint="Label shown to teachers">
                  <Input id="st-cam" value={form.cameraDefault} onChange={(e) => setForm((f) => ({ ...f, cameraDefault: e.target.value }))} placeholder="e.g. Logitech C920" />
                </Field>
                <label className="flex items-start gap-2.5 self-end rounded-control border border-border p-3 text-sm">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[rgb(225_29_72)]" checked={form.testMode} onChange={(e) => setForm((f) => ({ ...f, testMode: e.target.checked }))} />
                  <span><strong className="block text-text">Test mode</strong><span className="text-text-muted">Isolate test records from real attendance.</span></span>
                </label>
                <div className="flex justify-end sm:col-span-2">
                  <Button type="submit" variant="primary" disabled={!dirty || retentionInvalid} loading={mut.isPending}>Save settings</Button>
                </div>
              </form>
            )}
          </Card>
        ) : (
          <Card title="Account">
            <DefinitionList items={[{ term: "Name", value: user?.fullName }, { term: "Email", value: user?.email }, { term: "Role", value: user?.role }, { term: "Timezone", value: settings.data?.timezone ?? "—" }]} />
          </Card>
        )}

        <Card title="My camera preference" description="Stored only in this browser" actions={<Camera className="h-4 w-4 text-text-muted" aria-hidden />}>
          <Field label="Preferred camera" htmlFor="pref-cam" hint={devices.every((d) => !d.label) ? "Camera names appear after you allow camera access once." : undefined}>
            <Select id="pref-cam" value={cameraPref} onChange={(e) => { setCameraPref(e.target.value); try { localStorage.setItem(CAMERA_PREF_KEY, e.target.value); } catch { /* storage unavailable */ } }}>
              <option value="">Browser default</option>
              {devices.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}
            </Select>
          </Field>
        </Card>
        <PasswordCard />
      </div>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => mut.mutate()}
        loading={mut.isPending}
        destructive
        title="Apply system changes?"
        confirmLabel="Apply changes"
        body={<ul className="list-disc space-y-1 pl-5">{Object.entries(patch).map(([k, v]) => <li key={k}><span className="font-mono">{k}</span> → <span className="font-mono text-text">{String(v)}</span></li>)}</ul>}
      />
    </>
  );
}
