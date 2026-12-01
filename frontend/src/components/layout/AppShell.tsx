import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart3,
  BookOpen,
  CalendarClock,
  ChevronDown,
  ClipboardCheck,
  Cpu,
  FlaskConical,
  LayoutDashboard,
  LogOut,
  Menu,
  ScanFace,
  ScrollText,
  Settings,
  ShieldCheck,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { api, qk } from "@/api/endpoints";
import type { Role } from "@/api/types";
import { useAuth } from "@/auth/AuthProvider";
import { useFocusTrap } from "@/components/ui/Dialog";
import { IconButton } from "@/components/ui/Button";
import { cx, humanize } from "@/lib/format";
import { Logo } from "./Logo";

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  roles?: Role[];
}
interface NavGroup {
  label: string;
  items: NavItem[];
}

const STAFF: Role[] = ["ADMIN", "TEACHER"];

export const NAV: NavGroup[] = [
  { label: "Overview", items: [{ to: "/dashboard", label: "Dashboard", icon: LayoutDashboard, roles: STAFF }] },
  {
    label: "Classroom",
    items: [
      { to: "/attendance/live", label: "Live Attendance", icon: ScanFace, roles: STAFF },
      { to: "/students", label: "Students", icon: Users, roles: STAFF },
      { to: "/courses", label: "Courses", icon: BookOpen, roles: STAFF },
      { to: "/sessions", label: "Sessions", icon: CalendarClock, roles: STAFF },
      { to: "/reviews", label: "Reviews", icon: ClipboardCheck, roles: STAFF },
    ],
  },
  {
    label: "Insights",
    items: [
      { to: "/reports", label: "Reports", icon: BarChart3, roles: STAFF },
      { to: "/ai-lab", label: "AI Lab", icon: FlaskConical, roles: ["ADMIN", "EVALUATOR"] },
    ],
  },
  {
    label: "Administration",
    items: [
      { to: "/privacy", label: "Privacy", icon: ShieldCheck, roles: ["ADMIN"] },
      { to: "/audit", label: "Audit Log", icon: ScrollText, roles: ["ADMIN"] },
      { to: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

const TITLES: Record<string, string> = {
  dashboard: "Dashboard",
  attendance: "Attendance",
  live: "Live",
  students: "Students",
  enroll: "Enrollment",
  courses: "Courses",
  sessions: "Sessions",
  reviews: "Reviews",
  reports: "Reports",
  "ai-lab": "AI Lab",
  privacy: "Privacy",
  audit: "Audit Log",
  settings: "Settings",
};

function useVisibleNav() {
  const { user } = useAuth();
  return NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.roles || (user && i.roles.includes(user.role))) })).filter((g) => g.items.length > 0);
}

