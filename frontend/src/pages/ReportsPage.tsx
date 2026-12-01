import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { BarChart3, Download } from "lucide-react";
import { api, qk } from "@/api/endpoints";
import { CHART, ChartFrame, tooltipStyle } from "@/components/ui/ChartFrame";
import { Card, Input, KpiCard, PageHeader, Select, TableWrap } from "@/components/ui/Layout";
import { EmptyState, ErrorState, Skeleton, SkeletonRows } from "@/components/ui/States";
import { fmtPct } from "@/lib/format";

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}

export default function ReportsPage() {
  const [courseId, setCourseId] = useState("");
  const [studentId, setStudentId] = useState("");
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(daysAgo(0));
  const [includeOpen, setIncludeOpen] = useState(false);
  const q = { courseId, studentId, from, to, includeOpen };
  const report = useQuery({ queryKey: qk.report(q), queryFn: () => api.reports.attendance(q), placeholderData: (p) => p });
  const courses = useQuery({ queryKey: qk.courses(true), queryFn: () => api.courses.list(true) });
  const sq = { courseId, page: 1, pageSize: 200 };
  const students = useQuery({ queryKey: qk.students(sq), queryFn: () => api.students.list(sq) });
  const r = report.data;

  return (
    <>
      <PageHeader
        title="Reports"
        subtitle="Attendance rate = present ÷ eligible finalized opportunities. Open sessions are excluded unless included explicitly."
        actions={
          <a href={api.reports.csvUrl(q)} download className="inline-flex h-10 items-center gap-2 rounded-control bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-hover">
            <Download className="h-4 w-4" aria-hidden />Download CSV
          </a>
        }
      />
      <div className="card mb-6 grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-5">
        <label><span className="label">Course</span>
          <Select value={courseId} onChange={(e) => { setCourseId(e.target.value); setStudentId(""); }}>
            <option value="">All courses</option>
            {courses.data?.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
          </Select>
        </label>
        <label><span className="label">Student</span>
          <Select value={studentId} onChange={(e) => setStudentId(e.target.value)}>
            <option value="">All students</option>
            {students.data?.items.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.rollNumber})</option>)}
          </Select>
        </label>
        <label><span className="label">From</span><Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
        <label><span className="label">To</span><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="flex items-center gap-2 self-end pb-2.5 text-sm text-text-secondary">
          <input type="checkbox" className="h-4 w-4 accent-[rgb(225_29_72)]" checked={includeOpen} onChange={(e) => setIncludeOpen(e.target.checked)} />
          Include open sessions
        </label>
      </div>

      {report.isError ? (
        <div className="card"><ErrorState error={report.error} onRetry={() => report.refetch()} /></div>
      ) : !r ? (
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-6">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-28 rounded-card" />)}</div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
            <KpiCard label="Sessions" value={r.summary.sessions} hint={r.includeOpen ? "incl. open" : "closed only"} />
            <KpiCard label="Opportunities" value={r.summary.opportunities} hint="roster × sessions" />
            <KpiCard label="Present" value={r.summary.present} />
            <KpiCard label="Absent" value={r.summary.absent} />
            <KpiCard label="Pending" value={r.summary.pending} hint="unmarked / under review" />
            <KpiCard label="Attendance rate" value={fmtPct(r.summary.attendanceRate)} hint={`${r.summary.present} / ${r.summary.denominator} finalized`} tone="brand" />
          </div>

          {r.summary.sessions === 0 ? (
            <div className="card mt-6"><EmptyState icon={<BarChart3 className="h-5 w-5" aria-hidden />} title="No sessions in this range" body="Change the date range or course filter. Charts are not shown without data." /></div>
          ) : (
            <>
              <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-2">
                <Card title="Daily attendance rate">
                  <ChartFrame
                    caption="Daily attendance rate"
                    rows={r.trend}
                    columns={[
                      { key: "d", header: "Date", render: (x) => x.date },
                      { key: "p", header: "Present", render: (x) => x.present, numeric: true },
                      { key: "e", header: "Eligible", render: (x) => x.eligible, numeric: true },
                      { key: "r", header: "Rate", render: (x) => fmtPct(x.rate), numeric: true },
                    ]}
                    chart={
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={r.trend.map((t) => ({ ...t, pct: t.rate === null ? null : +(t.rate * 100).toFixed(1) }))} margin={{ left: -12, right: 8, top: 8 }}>
                          <CartesianGrid stroke={CHART.grid} vertical={false} />
                          <XAxis dataKey="date" stroke={CHART.axis} fontSize={11} tickLine={false} axisLine={false} />
                          <YAxis domain={[0, 100]} unit="%" stroke={CHART.axis} fontSize={11} tickLine={false} axisLine={false} />
                          <Tooltip {...tooltipStyle} formatter={(v: number, _n, item) => [`${v}% (${item.payload.present}/${item.payload.eligible})`, "Rate"]} />
                          <Line type="monotone" dataKey="pct" stroke={CHART.primary} strokeWidth={2} dot={{ r: 3 }} connectNulls isAnimationActive={false} />
                        </LineChart>
                      </ResponsiveContainer>
                    }
                  />
                </Card>
                <Card title="Course comparison">
                  <ChartFrame
                    caption="Attendance rate by course"
                    rows={r.courses}
                    columns={[
                      { key: "c", header: "Course", render: (x) => x.courseCode },
                      { key: "s", header: "Sessions", render: (x) => x.sessions, numeric: true },
                      { key: "p", header: "Present", render: (x) => x.present, numeric: true },
                      { key: "e", header: "Eligible", render: (x) => x.eligible, numeric: true },
                      { key: "r", header: "Rate", render: (x) => fmtPct(x.rate), numeric: true },
                    ]}
                    chart={
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={r.courses.map((c) => ({ ...c, pct: c.rate === null ? 0 : +(c.rate * 100).toFixed(1) }))} margin={{ left: -12, right: 8, top: 8 }}>
                          <CartesianGrid stroke={CHART.grid} vertical={false} />
                          <XAxis dataKey="courseCode" stroke={CHART.axis} fontSize={11} tickLine={false} axisLine={false} />
                          <YAxis domain={[0, 100]} unit="%" stroke={CHART.axis} fontSize={11} tickLine={false} axisLine={false} />
                          <Tooltip {...tooltipStyle} cursor={{ fill: "rgba(255,255,255,0.04)" }} formatter={(v: number, _n, item) => [`${v}% (${item.payload.present}/${item.payload.eligible})`, "Rate"]} />
                          <Bar dataKey="pct" fill={CHART.secondary} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                        </BarChart>
                      </ResponsiveContainer>
                    }
                  />
                </Card>
              </div>
              <Card className="mt-6" title="Students" bodyClassName="p-0">
                {report.isFetching && !r ? <SkeletonRows /> : r.students.length === 0 ? <EmptyState title="No students in scope" /> : (
                  <TableWrap label="Student attendance">
                    <table className="table-base min-w-[640px]">
                      <thead><tr><th scope="col">Student</th><th scope="col">Roll number</th><th scope="col" className="text-right">Present</th><th scope="col" className="text-right">Absent</th><th scope="col" className="text-right">Eligible</th><th scope="col" className="text-right">Rate</th></tr></thead>
                      <tbody>
                        {r.students.map((s) => (
                          <tr key={s.studentId}>
                            <td className="font-semibold text-text">{s.name}</td>
                            <td className="font-mono">{s.rollNumber}</td>
                            <td className="text-right font-mono">{s.present}</td>
                            <td className="text-right font-mono">{s.absent}</td>
                            <td className="text-right font-mono">{s.eligible}</td>
                            <td className="text-right font-mono">{fmtPct(s.rate)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
              </Card>
            </>
          )}
        </>
      )}
    </>
  );
}
