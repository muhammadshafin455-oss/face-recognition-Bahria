import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { BookOpen, Plus, Users } from "lucide-react";
import { ApiError, errorMessage } from "@/api/client";
import { api, qk } from "@/api/endpoints";
import { useAuth } from "@/auth/AuthProvider";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, PageHeader } from "@/components/ui/Layout";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/States";
import { StatusChip } from "@/components/ui/StatusChip";
import { useToast } from "@/components/ui/Toast";
import { fmtDateTime } from "@/lib/format";

const courseSchema = z.object({
  code: z.string().trim().min(2, "At least 2 characters").max(30).regex(/^[A-Za-z0-9\-_ ]+$/, "Letters, digits, space, - and _ only"),
  name: z.string().trim().min(1, "Name is required").max(200),
  teacherIds: z.array(z.string()),
});
type CourseForm = z.infer<typeof courseSchema>;

function NewCourseDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const teachers = useQuery({ queryKey: qk.users("TEACHER"), queryFn: () => api.users.list("TEACHER"), enabled: open });
  const form = useForm<CourseForm>({ resolver: zodResolver(courseSchema), defaultValues: { code: "", name: "", teacherIds: [] } });
  const { register, formState: { errors } } = form;
  const mut = useMutation({
    mutationFn: (v: CourseForm) => api.courses.create({ ...v, code: v.code.toUpperCase() }),
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ["courses"] });
      toast.success("Course created", `${c.code} — ${c.name}`);
      form.reset();
      onClose();
      nav(`/courses/${c.id}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) form.setError("code", { message: e.message || "Course code already exists" });
      else toast.error("Could not create course", errorMessage(e));
    },
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New course"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={mut.isPending} onClick={form.handleSubmit((v) => mut.mutate(v))}>Create course</Button>
        </>
      }
    >
      <form className="grid grid-cols-1 gap-4 sm:grid-cols-3" noValidate onSubmit={form.handleSubmit((v) => mut.mutate(v))}>
        <Field label="Code" htmlFor="c-code" error={errors.code?.message} required>
          <Input id="c-code" className="font-mono uppercase" placeholder="CSC-354" {...register("code")} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Name" htmlFor="c-name" error={errors.name?.message} required>
            <Input id="c-name" placeholder="Artificial Intelligence" {...register("name")} />
          </Field>
        </div>
        <fieldset className="sm:col-span-3">
          <legend className="label">Teachers</legend>
          {teachers.data?.length ? (
            <div className="grid grid-cols-1 gap-1 rounded-control border border-border p-2 sm:grid-cols-2">
              {teachers.data.map((t) => (
                <label key={t.id} className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-surface">
                  <input type="checkbox" value={t.id} className="h-4 w-4 accent-[rgb(225_29_72)]" {...register("teacherIds")} />
                  {t.fullName}
                </label>
              ))}
            </div>
          ) : (
            <p className="text-xs text-text-muted">{teachers.isLoading ? "Loading teachers…" : "No teacher accounts. You can assign teachers later."}</p>
          )}
        </fieldset>
      </form>
    </Dialog>
  );
}

export default function CoursesPage() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const q = useQuery({ queryKey: qk.courses(archived), queryFn: () => api.courses.list(archived) });

  return (
    <>
      <PageHeader
        title="Courses"
        subtitle={isAdmin ? "Courses, teacher assignments and rosters." : "Your assigned courses."}
        actions={
          <>
            <label className="flex items-center gap-2 text-sm text-text-secondary">
              <input type="checkbox" className="h-4 w-4 accent-[rgb(225_29_72)]" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
              Include archived
            </label>
            {isAdmin && <Button variant="primary" icon={<Plus className="h-4 w-4" aria-hidden />} onClick={() => setCreating(true)}>New course</Button>}
          </>
        }
      />
      {q.isError ? (
        <div className="card"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
      ) : !q.data ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-40 rounded-card" />)}</div>
      ) : q.data.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<BookOpen className="h-5 w-5" aria-hidden />}
            title="No courses"
            body={isAdmin ? "Create a course, assign a teacher and add students to its roster." : "You have not been assigned to any course yet."}
            action={isAdmin && <Button variant="primary" onClick={() => setCreating(true)}>New course</Button>}
          />
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {q.data.map((c) => (
            <li key={c.id}>
              <Link to={`/courses/${c.id}`} className="card block h-full p-5 transition-colors hover:border-text-muted/50">
                <div className="flex items-start justify-between gap-3">
                  <span className="rounded border border-border px-2 py-0.5 font-mono text-xs text-text-secondary">{c.code}</span>
                  {c.archivedAt ? <StatusChip status="ARCHIVED" label="Archived" /> : c.activeSessionId ? <StatusChip status="ACTIVE" label="Session live" /> : null}
                </div>
                <h2 className="mt-3 text-lg font-semibold">{c.name}</h2>
                <p className="mt-1 truncate text-sm text-text-muted">{c.teachers.map((t) => t.fullName).join(", ") || "No teacher assigned"}</p>
                <div className="mt-4 flex items-center justify-between border-t border-border pt-3 text-xs text-text-muted">
                  <span className="flex items-center gap-1.5"><Users className="h-3.5 w-3.5" aria-hidden /><span className="font-mono">{c.rosterCount}</span> on roster</span>
                  <span>Last session {c.lastSessionAt ? fmtDateTime(c.lastSessionAt) : "—"}</span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {isAdmin && <NewCourseDialog open={creating} onClose={() => setCreating(false)} />}
    </>
  );
}
