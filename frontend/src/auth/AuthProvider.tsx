import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/api/client";
import { api, qk } from "@/api/endpoints";
import type { LoginIn, MeOut, Role, UserOut } from "@/api/types";

interface AuthCtx {
  user: UserOut | null;
  permissions: string[];
  loading: boolean;
  error: unknown;
  login: (body: LoginIn) => Promise<MeOut>;
  logout: () => Promise<void>;
  hasRole: (...roles: Role[]) => boolean;
}

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: qk.me,
    queryFn: async () => {
      try {
        return await api.auth.me();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 60_000,
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  });

  useEffect(() => {
    const onUnauth = () => qc.setQueryData(qk.me, null);
    window.addEventListener("sa:unauthenticated", onUnauth);
    return () => window.removeEventListener("sa:unauthenticated", onUnauth);
  }, [qc]);

  // Drop every cached query EXCEPT "me". qc.clear() would also remove the "me" query
  // that useQuery above is subscribed to, so the new user would never reach the UI.
  const resetOtherQueries = useCallback(() => {
    const meKey = JSON.stringify(qk.me);
    qc.removeQueries({ predicate: (q) => JSON.stringify(q.queryKey) !== meKey });
  }, [qc]);

  const login = useCallback(
    async (body: LoginIn) => {
      const res = await api.auth.login(body);
      resetOtherQueries();
      qc.setQueryData(qk.me, res);
      return res;
    },
    [qc, resetOtherQueries],
  );

  const logout = useCallback(async () => {
    try {
      await api.auth.logout();
    } finally {
      resetOtherQueries();
      qc.setQueryData(qk.me, null);
    }
  }, [qc, resetOtherQueries]);

  const value = useMemo<AuthCtx>(() => {
    const user = me.data?.user ?? null;
    return {
      user,
      permissions: me.data?.permissions ?? [],
      loading: me.isLoading,
      error: me.error,
      login,
      logout,
      hasRole: (...roles) => !!user && roles.includes(user.role),
    };
  }, [me.data, me.isLoading, me.error, login, logout]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
