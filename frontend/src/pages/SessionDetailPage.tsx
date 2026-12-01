import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardCheck, Download, Pencil, ScanFace } from "lucide-react";
import { ApiError, errorMessage } from "@/api/client";
import { api, qk } from "@/api/endpoints";
import type { SessionAttendanceRow } from "@/api/types";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Card, DefinitionList, Field, KpiCard, PageHeader, Select, TableWrap, Textarea } from "@/components/ui/Layout";
import { Banner, EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import { StatusChip } from "@/components/ui/StatusChip";
import { useToast } from "@/components/ui/Toast";
import { fmtDateTime, humanize } from "@/lib/format";

function CorrectionDialog({ sessionId, row, onClose }: { sessionId: string; row: SessionAttendanceRow | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState<"PRESENT" | "ABSENT">(row?.status === "PRESENT" ? "ABSENT" : "PRESENT");
  const [reason, setReason] = useState("");
  const [conflict, setConflict] = useState(false);
  const mut = useMutation({
    mutationFn: () => api.sessions.mark(sessionId, row!.studentId, { status, reason: reason.trim(), expectedVersion: row!.version }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.session(sessionId) });
      toast.success("Attendance updated", `${row!.name}: ${humanize(status)}. The correction is audited.`);
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) {
        setConflict(true);
        qc.invalidateQueries({ queryKey: qk.session(sessionId) });
      } else toast.error("Could not update attendance", errorMessage(e));
    },
  });
  if (!row) return null;
  return (
    <Dialog
      open
      onClose={onClose}
      title={row.status === "UNMARKED" ? "Mark attendance" : "Correct attendance"}
      description={<>{row.name} <span className="font-mono">({row.rollNumber})</span> — currently <strong className="text-text">{humanize(row.status)}</strong></>}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={reason.trim().length < 3 || conflict} loading={mut.isPending} onClick={() => mut.mutate()}>Save</Button></>}
    >
      {conflict && <Banner tone="warning" className="mb-4">This record was changed by someone else. Close this dialog and reopen it from the refreshed list.</Banner>}
      <div className="space-y-4">
        <Field label="New status" htmlFor="corr-status" required>
          <Select id="corr-status" value={status} onChange={(e) => setStatus(e.target.value as "PRESENT" | "ABSENT")}>
            <option value="PRESENT">Present</option>
            <option value="ABSENT">Absent</option>
          </Select>
        </Field>
        <Field label="Reason" htmlFor="corr-reason" required hint="Required for every manual mark or correction; stored with actor and time.">
          <Textarea id="corr-reason" value={reason} onChange={(e) => setReason(e.target.value)} data-autofocus />
        </Field>
      </div>
    </Dialog>
  );
}

export default function SessionDetailPage() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const [editing, setEditing] = useState<SessionAttendanceRow | null>(null);
  const [filter, setFilter] = useState("");
  const q = useQuery({ queryKey: qk.session(id), queryFn: () => api.sessions.get(id) });

  if (q.isError) return <div className="card"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  if (!q.data) return <SkeletonRows rows={8} />;
  const s = q.data;
  const rows = filter ? s.attendance.filter((a) => a.status === filter) : s.attendance;

  return (
    <>
      <PageHeader
        eyebrow={<span className="font-mono">{s.course.code}</span>}
        title={`${s.course.name}`}
        subtitle={<span className="flex flex-wrap items-center gap-2"><StatusChip status={s.status} /><span className="font-mono text-xs">{fmtDateTime(s.startedAt)}{s.closedAt ? ` → ${fmtDateTime(s.closedAt)}` : ""}</span></span>}
        actions={
          <>
            {s.status === "ACTIVE" && <Button variant="primary" icon={<ScanFace className="h-4 w-4" aria-hidden />} onClick={() => nav(`/attendance/live?session=${s.id}`)}>Open live view</Button>}
            {s.counts.pendingReviews > 0 && <Button icon={<ClipboardCheck className="h-4 w-4" aria-hidden />} onClick={() => nav(`/reviews?sessionId=${s.id}`)}>Reviews ({s.counts.pendingReviews})</Button>}
            <a href={api.sessions.csvUrl(s.id)} className="inline-flex h-10 items-center gap-2 rounded-control border border-border bg-surface-raised px-4 text-sm font-semibold hover:border-text-muted/60" download>
              <Download className="h-4 w-4" aria-hidden />Export CSV
            </a>
          </>
        }
      />
      {s.status === "CLOSED" && s.counts.pendingReviews > 0 && (
        <Banner tone="warning" className="mb-6">{s.counts.pendingReviews} review item(s) remain unresolved for this closed session. <Link to={`/reviews?sessionId=${s.id}`} className="font-semibold underline">Resolve them</Link>.</Banner>
      )}
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard label="Roster snapshot" value={s.counts.roster} />
        <KpiCard label="Present" value={s.counts.present} />
        <KpiCard label="Absent" value={s.counts.absent} />
        <KpiCard label={s.status === "ACTIVE" ? "Unmarked" : "Pending review"} value={s.status === "ACTIVE" ? s.counts.unmarked : s.counts.pendingReviews} />
      </div>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <Card className="xl:col-span-9" title="Attendance" bodyClassName="p-0" actions={
          <Select aria-label="Filter by status" value={filter} onChange={(e) => setFilter(e.target.value)} className="h-9 w-40">
            <option value="">All statuses</option>
            <option value="PRESENT">Present</option>
            <option value="ABSENT">Absent</option>
            <option value="UNMARKED">Unmarked</option>
          </Select>
        }>
          {rows.length === 0 ? <EmptyState title="No rows" /> : (
            <TableWrap label="Session attendance">
              <table className="table-base min-w-[760px]">
                <thead><tr><th scope="col">Student</th><th scope="col">Roll number</th><th scope="col">Status</th><th scope="col">Source</th><th scope="col">Marked at</th><th scope="col">Review</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {rows.map((a) => (
                    <tr key={a.studentId}>
                      <td><Link to={`/students/${a.studentId}`} className="font-semibold text-text hover:underline">{a.name}</Link></td>
                      <td className="font-mono">{a.rollNumber}</td>
                      <td><span className="flex items-center gap-1.5"><StatusChip status={a.status} />{a.corrected && <span className="text-[11px] text-text-muted">(corrected)</span>}</span></td>
                      <td>{a.source ? humanize(a.source) : "—"}</td>
                      <td className="font-mono text-xs">{fmtDateTime(a.markedAt)}</td>
                      <td>{a.pendingReview ? <StatusChip status="PENDING" /> : <span className="text-text-muted">—</span>}</td>
                      <td className="text-right"><IconButton label={`Mark or correct ${a.name}`} onClick={() => setEditing(a)}><Pencil className="h-4 w-4" aria-hidden /></IconButton></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>
        <Card className="xl:col-span-3" title="Session metadata">
          <DefinitionList items={[
            { term: "Teacher", value: s.teacherName },
            { term: "Liveness", value: humanize(s.livenessMode) },
            { term: "Config version", value: <span className="font-mono">{s.configVersion ?? "—"}</span> },
            { term: "Session ID", value: <span className="break-all font-mono text-xs">{s.id}</span> },
          ]} />
          <p className="mt-4 text-xs text-text-muted">Only verified recognition or a teacher's manual decision can create a Present record. Each student has at most one record per session.</p>
        </Card>
      </div>
      {editing && <CorrectionDialog key={editing.studentId + String(editing.version)} sessionId={s.id} row={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
