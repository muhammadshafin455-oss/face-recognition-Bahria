import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardCheck, Info } from "lucide-react";
import { ApiError, errorMessage } from "@/api/client";
import { api, qk } from "@/api/endpoints";
import type { ReviewOut, ReviewResolveIn } from "@/api/types";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Dialog";
import { Card, DefinitionList, Field, PageHeader, Pagination, Select, TableWrap, Textarea } from "@/components/ui/Layout";
import { Banner, EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import { StatusChip } from "@/components/ui/StatusChip";
import { useToast } from "@/components/ui/Toast";
import { fmtDateTime, fmtNum, humanize } from "@/lib/format";

// Must match review_reason values produced by backend/ai_engine/decision.py.
const REASONS = ["AMBIGUOUS_MATCH", "LOW_SIMILARITY", "UNKNOWN", "SUSPECTED_SPOOF", "CHALLENGE_TIMEOUT", "CHALLENGE_FAILED", "LIVENESS_UNCERTAIN"];

function ReviewDrawer({ review, onClose }: { review: ReviewOut | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [action, setAction] = useState<ReviewResolveIn["action"]>("MARK_PRESENT");
  const [studentId, setStudentId] = useState("");
  const [reason, setReason] = useState("");
  const [conflict, setConflict] = useState<string | null>(null);
  const session = useQuery({ queryKey: qk.session(review?.sessionId ?? ""), queryFn: () => api.sessions.get(review!.sessionId), enabled: !!review });

  useEffect(() => {
    setAction("MARK_PRESENT");
    setStudentId(review?.candidateId ?? "");
    setReason("");
    setConflict(null);
  }, [review?.id, review?.candidateId]);

  const mut = useMutation({
    mutationFn: () => api.reviews.resolve(review!.id, { action, studentId: action === "MARK_PRESENT" ? studentId : null, reason: reason.trim(), expectedVersion: review!.version }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["reviews"] });
      qc.invalidateQueries({ queryKey: qk.session(review!.sessionId) });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(action === "MARK_PRESENT" ? "Marked present" : action === "DISMISS" ? "Review dismissed" : "Retry requested");
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) {
        setConflict(e.message || "This item was resolved or changed by someone else.");
        qc.invalidateQueries({ queryKey: ["reviews"] });
      } else toast.error("Could not resolve review", errorMessage(e));
    },
  });

  if (!review) return null;
  const pending = review.status === "PENDING";
  const spoof = review.reason === "SUSPECTED_SPOOF" || (review.livenessResult ?? "").includes("PASSIVE:SPOOF");
  const canSubmit = pending && reason.trim().length >= 3 && (action !== "MARK_PRESENT" || !!studentId) && !conflict;

  return (
    <Drawer
      open
      onClose={onClose}
      title="Review item"
      footer={pending ? <><Button variant="ghost" onClick={onClose}>Close</Button><Button variant="primary" disabled={!canSubmit} loading={mut.isPending} onClick={() => mut.mutate()}>Resolve</Button></> : <Button onClick={onClose}>Close</Button>}
    >
      <div className="space-y-5">
        <div className="flex flex-wrap gap-2"><StatusChip status={review.status} /><StatusChip status={review.reason} label={humanize(review.reason)} tone="warning" /></div>
        {spoof && (
          <Banner tone="info" icon={<Info className="h-4 w-4" aria-hidden />}>
            A suspected spoof is <strong>not</strong> proof of cheating. Verify in person; never treat this as a disciplinary finding.
          </Banner>
        )}
        <DefinitionList items={[
          { term: "Event", value: <span className="break-all font-mono text-xs">{review.decisionEventId}</span> },
          { term: "Time", value: fmtDateTime(review.createdAt) },
          { term: "Course", value: <Link className="font-mono hover:underline" to={`/sessions/${review.sessionId}`}>{review.courseCode}</Link> },
          { term: "Liveness", value: review.livenessResult ? humanize(review.livenessResult) : "—" },
          { term: "Candidate", value: review.candidateName ? `${review.candidateName} (${review.candidateRollNumber})` : "None" },
          { term: "Similarity score", value: <span className="font-mono">{fmtNum(review.score, 3)}</span> },
        ]} />
        <p className="text-xs text-text-muted">Similarity score is not a probability. No image is stored with this item.</p>
        {!pending ? (
          <div className="rounded-control border border-border p-3 text-sm">
            <p className="font-semibold">{humanize(review.resolution)}</p>
            <p className="mt-1 text-text-secondary">{review.resolutionNote}</p>
            <p className="mt-2 text-xs text-text-muted">by {review.reviewerName ?? "—"} · {fmtDateTime(review.resolvedAt)}</p>
          </div>
        ) : (
          <>
            {conflict && <Banner tone="warning">{conflict} The queue has been refreshed.</Banner>}
            <fieldset>
              <legend className="label">Decision</legend>
              <div className="space-y-2">
                {([
                  ["MARK_PRESENT", "Mark present", "I verified this student in person / with manual evidence."],
                  ["DISMISS", "Dismiss", "No reliable identity. Attendance is not changed."],
                  ["REQUEST_RETRY", "Request retry", "Ask the student to try the camera again."],
                ] as const).map(([v, l, d]) => (
                  <label key={v} className="flex cursor-pointer items-start gap-2.5 rounded-control border border-border p-3 has-[:checked]:border-brand/50 has-[:checked]:bg-brand-soft/40">
                    <input type="radio" name="action" value={v} checked={action === v} onChange={() => setAction(v)} className="mt-0.5 accent-[rgb(225_29_72)]" />
                    <span><span className="block text-sm font-semibold">{l}</span><span className="text-xs text-text-muted">{d}</span></span>
                  </label>
                ))}
              </div>
            </fieldset>
            {action === "MARK_PRESENT" && (
              <Field label="Roster student" htmlFor="rv-student" required hint="Choose who you verified — it need not be the suggested candidate.">
                <Select id="rv-student" value={studentId} onChange={(e) => setStudentId(e.target.value)}>
                  <option value="">Select student…</option>
                  {session.data?.attendance.map((a) => <option key={a.studentId} value={a.studentId}>{a.name} ({a.rollNumber}){a.status === "PRESENT" ? " — already present" : ""}</option>)}
                </Select>
              </Field>
            )}
            <Field label="Reason" htmlFor="rv-reason" required>
              <Textarea id="rv-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Verified student ID card in class" />
            </Field>
          </>
        )}
      </div>
    </Drawer>
  );
}

