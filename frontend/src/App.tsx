import { lazy, Suspense, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { ApiError } from "@/api/client";
import type { Role } from "@/api/types";
import { AuthProvider, useAuth } from "@/auth/AuthProvider";
import { AppShell } from "@/components/layout/AppShell";
import { LogoMark } from "@/components/layout/Logo";
import { ToastProvider } from "@/components/ui/Toast";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import { LoginPage } from "@/pages/LoginPage";

const DashboardPage = lazy(() => import("@/pages/DashboardPage"));
const StudentsPage = lazy(() => import("@/pages/StudentsPage"));
const StudentDetailPage = lazy(() => import("@/pages/StudentDetailPage"));
const EnrollmentWizardPage = lazy(() => import("@/pages/EnrollmentWizardPage"));
const CoursesPage = lazy(() => import("@/pages/CoursesPage"));
const CourseDetailPage = lazy(() => import("@/pages/CourseDetailPage"));
const LiveAttendancePage = lazy(() => import("@/pages/LiveAttendancePage"));
const SessionsPage = lazy(() => import("@/pages/SessionsPage"));
const SessionDetailPage = lazy(() => import("@/pages/SessionDetailPage"));
const ReviewsPage = lazy(() => import("@/pages/ReviewsPage"));
const ReportsPage = lazy(() => import("@/pages/ReportsPage"));
const AiLabPage = lazy(() => import("@/pages/AiLabPage"));
const PrivacyPage = lazy(() => import("@/pages/PrivacyPage"));
const AuditPage = lazy(() => import("@/pages/AuditPage"));
const SettingsPage = lazy(() => import("@/pages/SettingsPage"));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
    },
  },
});

function FullScreenLoader() {
  return (
    <div className="flex h-full items-center justify-center" role="status" aria-label="Loading">
      <LogoMark className="h-10 w-10 animate-pulse" />
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading, error } = useAuth();
  const loc = useLocation();
  if (loading) return <FullScreenLoader />;
  if (error && !user) {
    return (
      <div className="flex h-full items-center justify-center">
        <ErrorState error={error} onRetry={() => window.location.reload()} />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  return <>{children}</>;
}

function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { user } = useAuth();
  if (!user || !roles.includes(user.role)) {
    return (
      <EmptyState
        icon={<Lock className="h-5 w-5" aria-hidden />}
        title="Permission denied"
        body="Your role does not have access to this page. Contact an administrator if you believe this is a mistake."
      />
    );
  }
  return <>{children}</>;
}

function HomeRedirect() {
  const { user } = useAuth();
  if (user?.role === "EVALUATOR") return <Navigate to="/ai-lab" replace />;
  return <Navigate to="/dashboard" replace />;
}

const STAFF: Role[] = ["ADMIN", "TEACHER"];
const ADMIN: Role[] = ["ADMIN"];

function page(node: ReactNode, roles?: Role[]) {
  const content = <Suspense fallback={<SkeletonRows rows={6} />}>{node}</Suspense>;
  return roles ? <RequireRole roles={roles}>{content}</RequireRole> : content;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          <RequireAuth>
            <AppShell />
          </RequireAuth>
        }
      >
        <Route index element={<HomeRedirect />} />
        <Route path="/dashboard" element={page(<DashboardPage />, STAFF)} />
        <Route path="/attendance/live" element={page(<LiveAttendancePage />, STAFF)} />
        <Route path="/students" element={page(<StudentsPage />, STAFF)} />
        <Route path="/students/:id" element={page(<StudentDetailPage />, STAFF)} />
        <Route path="/students/:id/enroll" element={page(<EnrollmentWizardPage />, ADMIN)} />
        <Route path="/courses" element={page(<CoursesPage />, STAFF)} />
        <Route path="/courses/:id" element={page(<CourseDetailPage />, STAFF)} />
        <Route path="/sessions" element={page(<SessionsPage />, STAFF)} />
        <Route path="/sessions/:id" element={page(<SessionDetailPage />, STAFF)} />
        <Route path="/reviews" element={page(<ReviewsPage />, STAFF)} />
        <Route path="/reports" element={page(<ReportsPage />, STAFF)} />
        <Route path="/ai-lab" element={page(<AiLabPage />, ["ADMIN", "EVALUATOR"])} />
        <Route path="/privacy" element={page(<PrivacyPage />, ADMIN)} />
        <Route path="/audit" element={page(<AuditPage />, ADMIN)} />
        <Route path="/settings" element={page(<SettingsPage />)} />
        <Route path="*" element={<EmptyState title="Page not found" body="The page you requested does not exist." />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
          <AuthProvider>
            <AppRoutes />
          </AuthProvider>
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
}
