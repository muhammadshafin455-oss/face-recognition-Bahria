import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Search, UserPlus, Users } from "lucide-react";
import { ApiError, errorMessage } from "@/api/client";
import { api, qk } from "@/api/endpoints";
import type { CourseOut, StudentOut } from "@/api/types";
import { useAuth } from "@/auth/AuthProvider";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Avatar, Card, Field, Input, PageHeader, Pagination, Select, TableWrap } from "@/components/ui/Layout";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import { StatusChip } from "@/components/ui/StatusChip";
import { useToast } from "@/components/ui/Toast";
import { fmtDateTime } from "@/lib/format";

export const studentSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(200),
  rollNumber: z
    .string()
    .trim()
    .min(1, "Roll number is required")
    .max(50)
    .regex(/^[A-Za-z0-9\-_/]+$/, "Use letters, digits, - _ / only"),
  email: z.union([z.literal(""), z.string().trim().email("Enter a valid email")]),
  courseIds: z.array(z.string()),
});
export type StudentForm = z.infer<typeof studentSchema>;

export function StudentFormFields({
  form,
  courses,
}: {
  form: ReturnType<typeof useForm<StudentForm>>;
  courses: CourseOut[] | undefined;
}) {
  const {
    register,
    formState: { errors },
  } = form;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Field label="Full name" htmlFor="s-name" error={errors.name?.message} required>
        <Input id="s-name" invalid={!!errors.name} {...register("name")} />
      </Field>
      <Field label="Roll number" htmlFor="s-roll" error={errors.rollNumber?.message} required hint="Must be unique">
        <Input id="s-roll" className="font-mono" invalid={!!errors.rollNumber} {...register("rollNumber")} />
      </Field>
      <div className="sm:col-span-2">
        <Field label="Email (optional)" htmlFor="s-email" error={errors.email?.message}>
          <Input id="s-email" type="email" invalid={!!errors.email} {...register("email")} />
        </Field>
      </div>
      <fieldset className="sm:col-span-2">
        <legend className="label">Courses</legend>
        {!courses || courses.length === 0 ? (
          <p className="text-xs text-text-muted">No courses yet. Create a course first to associate students.</p>
        ) : (
          <div className="grid max-h-44 grid-cols-1 gap-1 overflow-y-auto rounded-control border border-border p-2 sm:grid-cols-2">
            {courses.map((c) => (
              <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-surface">
                <input type="checkbox" value={c.id} className="h-4 w-4 accent-[rgb(225_29_72)]" {...register("courseIds")} />
                <span className="font-mono text-xs text-text-secondary">{c.code}</span>
                <span className="truncate">{c.name}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
    </div>
  );
}

function applyFieldErrors(err: unknown, setError: (name: keyof StudentForm, e: { message: string }) => void): boolean {
  if (err instanceof ApiError && err.fieldErrors) {
    for (const [k, v] of Object.entries(err.fieldErrors)) {
      if (k === "name" || k === "rollNumber" || k === "email") setError(k, { message: v });
    }
    return true;
  }
  if (err instanceof ApiError && err.status === 409) {
    setError("rollNumber", { message: err.message || "Roll number already exists" });
    return true;
  }
  return false;
}

function AddStudentDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const courses = useQuery({ queryKey: qk.courses(false), queryFn: () => api.courses.list(false), enabled: open });
  const form = useForm<StudentForm>({ resolver: zodResolver(studentSchema), defaultValues: { name: "", rollNumber: "", email: "", courseIds: [] } });
  const mut = useMutation({
    mutationFn: (v: StudentForm) => api.students.create({ ...v, email: v.email || null }),
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ["students"] });
      toast.success("Student added", `${s.name} (${s.rollNumber}). Record written consent before enrollment.`);
      form.reset();
      onClose();
      nav(`/students/${s.id}`);
    },
    onError: (e) => {
      if (!applyFieldErrors(e, form.setError)) toast.error("Could not add student", errorMessage(e));
    },
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add student"
      description="Biometric enrollment happens separately, only after written consent is recorded."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={mut.isPending} onClick={form.handleSubmit((v) => mut.mutate(v))}>
            Add student
          </Button>
        </>
      }
    >
      <form onSubmit={form.handleSubmit((v) => mut.mutate(v))} noValidate>
        <StudentFormFields form={form} courses={courses.data} />
      </form>
    </Dialog>
  );
}

