import { cx } from "@/lib/format";

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cx("h-8 w-8", className)} aria-hidden focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className="text-text">
        <path d="M6 12V6h6" />
        <path d="M20 6h6v6" />
        <path d="M26 20v6h-6" />
        <path d="M12 26H6v-6" />
      </g>
      <circle cx="16" cy="16" r="3.4" className="fill-brand" />
    </svg>
  );
}

export function Logo({ compact = false, className }: { compact?: boolean; className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-2.5", className)}>
      <LogoMark />
      {!compact && (
        <span className="font-display text-[19px] font-bold tracking-tight">
          <span className="text-text">SmartAttend</span> <span className="text-brand">AI</span>
        </span>
      )}
      {compact && <span className="sr-only">SmartAttend AI</span>}
    </span>
  );
}
