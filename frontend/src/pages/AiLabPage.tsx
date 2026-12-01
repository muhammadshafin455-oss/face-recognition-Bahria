import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, FlaskConical, Upload } from "lucide-react";
import { z } from "zod";
import { ApiError, errorMessage } from "@/api/client";
import { api, qk } from "@/api/endpoints";
import type { EvaluationKind, EvaluationRunOut, ModelConfigOut } from "@/api/types";
import { useAuth } from "@/auth/AuthProvider";
import { Button } from "@/components/ui/Button";
import { CHART, ChartFrame, tooltipStyle } from "@/components/ui/ChartFrame";
import { Dialog } from "@/components/ui/Dialog";
import { Card, DefinitionList, Field, Input, KpiCard, PageHeader, Select, TableWrap, Tabs, Textarea } from "@/components/ui/Layout";
import { Banner, EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import { StatusChip } from "@/components/ui/StatusChip";
import { useToast } from "@/components/ui/Toast";
import { fmtDateTime, fmtNum, fmtPct, humanize } from "@/lib/format";

type Tab = "RECOGNITION" | "LIVENESS" | "ROBUSTNESS" | "PERFORMANCE" | "FAIRNESS" | "HISTORY";

// ------------------------------------------------------------------ safe accessors for results JSON
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function RunBadge({ run }: { run: EvaluationRunOut }) {
  return run.isSynthetic ? (
    <StatusChip status="SYNTHETIC" size="md" />
  ) : (
    <StatusChip status="MEASURED" size="md" label={`Measured · ${run.split} split`} />
  );
}

function RunMeta({ run }: { run: EvaluationRunOut }) {
  const limitations = strs(run.results.limitations);
  const samples = isObj(run.results.sampleCounts) ? run.results.sampleCounts : null;
  return (
    <div className="space-y-4">
      {run.isSynthetic && (
        <Banner tone="warning" icon={<AlertTriangle className="h-4 w-4" aria-hidden />}>
          <strong>SYNTHETIC — not measured.</strong> These numbers are illustrative development data and must not be reported as AI results.
        </Banner>
      )}
      {run.split === "validation" && !run.isSynthetic && (
        <Banner tone="info">Validation split — use for threshold calibration only. Report final performance from a held-out <strong>test</strong> run.</Banner>
      )}
      <DefinitionList
        items={[
          { term: "Run", value: run.name },
          { term: "Dataset / split", value: <span className="font-mono">{run.datasetVersion} · {run.split}</span> },
          { term: "Model", value: <span className="font-mono">{run.modelVersion ?? "—"}</span> },
          { term: "Config", value: <span className="font-mono">{run.configVersion ?? "—"}</span> },
          { term: "Hardware", value: run.hardware ?? "—" },
          { term: "Recorded", value: fmtDateTime(run.createdAt) },
        ]}
      />
      {samples && (
        <p className="font-mono text-xs text-text-muted">
          Samples: {Object.entries(samples).map(([k, v]) => `${k} ${String(v)}`).join(" · ")}
        </p>
      )}
      {limitations.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-text-muted">Limitations</p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-text-secondary">{limitations.map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

function RunPicker({ runs, value, onChange }: { runs: EvaluationRunOut[]; value: string; onChange: (id: string) => void }) {
  return (
    <label className="block sm:w-96">
      <span className="label">Evaluation run</span>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {runs.map((r) => (
          <option key={r.id} value={r.id}>
            {r.isSynthetic ? "[SYNTHETIC] " : ""}{r.name} · {r.split} · {fmtDateTime(r.createdAt)}
          </option>
        ))}
      </Select>
    </label>
  );
}

function NoResults({ kind }: { kind: string }) {
  return (
    <div className="card">
      <EmptyState
        icon={<FlaskConical className="h-5 w-5" aria-hidden />}
        title={`No ${kind.toLowerCase()} results yet`}
        body="Run the offline evaluation scripts in backend/ (see README) and import the JSON in Experiment History. Nothing is shown until real or clearly-labelled synthetic results exist."
      />
    </div>
  );
}

function Section({ title, children, description }: { title: string; children: ReactNode; description?: string }) {
  return <Card title={title} description={description}>{children}</Card>;
}

// ------------------------------------------------------------------ recognition
function RecognitionView({ run }: { run: EvaluationRunOut }) {
  const r = run.results;
  const roc = arr(r.roc).map((p) => ({ far: num(p.far), tpr: num(p.tpr), threshold: num(p.threshold) })).filter((p) => p.far !== null && p.tpr !== null);
  const sweep = arr(r.thresholdSweep)
    .map((p) => ({ threshold: num(p.threshold), far: num(p.far), frr: num(p.frr) }))
    .filter((p): p is { threshold: number; far: number; frr: number } => p.threshold !== null && p.far !== null && p.frr !== null)
    .sort((a, b) => a.threshold - b.threshold);
  const det = sweep.filter((p) => p.far > 0 && p.frr > 0);
  const openSet = isObj(r.openSet) ? r.openSet : null;
  const [t, setT] = useState<number | null>(null);
  const minT = sweep[0]?.threshold ?? 0;
  const maxT = sweep[sweep.length - 1]?.threshold ?? 1;
  const tv = t ?? num(r.eerThreshold) ?? (minT + maxT) / 2;
  const at = useMemo(() => {
    if (sweep.length === 0) return null;
    let best = sweep[0]!;
    for (const p of sweep) if (Math.abs(p.threshold - tv) < Math.abs(best.threshold - tv)) best = p;
    return best;
  }, [sweep, tv]);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        <KpiCard label="EER" value={fmtPct(num(r.eer), 2)} hint={num(r.eerThreshold) !== null ? `at similarity ${fmtNum(num(r.eerThreshold), 3)}` : undefined} />
        <KpiCard label="FAR @ op." value={fmtPct(num(r.far), 2)} />
        <KpiCard label="FRR @ op." value={fmtPct(num(r.frr), 2)} />
        <KpiCard label="Precision" value={fmtNum(num(r.precision), 3)} />
        <KpiCard label="Recall" value={fmtNum(num(r.recall), 3)} />
        <KpiCard label="F1" value={fmtNum(num(r.f1), 3)} />
      </div>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Section title="ROC curve" description="True accept rate vs false accept rate">
          {roc.length === 0 ? <p className="text-sm text-text-muted">No ROC points in this run.</p> : (
            <ChartFrame caption="ROC curve" rows={roc} columns={[
              { key: "t", header: "Threshold", render: (p) => fmtNum(p.threshold, 3), numeric: true },
              { key: "f", header: "FAR", render: (p) => fmtNum(p.far, 4), numeric: true },
              { key: "tp", header: "TAR", render: (p) => fmtNum(p.tpr, 4), numeric: true },
            ]} chart={
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={roc} margin={{ left: -8, right: 12, top: 8, bottom: 8 }}>
                  <CartesianGrid stroke={CHART.grid} />
                  <XAxis type="number" dataKey="far" domain={[0, 1]} stroke={CHART.axis} fontSize={11} label={{ value: "FAR", position: "insideBottom", offset: -4, fill: CHART.axis, fontSize: 11 }} />
                  <YAxis type="number" dataKey="tpr" domain={[0, 1]} stroke={CHART.axis} fontSize={11} />
                  <Tooltip {...tooltipStyle} />
                  <Line dataKey="tpr" name="TAR" stroke={CHART.primary} dot={false} strokeWidth={2} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            } />
          )}
        </Section>
        <Section title="DET curve" description="FRR vs FAR (log scales); lower-left is better">
          {det.length === 0 ? <p className="text-sm text-text-muted">No threshold sweep with non-zero FAR/FRR.</p> : (
            <ChartFrame caption="DET curve" rows={det} columns={[
              { key: "t", header: "Threshold", render: (p) => fmtNum(p.threshold, 3), numeric: true },
              { key: "f", header: "FAR", render: (p) => fmtNum(p.far, 4), numeric: true },
              { key: "r", header: "FRR", render: (p) => fmtNum(p.frr, 4), numeric: true },
            ]} chart={
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={det} margin={{ left: 0, right: 12, top: 8, bottom: 8 }}>
                  <CartesianGrid stroke={CHART.grid} />
                  <XAxis type="number" dataKey="far" scale="log" domain={["auto", "auto"]} stroke={CHART.axis} fontSize={11} tickFormatter={(v: number) => v.toExponential(0)} />
                  <YAxis type="number" dataKey="frr" scale="log" domain={["auto", "auto"]} stroke={CHART.axis} fontSize={11} tickFormatter={(v: number) => v.toExponential(0)} />
                  <Tooltip {...tooltipStyle} />
                  <Line dataKey="frr" name="FRR" stroke={CHART.tertiary} dot={false} strokeWidth={2} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            } />
          )}
        </Section>
      </div>
      <Section title="FAR / FRR vs threshold" description="Similarity score threshold sweep">
        {sweep.length === 0 ? <p className="text-sm text-text-muted">No threshold sweep in this run.</p> : (
          <>
            <ChartFrame caption="FAR and FRR by threshold" rows={sweep} columns={[
              { key: "t", header: "Threshold", render: (p) => fmtNum(p.threshold, 3), numeric: true },
              { key: "f", header: "FAR", render: (p) => fmtNum(p.far, 4), numeric: true },
              { key: "r", header: "FRR", render: (p) => fmtNum(p.frr, 4), numeric: true },
            ]} chart={
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={sweep} margin={{ left: -8, right: 12, top: 8 }}>
                  <CartesianGrid stroke={CHART.grid} />
                  <XAxis type="number" dataKey="threshold" domain={[minT, maxT]} stroke={CHART.axis} fontSize={11} />
                  <YAxis domain={[0, 1]} stroke={CHART.axis} fontSize={11} />
                  <Tooltip {...tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <ReferenceLine x={tv} stroke={CHART.quaternary} strokeDasharray="4 4" />
                  <Line dataKey="far" name="FAR (false accept)" stroke={CHART.primary} dot={false} strokeWidth={2} isAnimationActive={false} />
                  <Line dataKey="frr" name="FRR (false reject)" stroke={CHART.tertiary} strokeDasharray="6 3" dot={false} strokeWidth={2} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            } />
            <div className="mt-5 rounded-control border border-warning/30 bg-warning/5 p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="explore-t" className="text-sm font-semibold">Threshold explorer</label>
                <span className="rounded-full border border-warning/40 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-warning">Exploration only — does not change live configuration</span>
              </div>
              <input id="explore-t" type="range" min={minT} max={maxT} step={(maxT - minT) / 200 || 0.001} value={tv} onChange={(e) => setT(Number(e.target.value))} className="w-full accent-[rgb(96_165_250)]" />
              <p className="mt-2 font-mono text-sm tabular" aria-live="polite">
                similarity ≥ {fmtNum(tv, 3)} → FAR {fmtPct(at?.far ?? null, 2)} · FRR {fmtPct(at?.frr ?? null, 2)}
              </p>
              <p className="mt-1 text-xs text-text-muted">To deploy a threshold, an admin must publish a versioned config referencing a validation run (Experiment History).</p>
            </div>
          </>
        )}
      </Section>
      {openSet && (
        <Section title="Open-set behaviour" description="Unknown people who are not enrolled">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {Object.entries(openSet).map(([k, v]) => (
              <div key={k} className="rounded-control border border-border p-3">
                <p className="text-xs text-text-muted">{humanize(k.replace(/([A-Z])/g, "_$1"))}</p>
                <p className="mt-1 font-mono text-xl">{typeof v === "number" ? (v <= 1 && !Number.isInteger(v) ? fmtPct(v, 2) : v) : String(v)}</p>
              </div>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ liveness
function LivenessView({ run }: { run: EvaluationRunOut }) {
  const r = run.results;
  const apcer = isObj(r.apcerByAttack) ? Object.entries(r.apcerByAttack).map(([attack, v]) => ({ attack, apcer: num(v) ?? 0 })) : [];
  const methods = arr(r.methods).map((m) => ({ method: String(m.method ?? "?"), apcer: num(m.apcer), bpcer: num(m.bpcer), meanTimeMs: num(m.meanTimeMs) }));
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <KpiCard label="BPCER" value={fmtPct(num(r.bpcer), 2)} hint="Genuine users wrongly rejected" />
        <KpiCard label="Max APCER" value={fmtPct(apcer.length ? Math.max(...apcer.map((a) => a.apcer)) : null, 2)} hint="Worst attack type" />
        <KpiCard label="Attack types" value={apcer.length} />
        <KpiCard label="Methods compared" value={methods.length} />
      </div>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Section title="APCER by attack type" description="Attacks wrongly accepted as genuine">
          {apcer.length === 0 ? <p className="text-sm text-text-muted">No per-attack APCER in this run.</p> : (
            <ChartFrame caption="APCER by attack type" rows={apcer} columns={[
              { key: "a", header: "Attack", render: (x) => humanize(x.attack) },
              { key: "v", header: "APCER", render: (x) => fmtPct(x.apcer, 2), numeric: true },
            ]} chart={
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={apcer.map((a) => ({ ...a, pct: +(a.apcer * 100).toFixed(2) }))} margin={{ left: -8, right: 8, top: 8 }}>
                  <CartesianGrid stroke={CHART.grid} vertical={false} />
                  <XAxis dataKey="attack" stroke={CHART.axis} fontSize={11} tickFormatter={humanize} />
                  <YAxis unit="%" stroke={CHART.axis} fontSize={11} />
                  <Tooltip {...tooltipStyle} formatter={(v: number) => [`${v}%`, "APCER"]} />
                  <Bar dataKey="pct" fill={CHART.tertiary} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            } />
          )}
        </Section>
        <Section title="Strategy comparison" description="No liveness vs active vs passive vs hybrid vs strict">
          {methods.length === 0 ? <p className="text-sm text-text-muted">No method comparison in this run.</p> : (
            <TableWrap label="Liveness strategy comparison">
              <table className="table-base">
                <thead><tr><th scope="col">Method</th><th scope="col" className="text-right">APCER</th><th scope="col" className="text-right">BPCER</th><th scope="col" className="text-right">Mean time</th></tr></thead>
                <tbody>{methods.map((m) => (
                  <tr key={m.method}><td className="font-semibold text-text">{humanize(m.method)}</td><td className="text-right font-mono">{fmtPct(m.apcer, 2)}</td><td className="text-right font-mono">{fmtPct(m.bpcer, 2)}</td><td className="text-right font-mono">{m.meanTimeMs !== null ? `${m.meanTimeMs.toFixed(0)} ms` : "—"}</td></tr>
                ))}</tbody>
              </table>
            </TableWrap>
          )}
        </Section>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ robustness / performance / fairness
function RobustnessView({ run }: { run: EvaluationRunOut }) {
  const rows = arr(run.results.conditions).map((c) => ({ condition: String(c.condition ?? "?"), far: num(c.far), frr: num(c.frr), n: num(c.n) }));
  if (rows.length === 0) return <Card><p className="text-sm text-text-muted">This run has no per-condition results (expected <code className="font-mono">results.conditions</code>).</p></Card>;
  return (
    <Section title="Error rates by condition" description="Lighting, pose, distance, occlusion, camera">
      <ChartFrame caption="FAR and FRR by condition" rows={rows} columns={[
        { key: "c", header: "Condition", render: (x) => humanize(x.condition) },
        { key: "n", header: "n", render: (x) => x.n ?? "—", numeric: true },
        { key: "f", header: "FAR", render: (x) => fmtPct(x.far, 2), numeric: true },
        { key: "r", header: "FRR", render: (x) => fmtPct(x.frr, 2), numeric: true },
      ]} chart={
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows.map((x) => ({ ...x, farPct: (x.far ?? 0) * 100, frrPct: (x.frr ?? 0) * 100 }))} margin={{ left: -8, right: 8, top: 8 }}>
            <CartesianGrid stroke={CHART.grid} vertical={false} />
            <XAxis dataKey="condition" stroke={CHART.axis} fontSize={11} tickFormatter={humanize} />
            <YAxis unit="%" stroke={CHART.axis} fontSize={11} />
            <Tooltip {...tooltipStyle} formatter={(v: number, n: string) => [`${v.toFixed(2)}%`, n]} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="farPct" name="FAR" fill={CHART.primary} radius={[4, 4, 0, 0]} isAnimationActive={false} />
            <Bar dataKey="frrPct" name="FRR" fill={CHART.tertiary} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      } />
    </Section>
  );
}

function PerformanceView({ run }: { run: EvaluationRunOut }) {
  const r = run.results;
  const lat = isObj(r.latencyMs) ? r.latencyMs : {};
  const stages = arr(r.stages).map((s) => ({ stage: String(s.stage ?? "?"), meanMs: num(s.meanMs) ?? 0 }));
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        <KpiCard label="Latency p50" value={num(lat.p50) !== null ? `${num(lat.p50)!.toFixed(0)} ms` : "—"} hint="per recognition decision" />
        <KpiCard label="Latency p95" value={num(lat.p95) !== null ? `${num(lat.p95)!.toFixed(0)} ms` : "—"} />
        <KpiCard label="Interaction time" value={num(r.interactionTimeS) !== null ? `${num(r.interactionTimeS)!.toFixed(1)} s` : "—"} hint="incl. challenge, per person" />
        <KpiCard label="Throughput" value={num(r.fps) !== null ? `${num(r.fps)!.toFixed(1)} fps` : "—"} />
        <KpiCard label="CPU" value={num(r.cpuPercent) !== null ? `${num(r.cpuPercent)!.toFixed(0)}%` : "—"} />
        <KpiCard label="RAM" value={num(r.ramMb) !== null ? `${num(r.ramMb)!.toFixed(0)} MB` : "—"} />
      </div>
      <Section title="Time per pipeline stage" description="Mean milliseconds">
        {stages.length === 0 ? <p className="text-sm text-text-muted">No per-stage timing in this run.</p> : (
          <ChartFrame caption="Mean time per stage" rows={stages} columns={[
            { key: "s", header: "Stage", render: (x) => humanize(x.stage) },
            { key: "m", header: "Mean ms", render: (x) => x.meanMs.toFixed(1), numeric: true },
          ]} chart={
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stages} layout="vertical" margin={{ left: 24, right: 16, top: 8 }}>
                <CartesianGrid stroke={CHART.grid} horizontal={false} />
                <XAxis type="number" unit=" ms" stroke={CHART.axis} fontSize={11} />
                <YAxis type="category" dataKey="stage" stroke={CHART.axis} fontSize={11} width={110} tickFormatter={humanize} />
                <Tooltip {...tooltipStyle} formatter={(v: number) => [`${v.toFixed(1)} ms`, "Mean"]} />
                <Bar dataKey="meanMs" fill={CHART.primary} radius={[0, 4, 4, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          } />
        )}
      </Section>
    </div>
  );
}

function FairnessView({ run }: { run: EvaluationRunOut }) {
  const rows = arr(run.results.subgroups).map((g) => ({ group: String(g.group ?? "?"), n: num(g.n), far: num(g.far), frr: num(g.frr) }));
  return (
    <div className="space-y-6">
      <Banner tone="info">Subgroup attributes must be voluntary, relevant and approved. Never infer sensitive categories from faces. Small groups produce unreliable estimates — check <em>n</em>.</Banner>
      {rows.length === 0 ? <Card><p className="text-sm text-text-muted">No subgroup results in this run.</p></Card> : (
        <Section title="Error rates by subgroup">
          <TableWrap label="Subgroup error rates">
            <table className="table-base">
              <thead><tr><th scope="col">Group</th><th scope="col" className="text-right">n</th><th scope="col" className="text-right">FAR</th><th scope="col" className="text-right">FRR</th></tr></thead>
              <tbody>{rows.map((g) => (
                <tr key={g.group}><td className="font-semibold text-text">{g.group}</td><td className="text-right font-mono">{g.n ?? "—"}{g.n !== null && g.n < 30 && <span className="ml-1 text-warning" title="Small sample">*</span>}</td><td className="text-right font-mono">{fmtPct(g.far, 2)}</td><td className="text-right font-mono">{fmtPct(g.frr, 2)}</td></tr>
              ))}</tbody>
            </table>
          </TableWrap>
          {rows.some((g) => g.n !== null && g.n < 30) && <p className="mt-2 text-xs text-warning">* fewer than 30 samples — interpret with caution.</p>}
        </Section>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ history, import, publish
const importSchema = z.object({
  name: z.string().min(1).max(200),
  kind: z.enum(["RECOGNITION", "LIVENESS", "PERFORMANCE", "FAIRNESS", "ROBUSTNESS"]),
  datasetVersion: z.string().min(1).max(80),
  split: z.enum(["validation", "test"]),
  configVersion: z.string().nullish(),
  modelVersion: z.string().nullish(),
  hardware: z.string().nullish(),
  isSynthetic: z.boolean().default(false),
  results: z.record(z.unknown()),
});

function ImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const mut = useMutation({
    mutationFn: (body: z.infer<typeof importSchema>) => api.evaluation.create(body),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: qk.evals });
      toast.success("Evaluation imported", r.name);
      setText("");
      onClose();
    },
    onError: (e) => setErr(e instanceof ApiError && e.fieldErrors ? Object.entries(e.fieldErrors).map(([k, v]) => `${k}: ${v}`).join("; ") : errorMessage(e)),
  });
  const submit = () => {
    setErr(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      setErr("Not valid JSON.");
      return;
    }
    const res = importSchema.safeParse(parsed);
    if (!res.success) {
      setErr(res.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`).join("; "));
      return;
    }
    mut.mutate(res.data);
  };
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 2_000_000) {
      setErr("File is larger than 2 MB.");
      return;
    }
    setText(await f.text());
  };
  return (
    <Dialog open={open} onClose={onClose} size="lg" title="Import evaluation results" description="Structured JSON produced by the offline evaluation scripts. Raw datasets never leave the evaluation machine."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={mut.isPending} disabled={!text.trim()} onClick={submit}>Import</Button></>}>
      <div className="space-y-4">
        <label className="block"><span className="label">JSON file</span><input type="file" accept="application/json,.json" onChange={(e) => onFile(e.target.files?.[0])} className="block w-full text-sm text-text-secondary file:mr-3 file:rounded-control file:border file:border-border file:bg-surface file:px-3 file:py-2 file:text-sm file:font-semibold file:text-text" /></label>
        <Field label="…or paste JSON" htmlFor="imp-json">
          <Textarea id="imp-json" className="min-h-[220px] font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={'{\n  "name": "SFace held-out test",\n  "kind": "RECOGNITION",\n  "datasetVersion": "class-v1",\n  "split": "test",\n  "isSynthetic": false,\n  "results": { "eer": 0.031, "thresholdSweep": [ ... ] }\n}'} />
        </Field>
        {err && <Banner tone="danger">{err}</Banner>}
      </div>
    </Dialog>
  );
}

function PublishDialog({ open, onClose, runs }: { open: boolean; onClose: () => void; runs: EvaluationRunOut[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const candidates = runs.filter((r) => r.split === "validation" && !r.isSynthetic);
  const [f, setF] = useState({ version: "", tReject: "0.25", tAccept: "0.363", margin: "0.05", temporalFrames: "3", policy: '{"mode":"HYBRID","passiveSpoofThreshold":0.7,"passiveGenuineThreshold":0.3}', validationRunId: "", reason: "" });
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const mut = useMutation({
    mutationFn: () => {
      let policy: Record<string, unknown>;
      try { policy = JSON.parse(f.policy) as Record<string, unknown>; } catch { throw new Error("Liveness policy must be valid JSON."); }
      const tReject = Number(f.tReject), tAccept = Number(f.tAccept);
      if (!(tReject <= tAccept)) throw new Error("T_reject must be ≤ T_accept.");
      return api.configs.publish({ version: f.version.trim(), tReject, tAccept, margin: Number(f.margin), temporalFrames: Number(f.temporalFrames), livenessPolicy: policy, validationRunId: f.validationRunId, reason: f.reason.trim() });
    },
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: qk.configs });
      qc.invalidateQueries({ queryKey: qk.engine });
      toast.success("Configuration published", `Version ${c.version} is now active for new sessions.`);
      onClose();
    },
    onError: (e) => setErr(errorMessage(e)),
  });
  const ok = f.version.trim() && f.validationRunId && f.reason.trim().length >= 3;
  return (
    <Dialog open={open} onClose={onClose} size="lg" title="Publish validated configuration" description="Thresholds must be calibrated on a validation run. Publishing affects new sessions and is audited."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!ok} loading={mut.isPending} onClick={() => { setErr(null); mut.mutate(); }}>Publish</Button></>}>
      {candidates.length === 0 && <Banner tone="warning" className="mb-4">No measured validation runs exist. Import one before publishing (synthetic runs cannot validate a configuration).</Banner>}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Version" htmlFor="p-v" required><Input id="p-v" className="font-mono" placeholder="cfg-2026-12-01" value={f.version} onChange={set("version")} /></Field>
        <Field label="Validation run" htmlFor="p-run" required>
          <Select id="p-run" value={f.validationRunId} onChange={set("validationRunId")}>
            <option value="">Select…</option>
            {candidates.map((r) => <option key={r.id} value={r.id}>{r.name} ({fmtDateTime(r.createdAt)})</option>)}
          </Select>
        </Field>
        <Field label="T_reject (similarity)" htmlFor="p-tr" required hint="Below → UNKNOWN"><Input id="p-tr" type="number" step="0.001" className="font-mono" value={f.tReject} onChange={set("tReject")} /></Field>
        <Field label="T_accept (similarity)" htmlFor="p-ta" required hint="Below → REVIEW"><Input id="p-ta" type="number" step="0.001" className="font-mono" value={f.tAccept} onChange={set("tAccept")} /></Field>
        <Field label="Ambiguity margin M" htmlFor="p-m" required hint="s1 − s2 below → REVIEW"><Input id="p-m" type="number" step="0.001" className="font-mono" value={f.margin} onChange={set("margin")} /></Field>
        <Field label="Temporal frames" htmlFor="p-tf" required hint="Consistent fresh frames needed"><Input id="p-tf" type="number" min={1} max={30} className="font-mono" value={f.temporalFrames} onChange={set("temporalFrames")} /></Field>
        <div className="sm:col-span-2"><Field label="Liveness policy (JSON)" htmlFor="p-pol" required><Textarea id="p-pol" className="font-mono text-xs" value={f.policy} onChange={set("policy")} /></Field></div>
        <div className="sm:col-span-2"><Field label="Reason" htmlFor="p-reason" required><Textarea id="p-reason" value={f.reason} onChange={set("reason")} placeholder="e.g. EER-balanced threshold from validation run; hybrid chosen for lower APCER on replay" /></Field></div>
      </div>
      {err && <Banner tone="danger" className="mt-4">{err}</Banner>}
    </Dialog>
  );
}

function HistoryView({ runs, configs, isAdmin }: { runs: EvaluationRunOut[]; configs: ModelConfigOut[] | undefined; isAdmin: boolean }) {
  const [importing, setImporting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  return (
    <div className="space-y-6">
      <Card title="Experiment runs" bodyClassName="p-0" actions={<Button size="sm" variant="primary" icon={<Upload className="h-4 w-4" aria-hidden />} onClick={() => setImporting(true)}>Import results</Button>}>
        {runs.length === 0 ? <EmptyState title="No experiments recorded" body="Import structured results from the offline evaluation scripts." /> : (
          <TableWrap label="Experiment runs">
            <table className="table-base min-w-[860px]">
              <thead><tr><th scope="col">Recorded</th><th scope="col">Name</th><th scope="col">Kind</th><th scope="col">Dataset · split</th><th scope="col">Model / config</th><th scope="col">Hardware</th><th scope="col">Provenance</th></tr></thead>
              <tbody>{runs.map((r) => (
                <tr key={r.id}>
                  <td className="font-mono text-xs">{fmtDateTime(r.createdAt)}</td>
                  <td className="font-semibold text-text">{r.name}</td>
                  <td>{humanize(r.kind)}</td>
                  <td className="font-mono text-xs">{r.datasetVersion} · {r.split}</td>
                  <td className="font-mono text-xs">{r.modelVersion ?? "—"} / {r.configVersion ?? "—"}</td>
                  <td className="text-xs">{r.hardware ?? "—"}</td>
                  <td><RunBadge run={r} /></td>
                </tr>
              ))}</tbody>
            </table>
          </TableWrap>
        )}
      </Card>
      <Card title="Model configurations" bodyClassName="p-0" actions={isAdmin && <Button size="sm" onClick={() => setPublishing(true)}>Publish configuration</Button>}>
        {!configs ? <SkeletonRows rows={3} className="p-4" /> : configs.length === 0 ? <EmptyState title="No configurations" body="The engine uses development defaults until a validated configuration is published." /> : (
          <TableWrap label="Model configurations">
            <table className="table-base min-w-[860px]">
              <thead><tr><th scope="col">Version</th><th scope="col" className="text-right">T_reject</th><th scope="col" className="text-right">T_accept</th><th scope="col" className="text-right">Margin</th><th scope="col" className="text-right">Frames</th><th scope="col">Liveness</th><th scope="col">State</th><th scope="col">Published</th></tr></thead>
              <tbody>{configs.map((c) => (
                <tr key={c.id}>
                  <td className="font-mono text-text">{c.version}</td>
                  <td className="text-right font-mono">{fmtNum(c.tReject, 3)}</td>
                  <td className="text-right font-mono">{fmtNum(c.tAccept, 3)}</td>
                  <td className="text-right font-mono">{fmtNum(c.margin, 3)}</td>
                  <td className="text-right font-mono">{c.temporalFrames}</td>
                  <td className="text-xs">{String((c.livenessPolicy as { mode?: string }).mode ?? "—")}</td>
                  <td><span className="flex flex-wrap gap-1"><StatusChip status={c.validated ? "VALIDATED" : "UNVALIDATED"} />{c.isActive && <StatusChip status="ACTIVE" label="Active" />}</span></td>
                  <td className="font-mono text-xs">{fmtDateTime(c.publishedAt)}</td>
                </tr>
              ))}</tbody>
            </table>
          </TableWrap>
        )}
      </Card>
      <ImportDialog open={importing} onClose={() => setImporting(false)} />
      {isAdmin && <PublishDialog open={publishing} onClose={() => setPublishing(false)} runs={runs} />}
    </div>
  );
}

function KindTab({ kind, runs, render }: { kind: EvaluationKind; runs: EvaluationRunOut[]; render: (r: EvaluationRunOut) => ReactNode }) {
  const ofKind = runs.filter((r) => r.kind === kind);
  const preferred = ofKind.find((r) => r.split === "test" && !r.isSynthetic) ?? ofKind[0];
  const [id, setId] = useState(preferred?.id ?? "");
  const run = ofKind.find((r) => r.id === id) ?? preferred;
  if (!run) return <NoResults kind={kind} />;
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <RunPicker runs={ofKind} value={run.id} onChange={setId} />
        <RunBadge run={run} />
      </div>
      <div className="grid grid-cols-1 gap-6 2xl:grid-cols-12">
        <div className="min-w-0 2xl:col-span-9">{render(run)}</div>
        <Card className="2xl:col-span-3" title="Run details"><RunMeta run={run} /></Card>
      </div>
    </div>
  );
}

export default function AiLabPage() {
  const { hasRole } = useAuth();
  const [tab, setTab] = useState<Tab>("RECOGNITION");
  const runs = useQuery({ queryKey: qk.evals, queryFn: () => api.evaluation.list() });
  const configs = useQuery({ queryKey: qk.configs, queryFn: api.configs.list });
  const engine = useQuery({ queryKey: qk.engine, queryFn: api.engine.status });
  const cfg = engine.data?.activeConfig as { validated?: boolean; version?: string } | null | undefined;
  const list = runs.data ?? [];

  return (
    <>
      <PageHeader eyebrow="Academic evaluation console" title="AI Lab" subtitle="Recognition, liveness, robustness, performance and fairness results — with provenance. Synthetic data is always labelled." />
      {cfg && cfg.validated === false && (
        <Banner tone="warning" className="mb-6" icon={<AlertTriangle className="h-4 w-4" aria-hidden />}>Using unvalidated default thresholds — development only{cfg.version ? <> (config <span className="font-mono">{cfg.version}</span>)</> : null}.</Banner>
      )}
      <Tabs<Tab>
        label="AI Lab sections"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "RECOGNITION", label: "Recognition" },
          { id: "LIVENESS", label: "Liveness" },
          { id: "ROBUSTNESS", label: "Robustness" },
          { id: "PERFORMANCE", label: "Performance" },
          { id: "FAIRNESS", label: "Fairness" },
          { id: "HISTORY", label: "Experiment History", count: list.length },
        ]}
      />
      {runs.isError ? (
        <div className="card"><ErrorState error={runs.error} onRetry={() => runs.refetch()} /></div>
      ) : !runs.data ? (
        <SkeletonRows rows={6} />
      ) : tab === "HISTORY" ? (
        <HistoryView runs={list} configs={configs.data} isAdmin={hasRole("ADMIN")} />
      ) : tab === "RECOGNITION" ? (
        <KindTab key={tab} kind="RECOGNITION" runs={list} render={(r) => <RecognitionView run={r} />} />
      ) : tab === "LIVENESS" ? (
        <KindTab key={tab} kind="LIVENESS" runs={list} render={(r) => <LivenessView run={r} />} />
      ) : tab === "ROBUSTNESS" ? (
        <KindTab key={tab} kind="ROBUSTNESS" runs={list} render={(r) => <RobustnessView run={r} />} />
      ) : tab === "PERFORMANCE" ? (
        <KindTab key={tab} kind="PERFORMANCE" runs={list} render={(r) => <PerformanceView run={r} />} />
      ) : (
        <KindTab key={tab} kind="FAIRNESS" runs={list} render={(r) => <FairnessView run={r} />} />
      )}
    </>
  );
}
