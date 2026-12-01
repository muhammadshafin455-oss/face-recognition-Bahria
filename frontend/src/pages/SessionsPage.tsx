import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock, ScanFace } from "lucide-react";
import { api, qk } from "@/api/endpoints";
import { useAuth } from "@/auth/AuthProvider";
import { Button } from "@/components/ui/Button";
import { Card, Input, PageHeader, Pagination, Select, TableWrap } from "@/components/ui/Layout";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import { StatusChip } from "@/components/ui/StatusChip";
import { fmtDateTime } from "@/lib/format";

export default function SessionsPage() {
  const nav = useNavigate();
  const { hasRole } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const [courseId, setCourseId] = useState("");
  const [status, setStatus] = useState("");
  const [teacherId, setTeacherId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 25;
  useEffect(() => setPage(1), [courseId, status, teacherId, from, to]);

  const q = { courseId, status, teacherId, from, to, page, pageSize };
  const list = useQuery({ queryKey: qk.sessions(q), queryFn: () => api.sessions.list(q), placeholderData: (p) => p });
  const courses = useQuery({ queryKey: qk.courses(true), queryFn: () => api.courses.list(true) });
  const teachers = useQuery({ queryKey: qk.users("TEACHER"), queryFn: () => api.users.list("TEACHER"), enabled: isAdmin });

  return (
    <>
      <PageHeader
        title="Sessions"
        subtitle="Attendance sessions with roster snapshots, sources and review status."
        actions={<Button variant="primary" icon={<ScanFace className="h-4 w-4" aria-hidden />} onClick={() => nav("/attendance/live")}>Start attendance</Button>}
      />
      <Card bodyClassName="p-0">
        <div className="grid grid-cols-1 gap-3 border-b border-border p-4 sm:grid-cols-2 xl:grid-cols-5">
          <label><span className="label">Course</span>
            <Select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
              <option value="">All courses</option>
              {courses.data?.map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}
            </Select>
          </label>
          <label><span className="label">Status</span>
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Any status</option>
              <option value="ACTIVE">Active</option>
              <option value="CLOSED">Closed</option>
            </Select>
          </label>
          {isAdmin && (
            <label><span className="label">Teacher</span>
              <Select value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
                <option value="">Any teacher</option>
                {teachers.data?.map((t) => <option key={t.id} value={t.id}>{t.fullName}</option>)}
              </Select>
            </label>
          )}
          <label><span className="label">From</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label><span className="label">To</span><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : !list.data ? (
          <SkeletonRows rows={8} className="p-4" />
        ) : list.data.items.length === 0 ? (
          <EmptyState icon={<CalendarClock className="h-5 w-5" aria-hidden />} title="No sessions found" body="Adjust filters, or start a live session." action={<Button variant="primary" onClick={() => nav("/attendance/live")}>Start attendance</Button>} />
        ) : (
          <>
            <TableWrap label="Sessions">
              <table className="table-base min-w-[860px]">
                <thead>
                  <tr><th scope="col">Started</th><th scope="col">Course</th><th scope="col">Teacher</th><th scope="col">Status</th><th scope="col" className="text-right">Present</th><th scope="col" className="text-right">Absent</th><th scope="col" className="text-right">Pending review</th><th scope="col"><span className="sr-only">Actions</span></th></tr>
                </thead>
                <tbody>
                  {list.data.items.map((s) => (
                    <tr key={s.id}>
                      <td className="font-mono text-xs"><Link to={`/sessions/${s.id}`} className="text-text hover:underline">{fmtDateTime(s.startedAt)}</Link></td>
                      <td><span className="font-mono text-xs text-text-muted">{s.course.code}</span> {s.course.name}</td>
                      <td>{s.teacherName}</td>
                      <td><StatusChip status={s.status === "ACTIVE" && s.paused ? "PAUSED" : s.status} /></td>
                      <td className="text-right font-mono">{s.counts.present}/{s.counts.roster}</td>
                      <td className="text-right font-mono">{s.counts.absent}</td>
                      <td className="text-right font-mono">{s.counts.pendingReviews}</td>
                      <td className="text-right">
                        {s.status === "ACTIVE" ? (
                          <Link to={`/attendance/live?session=${s.id}`} className="text-xs font-semibold text-brand-text hover:underline">Open live</Link>
                        ) : (
                          <Link to={`/sessions/${s.id}`} className="text-xs font-semibold text-brand-text hover:underline">Details</Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            <Pagination page={page} pageSize={pageSize} total={list.data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}
