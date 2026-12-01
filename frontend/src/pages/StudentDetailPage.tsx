import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Ban, FileSignature, Pencil, ScanFace, ShieldCheck, Trash2 } from "lucide-react";
import { errorMessage } from "@/api/client";
import { api, qk } from "@/api/endpoints";
import type { StudentDetailOut } from "@/api/types";
import { useAuth } from "@/auth/AuthProvider";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, Dialog } from "@/components/ui/Dialog";
import { Avatar, Card, DefinitionList, Field, Input, PageHeader, TableWrap, Tabs, Textarea } from "@/components/ui/Layout";
import { Banner, EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import { StatusChip } from "@/components/ui/StatusChip";
import { useToast } from "@/components/ui/Toast";
import { fmtDate, fmtDateTime, humanize, todayISODate } from "@/lib/format";
import { studentSchema, StudentFormFields, type StudentForm } from "./StudentsPage";

type Tab = "overview" | "courses" | "attendance" | "consent";

const consentSchema = z
  .object({
    consentReference: z.string().trim().min(1, "Reference to the signed form is required").max(120),
    policyVersion: z.string().trim().min(1, "Policy version is required").max(40),
    grantedAt: z.string().min(1, "Date is required"),
    retentionUntil: z.string().min(1, "Retention date is required"),
    confirm: z.literal(true, { errorMap: () => ({ message: "Confirm the written form was signed" }) }),
  })
  .refine((v) => v.retentionUntil > v.grantedAt, { path: ["retentionUntil"], message: "Retention must end after consent was granted" });
type ConsentForm = z.infer<typeof consentSchema>;

function endOfSemester(): string {
  const d = new Date();
  d.setMonth(d.getMonth() + 5);
  return d.toISOString().slice(0, 10);
}

function ConsentDialog({ student, open, onClose }: { student: StudentDetailOut; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const form = useForm<ConsentForm>({
    resolver: zodResolver(consentSchema),
    defaultValues: { consentReference: "", policyVersion: "v1.0", grantedAt: todayISODate(), retentionUntil: endOfSemester(), confirm: undefined as unknown as true },
  });
  const { register, formState: { errors } } = form;
  const mut = useMutation({
    mutationFn: (v: ConsentForm) =>
      api.students.addConsent(student.id, {
        consentReference: v.consentReference,
        policyVersion: v.policyVersion,
        grantedAt: new Date(v.grantedAt + "T00:00:00").toISOString(),
        retentionUntil: new Date(v.retentionUntil + "T23:59:59").toISOString(),
      }),
    onSuccess: (d) => {
      qc.setQueryData(qk.student(student.id), d);
      qc.invalidateQueries({ queryKey: ["students"] });
      toast.success("Consent recorded", "The student can now be enrolled.");
      onClose();
    },
    onError: (e) => toast.error("Could not record consent", errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Record written consent"
      description="Record a reference to the signed paper/PDF form. The form itself is not uploaded."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={mut.isPending} onClick={form.handleSubmit((v) => mut.mutate(v))}>Record consent</Button>
        </>
      }
    >
      <form className="grid grid-cols-1 gap-4 sm:grid-cols-2" noValidate onSubmit={form.handleSubmit((v) => mut.mutate(v))}>
        <Field label="Consent form reference" htmlFor="c-ref" error={errors.consentReference?.message} required hint="e.g. CF-2026-014">
          <Input id="c-ref" className="font-mono" {...register("consentReference")} />
        </Field>
        <Field label="Policy version" htmlFor="c-pol" error={errors.policyVersion?.message} required>
          <Input id="c-pol" className="font-mono" {...register("policyVersion")} />
        </Field>
        <Field label="Granted on" htmlFor="c-granted" error={errors.grantedAt?.message} required>
          <Input id="c-granted" type="date" {...register("grantedAt")} />
        </Field>
        <Field label="Retain biometric data until" htmlFor="c-ret" error={errors.retentionUntil?.message} required hint="Default: end of course">
          <Input id="c-ret" type="date" {...register("retentionUntil")} />
        </Field>
        <label className="flex items-start gap-2.5 text-sm text-text-secondary sm:col-span-2">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[rgb(225_29_72)]" {...register("confirm")} />
          <span>
            The student signed the written consent form explaining purpose, collection, retention and withdrawal, and was told refusal carries no
            penalty and a manual attendance alternative exists.
            {errors.confirm && <span className="mt-1 block text-xs text-danger">{errors.confirm.message}</span>}
          </span>
        </label>
      </form>
    </Dialog>
  );
}

function WithdrawDialog({ student, open, onClose }: { student: StudentDetailOut; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState("");
  const mut = useMutation({
    mutationFn: () => api.students.withdrawConsent(student.id, { reason }),
    onSuccess: (d) => {
      qc.setQueryData(qk.student(student.id), d);
      qc.invalidateQueries({ queryKey: ["students"] });
      toast.success("Consent withdrawn", "The student is excluded from recognition immediately.");
      onClose();
    },
    onError: (e) => toast.error("Could not withdraw consent", errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Withdraw consent"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={reason.trim().length < 3} loading={mut.isPending} onClick={() => mut.mutate()}>Withdraw consent</Button>
        </>
      }
    >
      <p className="mb-4 text-sm text-text-secondary">
        {student.name} will be excluded from face matching immediately and cached templates are cleared. Use the Privacy center to delete the stored template.
      </p>
      <Field label="Reason" htmlFor="w-reason" required>
        <Textarea id="w-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Dialog>
  );
}

function EditStudentDialog({ student, open, onClose }: { student: StudentDetailOut; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const courses = useQuery({ queryKey: qk.courses(false), queryFn: () => api.courses.list(false), enabled: open });
  const form = useForm<StudentForm>({
    resolver: zodResolver(studentSchema),
    values: { name: student.name, rollNumber: student.rollNumber, email: student.email ?? "", courseIds: student.courses.map((c) => c.id) },
  });
  const mut = useMutation({
    mutationFn: (v: StudentForm) => api.students.patch(student.id, { ...v, email: v.email || null }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.student(student.id) });
      qc.invalidateQueries({ queryKey: ["students"] });
      toast.success("Student updated");
      onClose();
    },
    onError: (e) => toast.error("Could not update student", errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Edit student"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={mut.isPending} onClick={form.handleSubmit((v) => mut.mutate(v))}>Save changes</Button>
        </>
      }
    >
      <form noValidate onSubmit={form.handleSubmit((v) => mut.mutate(v))}>
        <StudentFormFields form={form} courses={courses.data} />
      </form>
    </Dialog>
  );
}

export default function StudentDetailPage() {
  const { id = "" } = useParams();
  const { hasRole } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("overview");
  const [dialog, setDialog] = useState<null | "consent" | "withdraw" | "edit" | "delete">(null);
  const q = useQuery({ queryKey: qk.student(id), queryFn: () => api.students.get(id) });

  const delMut = useMutation({
    mutationFn: () => api.privacy.createDeletion({ studentId: id, scope: "BIOMETRIC", reason: "Biometric deletion initiated from student profile" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.deletions });
      toast.success("Deletion request created", "Execute it from the Privacy center.");
      setDialog(null);
      nav("/privacy");
    },
    onError: (e) => toast.error("Could not create deletion request", errorMessage(e)),
  });

  if (q.isError) return <div className="card"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  if (!q.data) return <SkeletonRows rows={8} />;
  const s = q.data;
  const activeConsent = s.consents.find((c) => !c.withdrawnAt) ?? null;
  const canEnroll = isAdmin && !!activeConsent && s.status !== "DELETED";

  return (
    <>
      <PageHeader
        title={s.name}
        eyebrow={<span className="font-mono">{s.rollNumber}</span>}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <StatusChip status={s.status} />
            <StatusChip status={`CONSENT_${s.consent}`} />
            {s.biometricStatus === "EXPIRED" && <StatusChip status="EXPIRED" label="Template expired" />}
          </span>
        }
        actions={
          isAdmin && (
            <>
              <Button icon={<Pencil className="h-4 w-4" aria-hidden />} onClick={() => setDialog("edit")}>Edit</Button>
              {canEnroll && (
                <Button variant="primary" icon={<ScanFace className="h-4 w-4" aria-hidden />} onClick={() => nav(`/students/${s.id}/enroll`)}>
                  {s.template ? "Re-enroll face" : "Enroll face"}
                </Button>
              )}
            </>
          )
        }
      />
      <Tabs<Tab>
        label="Student sections"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "overview", label: "Overview" },
          { id: "courses", label: "Courses", count: s.courses.length },
          { id: "attendance", label: "Attendance history", count: s.attendanceHistory.length },
          { id: "consent", label: "Consent & biometrics" },
        ]}
      />

      {tab === "overview" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2" title="Profile">
            <div className="mb-5 flex items-center gap-4">
              <Avatar name={s.name} className="h-14 w-14 text-base" />
              <div>
                <p className="font-display text-lg font-semibold">{s.name}</p>
                <p className="font-mono text-sm text-text-muted">{s.rollNumber}</p>
              </div>
            </div>
            <DefinitionList
              items={[
                { term: "Email", value: s.email ?? "—" },
                { term: "Status", value: humanize(s.status) },
                { term: "Created", value: fmtDateTime(s.createdAt) },
                { term: "Last attendance", value: fmtDateTime(s.lastAttendanceAt) },
              ]}
            />
          </Card>
          <Card title="Next step">
            {s.consent !== "ACTIVE" ? (
              <p className="text-sm text-text-secondary">Written consent must be recorded before any face capture. Without consent, the student uses manual attendance.</p>
            ) : !s.template ? (
              <p className="text-sm text-text-secondary">Consent is on file. Enroll at least 10 varied images to create an encrypted template.</p>
            ) : (
              <p className="text-sm text-text-secondary">Enrolled and eligible for live recognition in rostered courses.</p>
            )}
            {isAdmin && s.consent !== "ACTIVE" && s.status !== "DELETED" && (
              <Button className="mt-4" variant="primary" size="sm" icon={<FileSignature className="h-4 w-4" aria-hidden />} onClick={() => setDialog("consent")}>
                Record consent
              </Button>
            )}
          </Card>
        </div>
      )}

      {tab === "courses" && (
        <Card bodyClassName="p-0">
          {s.courses.length === 0 ? (
            <EmptyState title="Not in any course" body={isAdmin ? "Edit the student or add them from a course roster." : undefined} />
          ) : (
            <ul className="divide-y divide-border/60">
              {s.courses.map((c) => (
                <li key={c.id}>
                  <Link to={`/courses/${c.id}`} className="flex items-center justify-between px-5 py-3 hover:bg-surface-raised/60">
                    <span><span className="mr-2 font-mono text-xs text-text-muted">{c.code}</span>{c.name}</span>
                    <span className="text-xs text-brand-text">Open</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {tab === "attendance" && (
        <Card bodyClassName="p-0">
          {s.attendanceHistory.length === 0 ? (
            <EmptyState title="No attendance history" />
          ) : (
            <TableWrap label="Attendance history">
              <table className="table-base min-w-[640px]">
                <thead><tr><th scope="col">Session</th><th scope="col">Course</th><th scope="col">Status</th><th scope="col">Source</th><th scope="col">Marked at</th></tr></thead>
                <tbody>
                  {s.attendanceHistory.map((h) => (
                    <tr key={h.sessionId}>
                      <td><Link to={`/sessions/${h.sessionId}`} className="font-mono text-xs text-text hover:underline">{fmtDateTime(h.startedAt)}</Link></td>
                      <td className="font-mono">{h.courseCode}</td>
                      <td><StatusChip status={h.status} /></td>
                      <td>{h.source ? humanize(h.source) : "—"}</td>
                      <td className="font-mono text-xs">{fmtDateTime(h.markedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      )}

      {tab === "consent" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card
            title="Consent record"
            actions={
              isAdmin && s.status !== "DELETED" && (activeConsent ? (
                <Button size="sm" variant="danger" icon={<Ban className="h-4 w-4" aria-hidden />} onClick={() => setDialog("withdraw")}>Withdraw</Button>
              ) : (
                <Button size="sm" variant="primary" icon={<FileSignature className="h-4 w-4" aria-hidden />} onClick={() => setDialog("consent")}>Record consent</Button>
              ))
            }
          >
            {s.consents.length === 0 ? (
              <p className="text-sm text-text-muted">No consent has been recorded.</p>
            ) : (
              <ul className="space-y-3">
                {s.consents.map((c) => (
                  <li key={c.id} className="rounded-control border border-border p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="font-mono text-sm">{c.consentReference}</span>
                      <StatusChip status={c.withdrawnAt ? "CONSENT_WITHDRAWN" : "CONSENT_ACTIVE"} />
                    </div>
                    <DefinitionList
                      items={[
                        { term: "Policy", value: c.policyVersion },
                        { term: "Granted", value: fmtDate(c.grantedAt) },
                        { term: "Retain until", value: fmtDate(c.retentionUntil) },
                        { term: "Withdrawn", value: fmtDate(c.withdrawnAt) },
                      ]}
                    />
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card
            title="Biometric template"
            actions={isAdmin && s.template && <Button size="sm" variant="danger" icon={<Trash2 className="h-4 w-4" aria-hidden />} onClick={() => setDialog("delete")}>Delete template</Button>}
          >
            <Banner tone="info" icon={<ShieldCheck className="h-4 w-4" aria-hidden />} className="mb-4">
              Templates are encrypted (AES-GCM) with a key held outside the database. Embedding values and face images are never shown.
            </Banner>
            {s.template ? (
              <DefinitionList
                items={[
                  { term: "Model version", value: <span className="font-mono">{s.template.modelVersion}</span> },
                  { term: "Images aggregated", value: <span className="font-mono">{s.template.imageCount}</span> },
                  { term: "Created", value: fmtDateTime(s.template.createdAt) },
                  { term: "Expires", value: fmtDateTime(s.template.expiresAt) },
                ]}
              />
            ) : (
              <p className="text-sm text-text-muted">No active template.</p>
            )}
          </Card>
        </div>
      )}

      {isAdmin && (
        <>
          <ConsentDialog student={s} open={dialog === "consent"} onClose={() => setDialog(null)} />
          <WithdrawDialog student={s} open={dialog === "withdraw"} onClose={() => setDialog(null)} />
          <EditStudentDialog student={s} open={dialog === "edit"} onClose={() => setDialog(null)} />
          <ConfirmDialog
            open={dialog === "delete"}
            onClose={() => setDialog(null)}
            onConfirm={() => delMut.mutate()}
            loading={delMut.isPending}
            destructive
            title="Request biometric deletion"
            confirmLabel="Create deletion request"
            body={<p>This creates a biometric deletion request for {s.name}. An administrator then executes it in the Privacy center, which removes the template and caches. Attendance records are kept.</p>}
          />
        </>
      )}
    </>
  );
}
