import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import { api, qk } from "@/api/endpoints";
import { Card, Input, PageHeader, Pagination, Select, TableWrap } from "@/components/ui/Layout";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/States";
import { fmtDateTime, humanize } from "@/lib/format";

// Must match resource_type values written by backend/app (audit(...) calls).
const RESOURCES = ["user", "student", "consent", "course", "session", "review", "report", "evaluation_run", "model_config", "deletion_request", "settings", "engine", "system"];

export default function AuditPage() {
  const [actor, setActor] = useState("");
  const [deb, setDeb] = useState("");
  const [action, setAction] = useState("");
  const [resourceType, setResourceType] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 50;
  useEffect(() => {
    const t = window.setTimeout(() => setDeb(actor.trim()), 300);
    return () => window.clearTimeout(t);
  }, [actor]);
  const [debAction, setDebAction] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDebAction(action.trim()), 300);
    return () => window.clearTimeout(t);
  }, [action]);
  useEffect(() => setPage(1), [deb, debAction, resourceType, from, to]);

  const q = { actor: deb, action: debAction, resourceType, from, to, page, pageSize };
  const list = useQuery({ queryKey: qk.audit(q), queryFn: () => api.audit.list(q), placeholderData: (p) => p });

  return (
    <>
      <PageHeader title="Audit log" subtitle="Read-only record of security-relevant actions. Secrets, embeddings and frames are never logged." />
      <Card bodyClassName="p-0">
        <div className="grid grid-cols-1 gap-3 border-b border-border p-4 sm:grid-cols-2 xl:grid-cols-5">
          <label><span className="label">Actor email</span><Input value={actor} onChange={(e) => setActor(e.target.value)} placeholder="Contains…" /></label>
          <label><span className="label">Action</span><Input value={action} onChange={(e) => setAction(e.target.value)} placeholder="e.g. session.close" /></label>
          <label><span className="label">Resource</span>
            <Select value={resourceType} onChange={(e) => setResourceType(e.target.value)}>
              <option value="">Any resource</option>
              {RESOURCES.map((r) => <option key={r} value={r}>{humanize(r)}</option>)}
            </Select>
          </label>
          <label><span className="label">From</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label><span className="label">To</span><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        {list.isError ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data ? <SkeletonRows rows={10} className="p-4" /> : list.data.items.length === 0 ? (
          <EmptyState icon={<ScrollText className="h-5 w-5" aria-hidden />} title="No audit events match" />
        ) : (
          <>
            <TableWrap label="Audit events">
              <table className="table-base min-w-[900px]">
                <thead><tr><th scope="col">Time</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Resource</th><th scope="col">Reference</th><th scope="col">Details</th></tr></thead>
                <tbody>{list.data.items.map((a) => (
                  <tr key={a.id}>
                    <td className="whitespace-nowrap font-mono text-xs">{fmtDateTime(a.createdAt)}</td>
                    <td>{a.actorEmail ?? <span className="text-text-muted">system</span>}</td>
                    <td className="font-mono text-xs text-text">{a.action}</td>
                    <td>{humanize(a.resourceType)}</td>
                    <td className="max-w-[160px] truncate font-mono text-xs" title={a.resourceRef ?? ""}>{a.resourceRef ?? "—"}</td>
                    <td className="max-w-[320px] font-mono text-[11px] text-text-muted">
                      {Object.keys(a.safeMetadata).length === 0 ? "—" : Object.entries(a.safeMetadata).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join("  ")}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </TableWrap>
            <Pagination page={page} pageSize={pageSize} total={list.data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}
