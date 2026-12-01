import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, FileText, ShieldCheck, Trash2 } from "lucide-react";
import { errorMessage } from "@/api/client";
import { api, qk } from "@/api/endpoints";
import type { DeletionRequestOut } from "@/api/types";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, Dialog } from "@/components/ui/Dialog";
import { Card, Field, Input, PageHeader, Select, TableWrap, Tabs, Textarea } from "@/components/ui/Layout";
import { Banner, EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import { StatusChip } from "@/components/ui/StatusChip";
import { useToast } from "@/components/ui/Toast";
import { fmtDate, fmtDateTime, humanize } from "@/lib/format";

type Tab = "consents" | "deletions" | "policy";

export const CONSENT_TEMPLATE = `SmartAttend AI — Biometric Attendance Consent (policy v1.0)

Purpose: My face images will be used only to create an encrypted face template that records my attendance in the courses I am enrolled in.
Collection: At least 10 images are captured under supervision. Images are processed in memory on the classroom laptop and are not stored.
Storage: Only an encrypted numeric template is stored, in a database hosted by Neon (PostgreSQL) over TLS; the encryption key is kept separately.
Retention: The template is deleted at the end of the course (date: __________) unless I agree otherwise in writing.
Withdrawal: I may withdraw consent at any time by informing the course administrator. Withdrawal takes effect immediately for recognition.
Alternative: Participation is voluntary. Refusing or withdrawing carries no penalty; my attendance will be recorded manually.
Rights: I may ask for correction of attendance records and deletion of my biometric data.

Student name: ____________________  Roll number: __________
Signature: ____________________  Date: __________
Consent reference (filled by admin): __________`;

function NewDeletionDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [deb, setDeb] = useState("");
  const [studentId, setStudentId] = useState("");
  const [scope, setScope] = useState<"BIOMETRIC" | "FULL">("BIOMETRIC");
  const [reason, setReason] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDeb(search.trim()), 300);
    return () => window.clearTimeout(t);
  }, [search]);
  const q = { search: deb, page: 1, pageSize: 20 };
  const students = useQuery({ queryKey: qk.students(q), queryFn: () => api.students.list(q), enabled: open });
  const mut = useMutation({
    mutationFn: () => api.privacy.createDeletion({ studentId, scope, reason: reason.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.deletions });
      toast.success("Deletion request created", "Review and execute it from the list.");
      setStudentId(""); setReason(""); setSearch("");
      onClose();
    },
    onError: (e) => toast.error("Could not create request", errorMessage(e)),
  });
  return (
    <Dialog open={open} onClose={onClose} title="New deletion request"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!studentId || reason.trim().length < 3} loading={mut.isPending} onClick={() => mut.mutate()}>Create request</Button></>}>
      <div className="space-y-4">
        <Field label="Find student" htmlFor="del-search"><Input id="del-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or roll number" /></Field>
        <Field label="Student" htmlFor="del-student" required>
          <Select id="del-student" value={studentId} onChange={(e) => setStudentId(e.target.value)}>
            <option value="">Select…</option>
            {students.data?.items.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.rollNumber})</option>)}
          </Select>
        </Field>
        <fieldset>
          <legend className="label">Scope</legend>
          <div className="space-y-2">
            <label className="flex items-start gap-2.5 rounded-control border border-border p-3 text-sm">
              <input type="radio" name="scope" checked={scope === "BIOMETRIC"} onChange={() => setScope("BIOMETRIC")} className="mt-0.5 accent-[rgb(225_29_72)]" />
              <span><strong className="block text-text">Biometric only</strong><span className="text-text-muted">Delete face template, caches and temporary frames; withdraw consent. Attendance records kept.</span></span>
            </label>
            <label className="flex items-start gap-2.5 rounded-control border border-border p-3 text-sm">
              <input type="radio" name="scope" checked={scope === "FULL"} onChange={() => setScope("FULL")} className="mt-0.5 accent-[rgb(225_29_72)]" />
              <span><strong className="block text-text">Full student data</strong><span className="text-text-muted">Biometric deletion plus personal data, under approved institutional policy. A non-biometric audit reference is kept.</span></span>
            </label>
          </div>
        </fieldset>
        <Field label="Reason" htmlFor="del-reason" required><Textarea id="del-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Student request received in writing on …" /></Field>
      </div>
    </Dialog>
  );
}

