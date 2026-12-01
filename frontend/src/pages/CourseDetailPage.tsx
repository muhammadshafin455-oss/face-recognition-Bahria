import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Pencil, Plus, ScanFace, UserMinus, UserPlus } from "lucide-react";
import { errorMessage } from "@/api/client";
import { api, qk } from "@/api/endpoints";
import type { CourseDetailOut } from "@/api/types";
import { useAuth } from "@/auth/AuthProvider";
import { Button, IconButton } from "@/components/ui/Button";
import { ConfirmDialog, Dialog } from "@/components/ui/Dialog";
import { Avatar, Card, Field, Input, PageHeader, Select, TableWrap, Tabs } from "@/components/ui/Layout";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import { StatusChip } from "@/components/ui/StatusChip";
import { useToast } from "@/components/ui/Toast";
import { fmtDate, fmtDateTime } from "@/lib/format";

type Tab = "roster" | "sessions" | "teachers";

function AddStudentDialog({ course, open, onClose }: { course: CourseDetailOut; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [deb, setDeb] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDeb(search.trim()), 300);
    return () => window.clearTimeout(t);
  }, [search]);
  const q = { search: deb, page: 1, pageSize: 20 };
  const students = useQuery({ queryKey: qk.students(q), queryFn: () => api.students.list(q), enabled: open });
  const onRoster = new Set(course.roster.map((r) => r.id));
  const mut = useMutation({
    mutationFn: (sid: string) => api.courses.addStudent(course.id, sid),
    onSuccess: (d) => {
      qc.setQueryData(qk.course(course.id), d);
      qc.invalidateQueries({ queryKey: ["courses"] });
      toast.success("Added to roster");
    },
    onError: (e) => toast.error("Could not add student", errorMessage(e)),
  });
  return (
    <Dialog open={open} onClose={onClose} title={`Add students to ${course.code}`} description="Roster changes don't alter historical session snapshots.">
      <Input placeholder="Search name or roll number" value={search} onChange={(e) => setSearch(e.target.value)} data-autofocus aria-label="Search students" />
      <ul className="mt-3 max-h-80 divide-y divide-border/60 overflow-y-auto">
        {students.data?.items.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-3 py-2">
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">{s.name}</span>
              <span className="font-mono text-xs text-text-muted">{s.rollNumber}</span>
            </span>
            {onRoster.has(s.id) ? (
              <span className="text-xs text-text-muted">On roster</span>
            ) : (
              <Button size="sm" icon={<UserPlus className="h-4 w-4" aria-hidden />} loading={mut.isPending && mut.variables === s.id} onClick={() => mut.mutate(s.id)}>
                Add
              </Button>
            )}
          </li>
        ))}
        {students.data?.items.length === 0 && <li className="py-6 text-center text-sm text-text-muted">No matching students.</li>}
      </ul>
    </Dialog>
  );
}

function RenameDialog({ course, open, onClose }: { course: CourseDetailOut; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(course.name);
  const mut = useMutation({
    mutationFn: () => api.courses.patch(course.id, { name: name.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.course(course.id) });
      qc.invalidateQueries({ queryKey: ["courses"] });
      toast.success("Course updated");
      onClose();
    },
    onError: (e) => toast.error("Could not update course", errorMessage(e)),
  });
  return (
    <Dialog open={open} onClose={onClose} title="Edit course" size="sm" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!name.trim()} loading={mut.isPending} onClick={() => mut.mutate()}>Save</Button></>}>
      <Field label="Name" htmlFor="rename" required>
        <Input id="rename" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
    </Dialog>
  );
}

