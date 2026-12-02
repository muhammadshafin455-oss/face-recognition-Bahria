import { downloadFile, http, request } from "./client";
import type * as T from "./types";

type Q = Record<string, string | number | boolean | null | undefined>;

export const api = {
  auth: {
    me: () => http.get<T.MeOut>("/auth/me"),
    login: (body: T.LoginIn) => http.post<T.MeOut>("/auth/login", body),
    logout: () => http.post<void>("/auth/logout"),
    changePassword: (body: { currentPassword: string; newPassword: string }) => http.post<void>("/auth/change-password", body),
  },
  users: {
    list: (role?: T.Role) => http.get<T.UserOut[]>("/users", { role }),
    create: (body: T.UserCreateIn) => http.post<T.UserOut>("/users", body),
    patch: (id: string, body: { fullName?: string; active?: boolean }) => http.patch<T.UserOut>(`/users/${id}`, body),
  },
  dashboard: (q: Q) => http.get<T.DashboardOut>("/dashboard", q),
  students: {
    list: (q: Q) => http.get<T.Page<T.StudentOut>>("/students", q),
    get: (id: string) => http.get<T.StudentDetailOut>(`/students/${id}`),
    create: (body: T.StudentIn) => http.post<T.StudentOut>("/students", body),
    patch: (id: string, body: T.StudentPatchIn) => http.patch<T.StudentOut>(`/students/${id}`, body),
    addConsent: (id: string, body: T.ConsentIn) => http.post<T.StudentDetailOut>(`/students/${id}/consents`, body),
    withdrawConsent: (id: string, body: T.ReasonIn) => http.post<T.StudentDetailOut>(`/students/${id}/consents/withdraw`, body),
    startEnrollment: (id: string) => http.post<T.EnrollmentStartOut>(`/students/${id}/enrollment`),
  },
  enrollments: {
    frame: (id: string, file: Blob) => {
      const fd = new FormData();
      fd.append("file", file, "frame.jpg");
      return request<T.FrameQualityOut>(`/enrollments/${id}/frames`, { method: "POST", body: fd });
    },
    complete: (id: string) => http.post<T.EnrollmentCompleteOut>(`/enrollments/${id}/complete`),
    cancel: (id: string) => http.del<void>(`/enrollments/${id}`),
  },
  courses: {
    list: (includeArchived = false) => http.get<T.CourseOut[]>("/courses", { includeArchived }),
    get: (id: string) => http.get<T.CourseDetailOut>(`/courses/${id}`),
    create: (body: T.CourseIn) => http.post<T.CourseOut>("/courses", body),
    patch: (id: string, body: T.CoursePatchIn) => http.patch<T.CourseOut>(`/courses/${id}`, body),
    addStudent: (id: string, studentId: string) => http.post<T.CourseDetailOut>(`/courses/${id}/students/${studentId}`),
    removeStudent: (id: string, studentId: string) => http.del<T.CourseDetailOut>(`/courses/${id}/students/${studentId}`),
    addTeacher: (id: string, teacherId: string) => http.post<T.CourseDetailOut>(`/courses/${id}/teachers/${teacherId}`),
    removeTeacher: (id: string, teacherId: string) => http.del<T.CourseDetailOut>(`/courses/${id}/teachers/${teacherId}`),
  },
  sessions: {
    list: (q: Q) => http.get<T.Page<T.SessionOut>>("/sessions", q),
    get: (id: string) => http.get<T.SessionDetailOut>(`/sessions/${id}`),
    start: (body: T.SessionStartIn) => http.post<T.SessionOut>("/sessions", body),
    pause: (id: string) => http.post<T.SessionOut>(`/sessions/${id}/pause`),
    resume: (id: string) => http.post<T.SessionOut>(`/sessions/${id}/resume`),
    close: (id: string) => http.post<T.CloseSessionOut>(`/sessions/${id}/close`),
    decisions: (id: string, limit = 30) => http.get<T.DecisionOut[]>(`/sessions/${id}/decisions`, { limit }),
    mark: (id: string, studentId: string, body: T.ManualMarkIn) =>
      http.put<T.SessionAttendanceRow>(`/sessions/${id}/attendance/${studentId}`, body),
    frame: (id: string, file: Blob, sequence: number, capturedAt: string, signal?: AbortSignal) => {
      const fd = new FormData();
      fd.append("file", file, "frame.jpg");
      fd.append("sequence", String(sequence));
      fd.append("capturedAt", capturedAt);
      return request<T.FrameResultOut>(`/sessions/${id}/frames`, { method: "POST", body: fd, signal });
    },
    downloadCsv: (id: string) => downloadFile(`/sessions/${id}/attendance.csv`, undefined, "attendance.csv"),
  },
  reviews: {
    list: (q: Q) => http.get<T.Page<T.ReviewOut>>("/reviews", q),
    resolve: (id: string, body: T.ReviewResolveIn) => http.post<T.ReviewOut>(`/reviews/${id}/resolve`, body),
  },
  reports: {
    attendance: (q: Q) => http.get<T.ReportOut>("/reports/attendance", q),
    downloadCsv: (q: Q) => downloadFile("/reports/attendance.csv", q, "attendance-report.csv"),
  },
  engine: { status: () => http.get<T.EngineStatusOut>("/engine/status") },
  evaluation: {
    list: (kind?: T.EvaluationKind) => http.get<T.EvaluationRunOut[]>("/evaluation-runs", { kind }),
    get: (id: string) => http.get<T.EvaluationRunOut>(`/evaluation-runs/${id}`),
    create: (body: T.EvaluationRunIn) => http.post<T.EvaluationRunOut>("/evaluation-runs", body),
  },
  configs: {
    list: () => http.get<T.ModelConfigOut[]>("/configs"),
    publish: (body: T.ConfigPublishIn) => http.post<T.ModelConfigOut>("/configs/publish", body),
  },
  privacy: {
    consents: () => http.get<T.ConsentRegistryRow[]>("/privacy/consents"),
    deletionRequests: () => http.get<T.DeletionRequestOut[]>("/deletion-requests"),
    createDeletion: (body: T.DeletionRequestIn) => http.post<T.DeletionRequestOut>("/deletion-requests", body),
    executeDeletion: (id: string) => http.post<T.DeletionRequestOut>(`/deletion-requests/${id}/execute`),
  },
  audit: { list: (q: Q) => http.get<T.Page<T.AuditOut>>("/audit-logs", q) },
  settings: {
    get: () => http.get<T.SettingsOut>("/settings"),
    patch: (body: T.SettingsPatchIn) => http.patch<T.SettingsOut>("/settings", body),
  },
};

export const qk = {
  me: ["me"] as const,
  engine: ["engine"] as const,
  dashboard: (q: Q) => ["dashboard", q] as const,
  students: (q: Q) => ["students", q] as const,
  student: (id: string) => ["student", id] as const,
  courses: (archived: boolean) => ["courses", archived] as const,
  course: (id: string) => ["course", id] as const,
  sessions: (q: Q) => ["sessions", q] as const,
  session: (id: string) => ["session", id] as const,
  decisions: (id: string) => ["decisions", id] as const,
  reviews: (q: Q) => ["reviews", q] as const,
  report: (q: Q) => ["report", q] as const,
  evals: ["evaluation-runs"] as const,
  configs: ["configs"] as const,
  consents: ["privacy-consents"] as const,
  deletions: ["deletion-requests"] as const,
  audit: (q: Q) => ["audit", q] as const,
  settings: ["settings"] as const,
  users: (role?: string) => ["users", role ?? "all"] as const,
};