export default function PrivacyPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("consents");
  const [creating, setCreating] = useState(false);
  const [executing, setExecuting] = useState<DeletionRequestOut | null>(null);
  const consents = useQuery({ queryKey: qk.consents, queryFn: api.privacy.consents });
  const deletions = useQuery({ queryKey: qk.deletions, queryFn: api.privacy.deletionRequests });
  const settings = useQuery({ queryKey: qk.settings, queryFn: api.settings.get });
  const exec = useMutation({
    mutationFn: (id: string) => api.privacy.executeDeletion(id),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: qk.deletions });
      qc.invalidateQueries({ queryKey: qk.consents });
      qc.invalidateQueries({ queryKey: ["students"] });
      toast.success("Deletion executed", `Outcome recorded for ${r.studentRef}.`);
      setExecuting(null);
    },
    onError: (e) => { toast.error("Deletion failed", errorMessage(e)); setExecuting(null); },
  });
  const overdue = consents.data?.filter((c) => c.retentionOverdue && c.hasTemplate).length ?? 0;

  return (
    <>
      <PageHeader title="Privacy center" subtitle="Consent registry, retention, deletion and policy. Biometric data is minimised, encrypted and deletable." actions={<Button variant="primary" icon={<Trash2 className="h-4 w-4" aria-hidden />} onClick={() => setCreating(true)}>New deletion request</Button>} />
      {overdue > 0 && <Banner tone="warning" className="mb-6"><strong>{overdue} template(s) are past their retention date.</strong> Create biometric deletion requests for them.</Banner>}
      <Tabs<Tab> label="Privacy sections" value={tab} onChange={setTab} tabs={[
        { id: "consents", label: "Consent registry", count: consents.data?.length },
        { id: "deletions", label: "Deletion requests", count: deletions.data?.filter((d) => d.status === "REQUESTED").length },
        { id: "policy", label: "Policy & templates" },
      ]} />

      {tab === "consents" && (
        <Card bodyClassName="p-0">
          {consents.isError ? <ErrorState error={consents.error} onRetry={() => consents.refetch()} /> : !consents.data ? <SkeletonRows className="p-4" /> : consents.data.length === 0 ? (
            <EmptyState icon={<ShieldCheck className="h-5 w-5" aria-hidden />} title="No consents recorded" body="Consent is recorded per student before enrollment." />
          ) : (
            <TableWrap label="Consent registry">
              <table className="table-base min-w-[920px]">
                <thead><tr><th scope="col">Student</th><th scope="col">Reference</th><th scope="col">Policy</th><th scope="col">Granted</th><th scope="col">Retain until</th><th scope="col">Status</th><th scope="col">Template</th></tr></thead>
                <tbody>{consents.data.map((c) => (
                  <tr key={c.studentId + c.consentReference}>
                    <td><Link to={`/students/${c.studentId}`} className="font-semibold text-text hover:underline">{c.name}</Link> <span className="font-mono text-xs text-text-muted">{c.rollNumber}</span></td>
                    <td className="font-mono">{c.consentReference}</td>
                    <td className="font-mono">{c.policyVersion}</td>
                    <td className="font-mono text-xs">{fmtDate(c.grantedAt)}</td>
                    <td className="font-mono text-xs">{fmtDate(c.retentionUntil)} {c.retentionOverdue && <StatusChip status="OVERDUE" className="ml-1" />}</td>
                    <td><StatusChip status={c.withdrawnAt ? "CONSENT_WITHDRAWN" : "CONSENT_ACTIVE"} /></td>
                    <td>{c.hasTemplate ? <StatusChip status="ENROLLED" label="Stored (encrypted)" /> : <span className="text-text-muted">None</span>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      )}

      {tab === "deletions" && (
        <Card bodyClassName="p-0">
          {deletions.isError ? <ErrorState error={deletions.error} onRetry={() => deletions.refetch()} /> : !deletions.data ? <SkeletonRows className="p-4" /> : deletions.data.length === 0 ? (
            <EmptyState title="No deletion requests" action={<Button variant="primary" onClick={() => setCreating(true)}>New deletion request</Button>} />
          ) : (
            <TableWrap label="Deletion requests">
              <table className="table-base min-w-[900px]">
                <thead><tr><th scope="col">Requested</th><th scope="col">Student ref</th><th scope="col">Scope</th><th scope="col">Reason</th><th scope="col">Status</th><th scope="col">Outcome</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>{deletions.data.map((d) => (
                  <tr key={d.id}>
                    <td className="font-mono text-xs">{fmtDateTime(d.requestedAt)}</td>
                    <td className="font-mono">{d.studentRef}</td>
                    <td>{humanize(d.scope)}</td>
                    <td className="max-w-[240px] truncate" title={d.reason ?? ""}>{d.reason ?? "—"}</td>
                    <td><StatusChip status={d.status} /></td>
                    <td className="max-w-[260px] text-xs">{d.outcome ? Object.entries(d.outcome).map(([k, v]) => `${humanize(k)}: ${String(v)}`).join(" · ") : "—"}{d.completedAt && <span className="block font-mono text-text-muted">{fmtDateTime(d.completedAt)}</span>}</td>
                    <td className="text-right">{d.status === "REQUESTED" && <Button size="sm" variant="danger" onClick={() => setExecuting(d)}>Execute</Button>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      )}

      {tab === "policy" && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <Card title="Data handling policy">
            <div className="space-y-3 text-sm leading-relaxed text-text-secondary">
              <p><strong className="text-text">Minimisation.</strong> No raw photos or video are stored. Camera frames are processed in memory on the classroom laptop and never sent to third-party services.</p>
              <p><strong className="text-text">Encryption.</strong> Face templates are encrypted with AES-GCM; the key is held outside the database. Encryption at rest does not protect against a compromised running engine.</p>
              <p><strong className="text-text">Retention.</strong> Templates are deleted at the end of the course (default retention {settings.data?.retentionDays ?? "—"} days) unless written consent and approved policy specify otherwise.</p>
              <p><strong className="text-text">Backups.</strong> Neon keeps point-in-time history for its configured retention window. Deleted records may persist in that history until it expires; deletion is not instantaneous in every backup.</p>
              <p><strong className="text-text">Manual fallback.</strong> Any student may decline biometrics or fail a challenge and be marked manually by the teacher. Refusal carries no penalty. Suspected spoofs are reviewed by a person and are never treated as proof of misconduct.</p>
              <p><strong className="text-text">Appeals.</strong> Students may request correction through their teacher; every correction requires a reason and is audited.</p>
            </div>
          </Card>
          <Card title="Consent form template" actions={
            <>
              <Button size="sm" icon={<Copy className="h-4 w-4" aria-hidden />} onClick={() => navigator.clipboard?.writeText(CONSENT_TEMPLATE).then(() => toast.success("Copied to clipboard"), () => toast.error("Clipboard unavailable"))}>Copy</Button>
              <a className="inline-flex h-9 items-center gap-1.5 rounded-control border border-border bg-surface-raised px-3 text-[13px] font-semibold hover:border-text-muted/60" download="smartattend-consent-template.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(CONSENT_TEMPLATE)}`}><FileText className="h-4 w-4" aria-hidden />Export</a>
            </>
          }>
            <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap rounded-control border border-border bg-canvas p-4 font-mono text-xs leading-relaxed text-text-secondary">{CONSENT_TEMPLATE}</pre>
          </Card>
        </div>
      )}

      <NewDeletionDialog open={creating} onClose={() => setCreating(false)} />
      <ConfirmDialog
        open={!!executing}
        onClose={() => setExecuting(null)}
        onConfirm={() => executing && exec.mutate(executing.id)}
        loading={exec.isPending}
        destructive
        typeToConfirm="DELETE"
        title={`Execute ${executing ? humanize(executing.scope).toLowerCase() : ""} deletion?`}
        confirmLabel="Delete permanently"
        body={<p>This permanently deletes {executing?.scope === "FULL" ? "the student's personal and biometric data" : "the face template, decrypted caches and temporary frames"} for <span className="font-mono text-text">{executing?.studentRef}</span>. It cannot be undone. Retained Neon backup history expires on its own schedule.</p>}
      />
    </>
  );
}