export default function StudentsPage() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [courseId, setCourseId] = useState("");
  const [consent, setConsent] = useState("");
  const [biometric, setBiometric] = useState("");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const pageSize = 25;

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(search.trim()), 300);
    return () => window.clearTimeout(t);
  }, [search]);
  useEffect(() => setPage(1), [debounced, courseId, consent, biometric]);

  const q = { search: debounced, courseId, consent, biometric, page, pageSize };
  const list = useQuery({ queryKey: qk.students(q), queryFn: () => api.students.list(q), placeholderData: (p) => p });
  const courses = useQuery({ queryKey: qk.courses(false), queryFn: () => api.courses.list(false) });
  const filtered = !!(debounced || courseId || consent || biometric);

  return (
    <>
      <PageHeader
        title="Students"
        subtitle={isAdmin ? "Manage students, written consent and biometric enrollment." : "Roster information for your assigned courses."}
        actions={isAdmin && <Button variant="primary" icon={<UserPlus className="h-4 w-4" aria-hidden />} onClick={() => setAdding(true)}>Add student</Button>}
      />
      <Card bodyClassName="p-0">
        <div className="grid grid-cols-1 gap-3 border-b border-border p-4 md:grid-cols-2 xl:grid-cols-4">
          <label className="relative">
            <span className="sr-only">Search name or roll number</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" aria-hidden />
            <Input className="pl-9" placeholder="Search name or roll number" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label>
            <span className="sr-only">Course</span>
            <Select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
              <option value="">All courses</option>
              {courses.data?.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
            </Select>
          </label>
          <label>
            <span className="sr-only">Consent</span>
            <Select value={consent} onChange={(e) => setConsent(e.target.value)}>
              <option value="">Any consent status</option>
              <option value="ACTIVE">Consent on file</option>
              <option value="WITHDRAWN">Consent withdrawn</option>
              <option value="NONE">No consent</option>
            </Select>
          </label>
          <label>
            <span className="sr-only">Biometric status</span>
            <Select value={biometric} onChange={(e) => setBiometric(e.target.value)}>
              <option value="">Any biometric status</option>
              <option value="ENROLLED">Enrolled</option>
              <option value="NOT_ENROLLED">Not enrolled</option>
            </Select>
          </label>
        </div>
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : !list.data ? (
          <SkeletonRows rows={8} className="p-4" />
        ) : list.data.items.length === 0 ? (
          <EmptyState
            icon={<Users className="h-5 w-5" aria-hidden />}
            title={filtered ? "No students match these filters" : "No students yet"}
            body={filtered ? "Try clearing a filter or searching a different name." : "Add students, then record written consent before enrolling their face."}
            action={isAdmin && !filtered ? <Button variant="primary" onClick={() => setAdding(true)}>Add student</Button> : undefined}
          />
        ) : (
          <>
            <TableWrap label="Students">
              <table className="table-base min-w-[880px]">
                <thead>
                  <tr>
                    <th scope="col">Student</th>
                    <th scope="col">Roll number</th>
                    <th scope="col">Courses</th>
                    <th scope="col">Consent</th>
                    <th scope="col">Biometric</th>
                    <th scope="col">Last attendance</th>
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((s: StudentOut) => (
                    <tr key={s.id}>
                      <td>
                        <div className="flex items-center gap-3">
                          <Avatar name={s.name} />
                          <Link to={`/students/${s.id}`} className="font-semibold text-text hover:underline">{s.name}</Link>
                        </div>
                      </td>
                      <td className="font-mono">{s.rollNumber}</td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {s.courses.length === 0 ? <span className="text-text-muted">—</span> : s.courses.map((c) => (
                            <span key={c.id} className="rounded border border-border px-1.5 py-0.5 font-mono text-[11px]">{c.code}</span>
                          ))}
                        </div>
                      </td>
                      <td><StatusChip status={`CONSENT_${s.consent}`} /></td>
                      <td><StatusChip status={s.status === "WITHDRAWN" || s.status === "DELETED" ? s.status : s.biometricStatus} /></td>
                      <td className="font-mono text-xs">{fmtDateTime(s.lastAttendanceAt)}</td>
                      <td className="text-right">
                        <Link to={`/students/${s.id}`} className="text-xs font-semibold text-brand-text hover:underline">View</Link>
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
      {isAdmin && <AddStudentDialog open={adding} onClose={() => setAdding(false)} />}
    </>
  );
}
