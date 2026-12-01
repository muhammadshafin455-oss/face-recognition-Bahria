import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Eye, EyeOff, Lock, ShieldCheck } from "lucide-react";
import { ApiError, errorMessage } from "@/api/client";
import { useAuth } from "@/auth/AuthProvider";
import { Logo } from "@/components/layout/Logo";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Layout";
import { Banner } from "@/components/ui/States";

export const loginSchema = z.object({
  email: z.string().trim().min(1, "Email is required").email("Enter a valid email address"),
  password: z.string().min(1, "Password is required"),
});
type LoginForm = z.infer<typeof loginSchema>;

export function LoginForm({ onSubmit }: { onSubmit: (v: LoginForm) => Promise<void> }) {
  const [show, setShow] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginForm>({ resolver: zodResolver(loginSchema), defaultValues: { email: "", password: "" } });

  const submit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      await onSubmit(values);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setFormError("Invalid email or password.");
      else if (e instanceof ApiError && e.status === 429) setFormError("Too many sign-in attempts. Wait a few minutes and try again.");
      else setFormError(errorMessage(e));
    }
  });

  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Sign in">
      {formError && (
        <Banner tone="danger" icon={<Lock className="h-4 w-4" aria-hidden />}>
          {formError}
        </Banner>
      )}
      <Field label="Email" htmlFor="email" error={errors.email?.message}>
        <Input
          id="email"
          type="email"
          autoComplete="username"
          invalid={!!errors.email}
          aria-describedby={errors.email ? "email-error" : undefined}
          {...register("email")}
        />
      </Field>
      <Field label="Password" htmlFor="password" error={errors.password?.message}>
        <div className="relative">
          <Input
            id="password"
            type={show ? "text" : "password"}
            autoComplete="current-password"
            className="pr-11"
            invalid={!!errors.password}
            aria-describedby={errors.password ? "password-error" : undefined}
            {...register("password")}
          />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-control text-text-muted hover:text-text"
            aria-label={show ? "Hide password" : "Show password"}
            aria-pressed={show}
          >
            {show ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
          </button>
        </div>
      </Field>
      <Button type="submit" variant="primary" className="h-11 w-full" loading={isSubmitting}>
        Sign in
      </Button>
    </form>
  );
}

function ScanMotif() {
  return (
    <svg viewBox="0 0 400 400" className="h-full w-full" aria-hidden focusable="false">
      <defs>
        <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M20 0H0V20" fill="none" stroke="rgb(var(--color-border))" strokeWidth="0.6" />
        </pattern>
      </defs>
      <rect width="400" height="400" fill="url(#grid)" opacity="0.45" />
      <g fill="none" stroke="rgb(var(--color-text))" strokeWidth="3" strokeLinecap="round" opacity="0.9">
        <path d="M110 150V110h40" />
        <path d="M250 110h40v40" />
        <path d="M290 250v40h-40" />
        <path d="M150 290h-40v-40" />
      </g>
      <line x1="110" x2="290" y1="200" y2="200" stroke="rgb(var(--color-brand))" strokeWidth="1.5" opacity="0.7" />
      <circle cx="200" cy="200" r="9" fill="rgb(var(--color-brand))" />
      <circle cx="200" cy="200" r="22" fill="none" stroke="rgb(var(--color-brand))" strokeWidth="1" opacity="0.4" />
    </svg>
  );
}

export function LoginPage() {
  const { user, loading, login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const from = (loc.state as { from?: string } | null)?.from ?? "/";

  if (!loading && user) return <Navigate to={from} replace />;

  return (
    <div className="grid min-h-full lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden flex-col justify-between overflow-hidden border-r border-border bg-sidebar p-12 lg:flex">
        <Logo />
        <div className="mx-auto w-full max-w-[420px]">
          <ScanMotif />
        </div>
        <div className="max-w-md">
          <h2 className="font-display text-3xl font-semibold leading-tight">
            Intelligent attendance.
            <br />
            <span className="text-brand-text">Accountable decisions.</span>
          </h2>
          <p className="mt-4 flex gap-2.5 text-sm leading-relaxed text-text-secondary">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
            Participation is voluntary and consent-based. Face templates are encrypted, processing stays on this laptop, and a manual
            attendance alternative is always available.
          </p>
        </div>
      </section>
      <section className="flex items-center justify-center px-4 py-12 sm:px-8">
        <div className="w-full max-w-[380px]">
          <div className="mb-8 lg:hidden">
            <Logo />
          </div>
          <h1 className="text-[28px] font-semibold">Sign in</h1>
          <p className="mb-6 mt-1.5 text-sm text-text-secondary">Staff access only. Accounts are issued by an administrator.</p>
          <div className="card p-6">
            <LoginForm
              onSubmit={async (v) => {
                await login(v);
                nav(from, { replace: true });
              }}
            />
          </div>
          <p className="mt-6 text-xs leading-relaxed text-text-muted">
            Bahria University · BSCS AI coursework prototype. No public sign-up. Sessions expire automatically and can be revoked.
          </p>
        </div>
      </section>
    </div>
  );
}