export default function ReviewsPage() {
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState(params.get("status") ?? "PENDING");
  const [reason, setReason] = useState("");
  const [page, setPage] = useState(1);
  const sessionId = params.get("sessionId") ?? "";
  const [open, setOpen] = useState<ReviewOut | null>(null);
  const pageSize = 25;
  useEffect(() => setPage(1), [status, reason, sessionId]);

  const q = { status, reason, sessionId, page, pageSize };
  const list = useQuery({ queryKey: qk.reviews(q), queryFn: () => api.reviews.list(q), placeholderData: (p) => p, refetchInterval: 10_000 });

  return (
    <>
      <PageHeader title="Review queue" subtitle="Low-quality, ambiguous and suspicious decisions are reviewed by a person rather than guessed." />
      <Card bodyClassName="p-0">
        <div className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-end">
          <label className="sm:w-44"><span className="label">Status</span>
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="PENDING">Pending</option>
              <option value="RESOLVED">Resolved</option>
              <option value="DISMISSED">Dismissed</option>
              <option value="">All</option>
            </Select>
          </label>
          <label className="sm:w-56"><span className="label">Reason</span>
            <Select value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Any reason</option>
              {REASONS.map((r) => <option key={r} value={r}>{humanize(r)}</option>)}
            </Select>
          </label>
          {sessionId && (
            <div className="flex items-center gap-2 text-sm text-text-secondary">
              Filtered to one session
              <Button size="sm" variant="ghost" onClick={() => { params.delete("sessionId"); setParams(params); }}>Clear</Button>
            </div>
          )}
        </div>
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : !list.data ? (
          <SkeletonRows rows={8} className="p-4" />
        ) : list.data.items.length === 0 ? (
          <EmptyState icon={<ClipboardCheck className="h-5 w-5" aria-hidden />} title={status === "PENDING" ? "Queue is clear" : "No review items"} body="Uncertain decisions from live sessions appear here." />
        ) : (
          <>
            <TableWrap label="Review items">
              <table className="table-base min-w-[820px]">
                <thead><tr><th scope="col">Time</th><th scope="col">Course</th><th scope="col">Reason</th><th scope="col">Candidate</th><th scope="col" className="text-right">Similarity score</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {list.data.items.map((r) => (
                    <tr key={r.id}>
                      <td className="font-mono text-xs">{fmtDateTime(r.createdAt)}</td>
                      <td className="font-mono">{r.courseCode}</td>
                      <td>{humanize(r.reason)}</td>
                      <td>{r.candidateName ?? <span className="text-text-muted">—</span>}</td>
                      <td className="text-right font-mono">{fmtNum(r.score, 3)}</td>
                      <td><StatusChip status={r.status} /></td>
                      <td className="text-right"><Button size="sm" onClick={() => setOpen(r)}>{r.status === "PENDING" ? "Review" : "View"}</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            <Pagination page={page} pageSize={pageSize} total={list.data.total} onPage={setPage} />
          </>
        )}
      </Card>
      <ReviewDrawer review={open} onClose={() => setOpen(null)} />
    </>
  );
}