function NavList({ compact, onNavigate }: { compact: boolean; onNavigate?: () => void }) {
  const groups = useVisibleNav();
  return (
    <nav aria-label="Primary" className="flex-1 overflow-y-auto px-3 py-4">
      {groups.map((g) => (
        <div key={g.label} className="mb-5">
          {compact ? (
            <div className="mx-auto mb-2 h-px w-6 bg-border" aria-hidden />
          ) : (
            <p className="mb-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">{g.label}</p>
          )}
          <ul className="space-y-0.5">
            {g.items.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  onClick={onNavigate}
                  title={compact ? item.label : undefined}
                  aria-label={compact ? item.label : undefined}
                  className={({ isActive }) =>
                    cx(
                      "group relative flex h-10 items-center gap-3 rounded-control text-sm font-semibold transition-colors",
                      compact ? "justify-center px-0" : "px-3",
                      isActive ? "bg-brand-soft text-text" : "text-text-secondary hover:bg-surface-raised hover:text-text",
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive && <span className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-brand" aria-hidden />}
                      <item.icon className={cx("h-[19px] w-[19px] shrink-0", isActive ? "text-brand-text" : "text-text-muted group-hover:text-text-secondary")} aria-hidden />
                      {!compact && <span className="truncate">{item.label}</span>}
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function EngineStatusPill() {
  const q = useQuery({ queryKey: qk.engine, queryFn: api.engine.status, refetchInterval: 30_000, retry: 1 });
  let tone = "border-border text-text-muted";
  let dot = "bg-text-muted";
  let label = "Engine: checking";
  if (q.isError) {
    tone = "border-danger/30 text-danger";
    dot = "bg-danger";
    label = "Engine: unreachable";
  } else if (q.data) {
    const ready = q.data.ready;
    tone = ready ? "border-success/30 text-success" : "border-warning/30 text-warning";
    dot = ready ? "bg-success" : "bg-warning";
    label = ready ? "Engine ready" : "Engine not ready";
  }
  return (
    <Link
      to="/settings#engine"
      className={cx("hidden h-8 items-center gap-2 rounded-full border px-3 text-xs font-semibold sm:inline-flex", tone)}
      title={q.data?.components.map((c) => `${c.name}: ${c.ready ? "ready" : c.detail}`).join("\n")}
    >
      <span className={cx("h-2 w-2 rounded-full", dot)} aria-hidden />
      <Cpu className="h-3.5 w-3.5" aria-hidden />
      {label}
    </Link>
  );
}

function UserMenu() {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  if (!user) return null;
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex h-10 items-center gap-2 rounded-control px-2 text-sm hover:bg-surface-raised"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-soft font-display text-xs font-bold text-brand-text" aria-hidden>
          {user.fullName
            .split(/\s+/)
            .map((p) => p[0])
            .slice(0, 2)
            .join("")
            .toUpperCase()}
        </span>
        <span className="hidden text-left leading-tight md:block">
          <span className="block max-w-[160px] truncate font-semibold">{user.fullName}</span>
          <span className="block text-[11px] text-text-muted">{humanize(user.role)}</span>
        </span>
        <ChevronDown className="h-4 w-4 text-text-muted" aria-hidden />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-40 mt-2 w-60 rounded-card border border-border bg-surface-raised p-1.5 shadow-2xl">
          <div className="border-b border-border px-3 py-2">
            <p className="truncate text-sm font-semibold">{user.fullName}</p>
            <p className="truncate text-xs text-text-muted">{user.email}</p>
          </div>
          <button
            role="menuitem"
            type="button"
            onClick={() => {
              setOpen(false);
              nav("/settings");
            }}
            className="mt-1 flex w-full items-center gap-2 rounded-control px-3 py-2 text-sm text-text-secondary hover:bg-surface hover:text-text"
          >
            <Settings className="h-4 w-4" aria-hidden /> Settings
          </button>
          <button
            role="menuitem"
            type="button"
            onClick={async () => {
              setOpen(false);
              await logout();
              nav("/login", { replace: true });
            }}
            className="flex w-full items-center gap-2 rounded-control px-3 py-2 text-sm text-text-secondary hover:bg-surface hover:text-text"
          >
            <LogOut className="h-4 w-4" aria-hidden /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function Breadcrumb() {
  const { pathname } = useLocation();
  const parts = pathname.split("/").filter(Boolean);
  const crumbs = parts.map((p, i) => ({
    label: TITLES[p] ?? (/^[0-9a-f-]{8,}$/i.test(p) ? "Detail" : humanize(p)),
    to: "/" + parts.slice(0, i + 1).join("/"),
    navigable: i < parts.length - 1 && TITLES[p] !== undefined && p !== "attendance",
  }));
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex items-center gap-1.5 truncate text-sm">
        {crumbs.map((c, i) => (
          <li key={c.to} className="flex min-w-0 items-center gap-1.5">
            {i > 0 && <span className="text-text-muted" aria-hidden>/</span>}
            {c.navigable ? (
              <Link to={c.to} className="truncate text-text-muted hover:text-text">
                {c.label}
              </Link>
            ) : (
              <span className={cx("truncate", i === crumbs.length - 1 ? "font-semibold text-text" : "text-text-muted")} aria-current={i === crumbs.length - 1 ? "page" : undefined}>
                {c.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function MobileDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useFocusTrap(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 md:hidden">
      <div className="absolute inset-0 bg-black/70" aria-hidden onClick={onClose} />
      <div ref={ref} role="dialog" aria-modal="true" aria-label="Navigation" className="absolute inset-y-0 left-0 flex w-[280px] flex-col border-r border-border bg-sidebar">
        <div className="flex h-topbar items-center justify-between px-5">
          <Logo />
          <IconButton label="Close navigation" onClick={onClose}>
            <X className="h-5 w-5" aria-hidden />
          </IconButton>
        </div>
        <NavList compact={false} onNavigate={onClose} />
      </div>
    </div>
  );
}

export function AppShell() {
  const [drawer, setDrawer] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setDrawer(false), [pathname]);

  return (
    <div className="flex min-h-full">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-control focus:bg-brand focus:px-4 focus:py-2 focus:text-white">
        Skip to content
      </a>
      {/* Desktop sidebar (≥1280) */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-sidebar flex-col border-r border-border bg-sidebar xl:flex">
        <div className="flex h-topbar items-center px-6">
          <Link to="/" aria-label="SmartAttend AI home">
            <Logo />
          </Link>
        </div>
        <NavList compact={false} />
        <p className="border-t border-border px-6 py-4 text-[11px] leading-relaxed text-text-muted">Intelligent attendance.<br />Accountable decisions.</p>
      </aside>
      {/* Tablet rail (768–1279) */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-rail flex-col border-r border-border bg-sidebar md:flex xl:hidden">
        <div className="flex h-topbar items-center justify-center">
          <Link to="/" aria-label="SmartAttend AI home">
            <Logo compact />
          </Link>
        </div>
        <NavList compact />
      </aside>
      <MobileDrawer open={drawer} onClose={() => setDrawer(false)} />

      <div className="flex min-w-0 flex-1 flex-col md:pl-rail xl:pl-sidebar">
        <header className="sticky top-0 z-20 flex h-topbar items-center gap-3 border-b border-border bg-canvas/95 px-4 backdrop-blur sm:px-6 lg:px-8">
          <IconButton label="Open navigation" className="md:hidden" onClick={() => setDrawer(true)}>
            <Menu className="h-5 w-5" aria-hidden />
          </IconButton>
          <div className="min-w-0 flex-1">
            <Breadcrumb />
          </div>
          <EngineStatusPill />
          <UserMenu />
        </header>
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-content flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
