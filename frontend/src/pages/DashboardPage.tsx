import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CalendarClock, ClipboardCheck, Cpu, ScanFace, UserCheck, Users } from "lucide-react";
import { api, qk } from "@/api/endpoints";
import { useAuth } from "@/auth/AuthProvider";
import { Button } from "@/components/ui/Button";
import { CHART, ChartFrame, tooltipStyle } from "@/components/ui/ChartFrame";
import { Card, Input, KpiCard, PageHeader, Select } from "@/components/ui/Layout";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/States";
import { StatusChip } from "@/components/ui/StatusChip";
import { fmtDate, fmtPct, fmtTime, humanize, todayISODate } from "@/lib/format";

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export default function DashboardPage() {
  const { user } = useAuth();
  const nav = useNavigate();
  const [date, setDate] = useState(todayISODate());
  const [courseId, setCourseId] = useState("");
  const q = { date, courseId };
  const dash = useQuery({ queryKey: qk.dashboard(q), queryFn: () => api.dashboard(q) });
  const courses = useQuery({ queryKey: qk.courses(false), queryFn: () => api.courses.list(false) });
  const engine = useQuery({ queryKey: qk.engine, queryFn: api.engine.status });

  const d = dash.data;
  const trendHasData = !!d && d.trend.some((t) => t.eligible > 0);

  return (
    <>
      <PageHeader
        eyebrow={fmtDate(new Date().toISOString())}
        title={`${greeting()}, ${user?.fullName.split(" ")[0] ?? ""}`}
        subtitle="Today's attendance at a glance. Figures reflect the filters below."
        actions={
          <Button variant="primary" icon={<ScanFace className="h-4 w-4" aria-hidden />} onClick={() => nav("/attendance/live")}>
            Start attendance
          </Button>
        }
      />

      <div className="mb-6 flex flex-col gap-3 sm:flex-row">
        <label className="sm:w-48">
          <span className="label">Date</span>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value || todayISODate())} />
        </label>
        <label className="sm:w-72">
          <span className="label">Course</span>
          <Select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
            <option value="">All {user?.role === "TEACHER" ? "my " : ""}courses</option>
            {courses.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} — {c.name}
              </option>
            ))}
          </Select>
        </label>
      </div>

      {dash.isError ? (
        <div className="card">
          <ErrorState error={dash.error} onRetry={() => dash.refetch()} />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {!d ? (
              Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[124px] rounded-card" />)
            ) : (
              <>
                <KpiCard label="Enrolled students" value={d.kpis.enrolledStudents} hint="Distinct students with an active face template and consent" icon={<Users className="h-4 w-4" aria-hidden />} />
                <KpiCard label="Sessions on date" value={d.kpis.sessionsToday} hint="Attendance sessions started (open or closed)" icon={<CalendarClock className="h-4 w-4" aria-hidden />} />
                <KpiCard label="Present records" value={d.kpis.presentToday} hint="Attendance records marked present — one per student per session" icon={<UserCheck className="h-4 w-4" aria-hidden />} />
                <KpiCard label="Pending review" value={d.kpis.pendingReviews} hint="Uncertain decisions awaiting a teacher" icon={<ClipboardCheck className="h-4 w-4" aria-hidden />} tone="brand" />
              </>
            )}
          </div>

          <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-12">
            <Card className="xl:col-span-8" title="Attendance trend" description="Daily rate = present ÷ eligible finalized opportunities (closed sessions)">
              {!d ? (
                <Skeleton className="h-[260px]" />
              ) : !trendHasData ? (
                <EmptyState title="No finalized sessions yet" body="The trend appears once sessions in this range are closed. No data is shown rather than a placeholder trend." />
              ) : (
                <ChartFrame
                  caption="Daily attendance rate"
                  rows={d.trend}
                  columns={[
                    { key: "date", header: "Date", render: (r) => r.date },
                    { key: "present", header: "Present", render: (r) => r.present, numeric: true },
                    { key: "eligible", header: "Eligible", render: (r) => r.eligible, numeric: true },
                    { key: "rate", header: "Rate", render: (r) => fmtPct(r.rate), numeric: true },
                  ]}
                  chart={
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={d.trend.map((t) => ({ ...t, ratePct: t.rate === null ? null : +(t.rate * 100).toFixed(1) }))} margin={{ left: -12, right: 8, top: 8 }}>
                        <defs>
                          <linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor={CHART.primary} stopOpacity={0.25} />
                            <stop offset="100%" stopColor={CHART.primary} stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid stroke={CHART.grid} vertical={false} />
                        <XAxis dataKey="date" stroke={CHART.axis} fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis domain={[0, 100]} unit="%" stroke={CHART.axis} fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip {...tooltipStyle} formatter={(v: number, _n, item) => [`${v}% (${item.payload.present}/${item.payload.eligible})`, "Attendance rate"]} />
                        <Area type="monotone" dataKey="ratePct" stroke={CHART.primary} strokeWidth={2} fill="url(#trendFill)" connectNulls isAnimationActive={false} />
                      </AreaChart>
                    </ResponsiveContainer>
                  }
                />
              )}
            </Card>

            <Card className="xl:col-span-4" title="Sessions on date" bodyClassName="p-0" actions={<Link to="/sessions" className="text-xs font-semibold text-brand-text hover:underline">All sessions</Link>}>
              {!d ? (
                <div className="p-5"><Skeleton className="h-40" /></div>
              ) : d.todaySessions.length === 0 ? (
                <EmptyState
                  title="No sessions"
                  body="Start a live session to begin taking attendance."
                  action={<Button size="sm" variant="primary" onClick={() => nav("/attendance/live")}>Start attendance</Button>}
                />
              ) : (
                <ul className="divide-y divide-border/60">
                  {d.todaySessions.map((s) => (
                    <li key={s.id}>
                      <Link to={s.status === "ACTIVE" ? `/attendance/live?session=${s.id}` : `/sessions/${s.id}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-surface-raised/60">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold">{s.course.code} · {s.course.name}</p>
                          <p className="font-mono text-xs text-text-muted">
                            {fmtTime(s.startedAt)} · {s.counts.present}/{s.counts.roster} present
                          </p>
                        </div>
                        <StatusChip status={s.status} />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-12">
            <Card className="xl:col-span-8" title="Recent review items" bodyClassName="p-0" actions={<Link to="/reviews" className="text-xs font-semibold text-brand-text hover:underline">Open queue</Link>}>
              {!d ? (
                <div className="p-5"><Skeleton className="h-40" /></div>
              ) : d.recentReviews.length === 0 ? (
                <EmptyState title="Nothing to review" body="Uncertain recognitions will appear here instead of being guessed." />
              ) : (
                <ul className="divide-y divide-border/60">
                  {d.recentReviews.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold">{humanize(r.reason)}</p>
                        <p className="font-mono text-xs text-text-muted">{r.courseCode} · {fmtTime(r.createdAt)}</p>
                      </div>
                      <StatusChip status={r.status} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card className="xl:col-span-4" title="Engine readiness" actions={<Cpu className="h-4 w-4 text-text-muted" aria-hidden />}>
              {engine.isError ? (
                <ErrorState error={engine.error} onRetry={() => engine.refetch()} />
              ) : !engine.data ? (
                <Skeleton className="h-32" />
              ) : (
                <ul className="space-y-3">
                  {engine.data.components.map((c) => (
                    <li key={c.name} className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold">{c.name}</p>
                        <p className="text-xs text-text-muted">{c.detail}</p>
                      </div>
                      <StatusChip status={c.ready ? "READY" : "NOT_READY"} label={c.ready ? "Ready" : "Not ready"} tone={c.ready ? "success" : "warning"} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </>
      )}
    </>
  );
}
