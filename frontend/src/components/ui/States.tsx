import type { ReactNode } from "react";
import { AlertOctagon, Lock, PlugZap, RefreshCw, WifiOff } from "lucide-react";
import { ApiError, errorMessage } from "@/api/client";
import { cx } from "@/lib/format";
import { Button } from "./Button";

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx("animate-shimmer rounded-control bg-surface-raised", className)} aria-hidden />;
}

export function SkeletonRows({ rows = 5, className }: { rows?: number; className?: string }) {
  return (
    <div className={cx("space-y-2.5", className)} role="status" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}

export function EmptyState({ icon, title, body, action, className }: { icon?: ReactNode; title: string; body?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cx("flex flex-col items-center justify-center px-6 py-12 text-center", className)}>
      {icon && <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-border bg-surface-raised text-text-muted">{icon}</div>}
      <p className="font-display text-base font-semibold text-text">{title}</p>
      {body && <div className="mt-1 max-w-md text-sm text-text-muted">{body}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Renders the right state for an error: permission denied, engine unavailable, offline, or generic retryable. */
export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  const api = error instanceof ApiError ? error : null;
  let icon = <AlertOctagon className="h-5 w-5" aria-hidden />;
  let title = "Something went wrong";
  if (api?.status === 403) {
    icon = <Lock className="h-5 w-5" aria-hidden />;
    title = "Permission denied";
  } else if (api?.code === "ENGINE_NOT_READY") {
    icon = <PlugZap className="h-5 w-5" aria-hidden />;
    title = "Local AI engine unavailable";
  } else if (api?.code === "DATABASE_UNAVAILABLE") {
    icon = <WifiOff className="h-5 w-5" aria-hidden />;
    title = "Database unreachable";
  } else if (api?.isNetwork) {
    icon = <WifiOff className="h-5 w-5" aria-hidden />;
    title = "Server unreachable";
  } else if (api?.status === 404) {
    title = "Not found";
  }
  return (
    <div role="alert" className={cx("flex flex-col items-center justify-center px-6 py-10 text-center", className)}>
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-danger/30 bg-danger/10 text-danger">{icon}</div>
      <p className="font-display text-base font-semibold">{title}</p>
      <p className="mt-1 max-w-md text-sm text-text-muted">{errorMessage(error)}</p>
      {api?.requestId && <p className="mt-1 font-mono text-xs text-text-muted">Request ID {api.requestId}</p>}
      {onRetry && api?.status !== 403 && (
        <Button className="mt-4" size="sm" icon={<RefreshCw className="h-4 w-4" aria-hidden />} onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function Banner({ tone, icon, children, className }: { tone: "warning" | "info" | "danger"; icon?: ReactNode; children: ReactNode; className?: string }) {
  const cls = {
    warning: "border-warning/30 bg-warning/10 text-warning",
    info: "border-info/30 bg-info/10 text-info",
    danger: "border-danger/30 bg-danger/10 text-danger",
  }[tone];
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cx("flex items-start gap-2.5 rounded-card border px-4 py-3 text-sm", cls, className)}>
      {icon && <span className="mt-0.5 shrink-0">{icon}</span>}
      <div className="min-w-0 text-text-secondary [&_strong]:text-text">{children}</div>
    </div>
  );
}