export default function CourseDetailPage() {
  const { id = "" } = useParams();
  const { hasRole } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("roster");
  const [dialog, setDialog] = useState<null | "add" | "rename" | "archive" | { remove: string; name: string }>(null);
  const [teacherToAdd, setTeacherToAdd] = useState("");
  const q = useQuery({ queryKey: qk.course(id), queryFn: () => api.courses.get(id) });
  const teachers = useQuery({ queryKey: qk.users("TEACHER"), queryFn: () => api.users.list("TEACHER"), enabled: isAdmin && tab === "teachers" });

  const setCourse = (d: CourseDetailOut) => {
    qc.setQueryData(qk.course(id), d);
    qc.invalidateQueries({ queryKey: ["courses"] });
  };
  const removeStudent = useMutation({
    mutationFn: (sid: string) => api.courses.removeStudent(id, sid),
    onSuccess: (d) => { setCourse(d); toast.success("Removed from roster", "Historical attendance is preserved."); setDialog(null); },
    onError: (e) => toast.error("Could not remove student", errorMessage(e)),
  });
  const archive = useMutation({
    mutationFn: (archived: boolean) => api.courses.patch(id, { archived }),
    onSuccess: (_d, archived) => { qc.invalidateQueries({ queryKey: qk.course(id) }); qc.invalidateQueries({ queryKey: ["courses"] }); toast.success(archived ? "Course archived" : "Course restored"); setDialog(null); },
    onError: (e) => { toast.error("Could not change archive state", errorMessage(e)); setDialog(null); },
  });
  const addTeacher = useMutation({
    mutationFn: (tid: string) => api.courses.addTeacher(id, tid),
    onSuccess: (d) => { setCourse(d); setTeacherToAdd(""); toast.success("Teacher assigned"); },
    onError: (e) => toast.error("Could not assign teacher", errorMessage(e)),
  });
  const removeTeacher = useMutation({
    mutationFn: (tid: string) => api.courses.removeTeacher(id, tid),
    onSuccess: (d) => { setCourse(d); toast.success("Teacher unassigned"); },
    onError: (e) => toast.error("Could not unassign teacher", errorMessage(e)),
  });

  if (q.isError) return <div className="card"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  if (!q.data) return <SkeletonRows rows={8} />;
  const c = q.data;
  const consentCount = c.roster.filter((r) => r.consent === "ACTIVE" && r.biometricStatus === "ENROLLED").length;

  return (
    <>
      <PageHeader
        eyebrow={<span className="font-mono">{c.code}</span>}
        title={c.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            {c.archivedAt && <StatusChip status="ARCHIVED" label={`Archived ${fmtDate(c.archivedAt)}`} />}
            <span>{c.rosterCount} students · {consentCount} enrolled with consent · {c.teachers.map((t) => t.fullName).join(", ") || "no teacher"}</span>
          </span>
        }
        actions={
          <>
            {!c.archivedAt && (
              <Button variant="primary" icon={<ScanFace className="h-4 w-4" aria-hidden />} onClick={() => nav(c.activeSessionId ? `/attendance/live?session=${c.activeSessionId}` : `/attendance/live?course=${c.id}`)}>
                {c.activeSessionId ? "Open live session" : "Start attendance"}
              </Button>
            )}
            {isAdmin && (
              <>
                <Button icon={<Pencil className="h-4 w-4" aria-hidden />} onClick={() => setDialog("rename")}>Edit</Button>
                {c.archivedAt ? (
                  <Button icon={<ArchiveRestore className="h-4 w-4" aria-hidden />} loading={archive.isPending} onClick={() => archive.mutate(false)}>Restore</Button>
                ) : (
                  <Button variant="danger" icon={<Archive className="h-4 w-4" aria-hidden />} disabled={!!c.activeSessionId} title={c.activeSessionId ? "End the active session before archiving" : undefined} onClick={() => setDialog("archive")}>Archive</Button>
                )}
              </>
            )}
          </>
        }
      />
      <Tabs<Tab> label="Course sections" value={tab} onChange={setTab} tabs={[{ id: "roster", label: "Roster", count: c.roster.length }, { id: "sessions", label: "Sessions", count: c.sessions.length }, { id: "teachers", label: "Teachers", count: c.teachers.length }]} />

      {tab === "roster" && (
        <Card bodyClassName="p-0" actions={isAdmin && !c.archivedAt && <Button size="sm" icon={<Plus className="h-4 w-4" aria-hidden />} onClick={() => setDialog("add")}>Add students</Button>} title="Roster">
          {c.roster.length === 0 ? (
            <EmptyState title="Roster is empty" body="Live attendance needs at least one rostered student." action={isAdmin && <Button variant="primary" onClick={() => setDialog("add")}>Add students</Button>} />
          ) : (
            <TableWrap label="Roster">
              <table className="table-base min-w-[720px]">
                <thead><tr><th scope="col">Student</th><th scope="col">Roll number</th><th scope="col">Consent</th><th scope="col">Biometric</th><th scope="col">Joined</th>{isAdmin && <th scope="col"><span className="sr-only">Actions</span></th>}</tr></thead>
                <tbody>
                  {c.roster.map((r) => (
                    <tr key={r.id}>
                      <td><div className="flex items-center gap-3"><Avatar name={r.name} /><Link className="font-semibold text-text hover:underline" to={`/students/${r.id}`}>{r.name}</Link></div></td>
                      <td className="font-mono">{r.rollNumber}</td>
                      <td><StatusChip status={`CONSENT_${r.consent}`} /></td>
                      <td><StatusChip status={r.biometricStatus} /></td>
                      <td className="font-mono text-xs">{fmtDate(r.joinedAt)}</td>
                      {isAdmin && (
                        <td className="text-right">
                          <IconButton label={`Remove ${r.name} from roster`} onClick={() => setDialog({ remove: r.id, name: r.name })}><UserMinus className="h-4 w-4" aria-hidden /></IconButton>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      )}

      {tab === "sessions" && (
        <Card bodyClassName="p-0" title="Sessions">
          {c.sessions.length === 0 ? (
            <EmptyState title="No sessions yet" />
          ) : (
            <TableWrap label="Course sessions">
              <table className="table-base min-w-[560px]">
                <thead><tr><th scope="col">Started</th><th scope="col">Status</th><th scope="col" className="text-right">Present</th><th scope="col">Closed</th></tr></thead>
                <tbody>
                  {c.sessions.map((s) => (
                    <tr key={s.id}>
                      <td><Link to={`/sessions/${s.id}`} className="font-mono text-xs text-text hover:underline">{fmtDateTime(s.startedAt)}</Link></td>
                      <td><StatusChip status={s.status} /></td>
                      <td className="text-right font-mono">{s.present}/{s.roster}</td>
                      <td className="font-mono text-xs">{fmtDateTime(s.closedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      )}

      {tab === "teachers" && (
        <Card title="Assigned teachers">
          {c.teachers.length === 0 ? <p className="text-sm text-text-muted">No teachers assigned.</p> : (
            <ul className="divide-y divide-border/60">
              {c.teachers.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 py-2.5">
                  <span><span className="block text-sm font-semibold">{t.fullName}</span><span className="text-xs text-text-muted">{t.email}</span></span>
                  {isAdmin && <Button size="sm" variant="ghost" loading={removeTeacher.isPending && removeTeacher.variables === t.id} onClick={() => removeTeacher.mutate(t.id)}>Unassign</Button>}
                </li>
              ))}
            </ul>
          )}
          {isAdmin && (
            <div className="mt-4 flex flex-col gap-2 border-t border-border pt-4 sm:flex-row">
              <Select aria-label="Teacher to assign" value={teacherToAdd} onChange={(e) => setTeacherToAdd(e.target.value)}>
                <option value="">Select a teacher…</option>
                {teachers.data?.filter((t) => !c.teachers.some((x) => x.id === t.id)).map((t) => <option key={t.id} value={t.id}>{t.fullName} ({t.email})</option>)}
              </Select>
              <Button disabled={!teacherToAdd} loading={addTeacher.isPending} onClick={() => addTeacher.mutate(teacherToAdd)}>Assign</Button>
            </div>
          )}
        </Card>
      )}

      {isAdmin && (
        <>
          <AddStudentDialog course={c} open={dialog === "add"} onClose={() => setDialog(null)} />
          {dialog === "rename" && <RenameDialog course={c} open onClose={() => setDialog(null)} />}
          <ConfirmDialog
            open={dialog === "archive"}
            onClose={() => setDialog(null)}
            onConfirm={() => archive.mutate(true)}
            loading={archive.isPending}
            destructive
            title={`Archive ${c.code}?`}
            confirmLabel="Archive course"
            body={<p>Archived courses cannot start new sessions. Historical sessions and attendance are preserved.</p>}
          />
          <ConfirmDialog
            open={typeof dialog === "object" && dialog !== null}
            onClose={() => setDialog(null)}
            onConfirm={() => typeof dialog === "object" && dialog && removeStudent.mutate(dialog.remove)}
            loading={removeStudent.isPending}
            destructive
            title="Remove from roster?"
            confirmLabel="Remove"
            body={<p>{typeof dialog === "object" && dialog ? dialog.name : ""} will be removed from future sessions of {c.code}. Past attendance records stay intact.</p>}
          />
        </>
      )}
    </>
  );
}
