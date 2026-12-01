import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  CircleDashed,
  CircleHelp,
  Clock,
  Eye,
  Hand,
  Info,
  Radio,
  ScanFace,
  ShieldAlert,
  ShieldCheck,
  UserX,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { cx, humanize } from "@/lib/format";

export type Tone = "success" | "warning" | "danger" | "info" | "neutral" | "brand";

const toneClass: Record<Tone, string> = {
  success: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/30 bg-warning/10 text-warning",
  danger: "border-danger/30 bg-danger/10 text-danger",
  info: "border-info/30 bg-info/10 text-info",
  neutral: "border-border bg-surface-raised text-text-secondary",
  brand: "border-brand/40 bg-brand-soft text-brand-text",
};

interface Spec {
  tone: Tone;
  icon: LucideIcon;
  label?: string;
}

/** One place mapping every domain status to tone + icon + text (never colour-only; never red for success). */
const STATUS: Record<string, Spec> = {
  // attendance
  PRESENT: { tone: "success", icon: CheckCircle2, label: "Present" },
  ABSENT: { tone: "neutral", icon: UserX, label: "Absent" },
  UNMARKED: { tone: "warning", icon: CircleDashed, label: "Unmarked" },
  // session
  ACTIVE: { tone: "info", icon: Radio, label: "Active" },
  CLOSED: { tone: "neutral", icon: CheckCircle2, label: "Closed" },
  PAUSED: { tone: "warning", icon: Clock, label: "Paused" },
  // review
  PENDING: { tone: "warning", icon: Clock, label: "Pending" },
  RESOLVED: { tone: "success", icon: CheckCircle2, label: "Resolved" },
  DISMISSED: { tone: "neutral", icon: XCircle, label: "Dismissed" },
  // student / consent / biometric
  ENROLLED: { tone: "success", icon: ShieldCheck, label: "Enrolled" },
  NOT_ENROLLED: { tone: "neutral", icon: CircleDashed, label: "Not enrolled" },
  WITHDRAWN: { tone: "warning", icon: Ban, label: "Withdrawn" },
  DELETED: { tone: "neutral", icon: XCircle, label: "Deleted" },
  EXPIRED: { tone: "warning", icon: Clock, label: "Expired" },
  CONSENT_ACTIVE: { tone: "success", icon: ShieldCheck, label: "Consent on file" },
  CONSENT_WITHDRAWN: { tone: "warning", icon: Ban, label: "Consent withdrawn" },
  CONSENT_NONE: { tone: "neutral", icon: CircleHelp, label: "No consent" },
  // live tracks
  DETECTING: { tone: "info", icon: ScanFace, label: "Detecting" },
  QUALITY_ISSUE: { tone: "warning", icon: AlertTriangle, label: "Quality issue" },
  CHECKING_LIVENESS: { tone: "info", icon: Eye, label: "Checking liveness" },
  CHALLENGE: { tone: "brand", icon: Hand, label: "Challenge" },
  VERIFIED: { tone: "success", icon: CheckCircle2, label: "Verified" },
  UNKNOWN: { tone: "neutral", icon: CircleHelp, label: "Unknown" },
  REVIEW: { tone: "warning", icon: Clock, label: "Review" },
  SPOOF_SUSPECTED: { tone: "danger", icon: ShieldAlert, label: "Spoof suspected" },
  ALREADY_MARKED: { tone: "success", icon: CheckCircle2, label: "Already marked" },
  NOT_ELIGIBLE: { tone: "neutral", icon: Ban, label: "Not eligible" },
  // decision outcomes
  LOW_QUALITY: { tone: "warning", icon: AlertTriangle, label: "Low quality" },
  AMBIGUOUS: { tone: "warning", icon: CircleHelp, label: "Ambiguous" },
  CHALLENGE_REQUIRED: { tone: "brand", icon: Hand, label: "Challenge required" },
  LIVENESS_FAILED: { tone: "danger", icon: ShieldAlert, label: "Liveness failed" },
  ENGINE_ERROR: { tone: "danger", icon: XCircle, label: "Engine error" },
  // deletion
  REQUESTED: { tone: "warning", icon: Clock, label: "Requested" },
  COMPLETED: { tone: "success", icon: CheckCircle2, label: "Completed" },
  FAILED: { tone: "danger", icon: XCircle, label: "Failed" },
  // evaluation
  SYNTHETIC: { tone: "warning", icon: AlertTriangle, label: "Synthetic — not measured" },
  MEASURED: { tone: "info", icon: Info, label: "Measured" },
  // misc
  READY: { tone: "success", icon: CheckCircle2, label: "Ready" },
  NOT_READY: { tone: "warning", icon: AlertTriangle, label: "Not ready" },
  ARCHIVED: { tone: "neutral", icon: Ban, label: "Archived" },
  OVERDUE: { tone: "warning", icon: Clock, label: "Retention overdue" },
  VALIDATED: { tone: "success", icon: ShieldCheck, label: "Validated" },
  UNVALIDATED: { tone: "warning", icon: AlertTriangle, label: "Unvalidated" },
};

export function statusSpec(status: string): Spec {
  return STATUS[status] ?? { tone: "neutral", icon: Info, label: humanize(status) };
}

export interface StatusChipProps {
  status: string;
  label?: string;
  tone?: Tone;
  size?: "sm" | "md";
  className?: string;
}

export function StatusChip({ status, label, tone, size = "sm", className }: StatusChipProps) {
  const spec = statusSpec(status);
  const Icon = spec.icon;
  const text = label ?? spec.label ?? humanize(status);
  return (
    <span
      data-status={status}
      className={cx(
        "inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border font-medium",
        size === "sm" ? "h-6 px-2 text-xs" : "h-7 px-2.5 text-[13px]",
        toneClass[tone ?? spec.tone],
        className,
      )}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="truncate">{text}</span>
    </span>
  );
}

export function ToneBadge({ tone, children, className }: { tone: Tone; children: React.ReactNode; className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium", toneClass[tone], className)}>
      {children}
    </span>
  );
}
