import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { AppShell } from "@/components/app-shell";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { ChevronLeft, ChevronRight, Eye, MousePointerClick, Paperclip, Search, X } from "lucide-react";

interface EmailLogRow {
  id: string;
  sentAt: string;
  channel: "resend" | "gmail" | "newsletter";
  kind: string;
  kindLabel: string;
  to: string;
  cc: string | null;
  subject: string;
  status: "sent" | "failed" | "not_sent" | string;
  error: string | null;
  isCopy: boolean;
  attachments: string[];
  hasBody: boolean;
  contact: { fubId: string; name: string | null } | null;
  opens: number | null;
  clicks: number | null;
  firstOpenedAt: string | null;
}

interface EmailLogResponse {
  rows: EmailLogRow[];
  total: number;
  page: number;
  pageSize: number;
  kinds: Record<string, string>;
}

const ALL = "all";

const DATE_RANGES: Array<{ value: string; label: string }> = [
  { value: ALL, label: "All time" },
  { value: "1", label: "Last 24 hours" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
];

const STATUSES: Array<{ value: string; label: string }> = [
  { value: ALL, label: "Any status" },
  { value: "sent", label: "Sent" },
  { value: "failed", label: "Failed" },
  { value: "not_sent", label: "Not sent" },
];

function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString("en-CA", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), hour: "numeric", minute: "2-digit" });
}

function StatusBadge({ row }: { row: EmailLogRow }) {
  if (row.status === "sent") return <Badge variant="secondary">Sent</Badge>;
  if (row.status === "not_sent") return <Badge variant="outline" title={row.error ?? undefined}>Not sent</Badge>;
  if (row.status === "failed") return <Badge variant="destructive" title={row.error ?? undefined}>Failed</Badge>;
  return <Badge variant="outline">{row.status}</Badge>;
}

function Engagement({ row }: { row: EmailLogRow }) {
  if (row.opens == null) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="inline-flex items-center gap-3 text-sm tabular-nums">
      <span className="inline-flex items-center gap-1" title={row.firstOpenedAt ? `First opened ${formatWhen(row.firstOpenedAt)}` : "Not opened"}>
        <Eye className="h-3.5 w-3.5 text-muted-foreground" />
        {row.opens}
      </span>
      <span className="inline-flex items-center gap-1" title="Link clicks">
        <MousePointerClick className="h-3.5 w-3.5 text-muted-foreground" />
        {row.clicks ?? 0}
      </span>
    </span>
  );
}

function initialContact(): string {
  if (typeof window === "undefined") return "";
  return new URLSearchParams(window.location.search).get("contact") ?? "";
}

export default function AdminEmailLogPage() {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [kind, setKind] = useState(ALL);
  const [status, setStatus] = useState(ALL);
  const [days, setDays] = useState(ALL);
  const [contact, setContact] = useState(initialContact);
  const [copies, setCopies] = useState(false);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<EmailLogRow | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  // Any filter change goes back to the first page.
  useEffect(() => setPage(1), [debounced, kind, status, days, contact, copies]);

  const url = useMemo(() => {
    const p = new URLSearchParams();
    if (debounced) p.set("q", debounced);
    if (kind !== ALL) p.set("kind", kind);
    if (status !== ALL) p.set("status", status);
    if (days !== ALL) p.set("days", days);
    if (contact) p.set("contact", contact);
    if (copies) p.set("copies", "1");
    if (page > 1) p.set("page", String(page));
    const s = p.toString();
    return `/api/admin/email-log${s ? `?${s}` : ""}`;
  }, [debounced, kind, status, days, contact, copies, page]);

  const { data, isLoading, isError } = useQuery<EmailLogResponse>({ queryKey: [url], placeholderData: (prev) => prev });

  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  const pageSize = data?.pageSize ?? 50;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const kinds = data?.kinds ?? {};
  const contactName = contact ? rows.find((r) => r.contact?.fubId === contact)?.contact?.name : null;

  return (
    <AppShell pageTitle="Email log">
      <div className="px-4 sm:px-8 py-7 space-y-4">
        <p className="text-sm text-muted-foreground max-w-3xl">
          Every email the site has sent since the log was switched on: messages you wrote, action plans, property alerts,
          reports, the newsletter, booking and e-sign emails, and notifications to you. Older history is in the Resend
          dashboard.
        </p>

        <Card>
          <CardContent className="p-4 flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search recipient, contact or subject"
                className="pl-8"
                data-testid="input-email-log-search"
              />
            </div>
            <Select value={kind} onValueChange={setKind}>
              <SelectTrigger className="w-[220px]" data-testid="select-email-log-kind">
                <SelectValue placeholder="Any type" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Any type</SelectItem>
                {Object.entries(kinds).map(([k, label]) => (
                  <SelectItem key={k} value={k}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="w-[150px]" data-testid="select-email-log-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUSES.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={days} onValueChange={setDays}>
              <SelectTrigger className="w-[160px]" data-testid="select-email-log-days">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DATE_RANGES.map((d) => (
                  <SelectItem key={d.value} value={d.value}>
                    {d.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex items-center gap-2">
              <Switch id="email-log-copies" checked={copies} onCheckedChange={setCopies} />
              <Label htmlFor="email-log-copies" className="text-sm font-normal">
                Show your copies
              </Label>
            </div>
            {contact && (
              <Badge variant="secondary" className="gap-1 py-1">
                Contact: {contactName ?? contact}
                <button
                  type="button"
                  aria-label="Clear contact filter"
                  onClick={() => {
                    setContact("");
                    window.history.replaceState(null, "", window.location.pathname);
                  }}
                >
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-muted-foreground border-b">
                  <tr>
                    <th className="px-4 py-3 font-medium">Sent</th>
                    <th className="px-4 py-3 font-medium">To</th>
                    <th className="px-4 py-3 font-medium">Subject</th>
                    <th className="px-4 py-3 font-medium">Type</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium whitespace-nowrap">Opens · Clicks</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                        Loading…
                      </td>
                    </tr>
                  )}
                  {isError && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-destructive">
                        Couldn't load the email log.
                      </td>
                    </tr>
                  )}
                  {!isLoading && !isError && rows.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                        No emails match these filters.
                      </td>
                    </tr>
                  )}
                  {rows.map((r) => (
                    <tr
                      key={r.id}
                      className="border-b last:border-0 hover:bg-muted/50 cursor-pointer"
                      onClick={() => setOpen(r)}
                      data-testid={`row-email-${r.id}`}
                    >
                      <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">{formatWhen(r.sentAt)}</td>
                      <td className="px-4 py-3">
                        {r.contact?.name ? (
                          <>
                            <div className="font-medium">{r.contact.name}</div>
                            <div className="text-xs text-muted-foreground">{r.to}</div>
                          </>
                        ) : (
                          <div>{r.to}</div>
                        )}
                        {r.isCopy && <div className="text-xs text-muted-foreground">Your copy</div>}
                      </td>
                      <td className="px-4 py-3 max-w-[300px]">
                        <div className="truncate">{r.subject || <span className="text-muted-foreground">(no subject)</span>}</div>
                        {r.attachments.length > 0 && (
                          <div className="text-xs text-muted-foreground inline-flex items-center gap-1">
                            <Paperclip className="h-3 w-3" />
                            {r.attachments.join(", ")}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 min-w-[120px]">{r.kindLabel}</td>
                      <td className="px-4 py-3">
                        <StatusBadge row={r} />
                        {r.status !== "sent" && r.error && (
                          <div className="text-xs text-muted-foreground max-w-[180px] truncate" title={r.error}>
                            {r.error}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <Engagement row={r} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            {total.toLocaleString()} {total === 1 ? "email" : "emails"}
          </span>
          {pages > 1 && (
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span>
                Page {page} of {pages}
              </span>
              <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>
      </div>

      <EmailViewer row={open} onClose={() => setOpen(null)} />
    </AppShell>
  );
}

function EmailViewer({ row, onClose }: { row: EmailLogRow | null; onClose: () => void }) {
  const { data, isLoading, isError } = useQuery<{ type: "html" | "text"; body: string }>({
    queryKey: [`/api/admin/email-log/${row?.id ?? ""}`],
    enabled: !!row?.hasBody,
    retry: false,
  });

  return (
    <Dialog open={!!row} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col">
        {row && (
          <>
            <DialogHeader>
              <DialogTitle className="pr-6">{row.subject || "(no subject)"}</DialogTitle>
              <DialogDescription asChild>
                <div className="space-y-1 text-sm">
                  <div>
                    To {row.to}
                    {row.cc ? `, cc ${row.cc}` : ""} · {formatWhen(row.sentAt)}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge row={row} />
                    <span>{row.kindLabel}</span>
                    <span>· via {row.channel === "gmail" ? "Gmail" : "Resend"}</span>
                    {row.opens != null && (
                      <span>
                        · {row.opens} {row.opens === 1 ? "open" : "opens"}, {row.clicks ?? 0}{" "}
                        {row.clicks === 1 ? "click" : "clicks"}
                      </span>
                    )}
                    {row.contact && (
                      <Link href={`/admin/crm?contact=${encodeURIComponent(row.contact.fubId)}`} className="underline">
                        Open contact
                      </Link>
                    )}
                  </div>
                  {row.error && <div className="text-destructive">{row.error}</div>}
                  {row.attachments.length > 0 && (
                    <div className="inline-flex items-center gap-1">
                      <Paperclip className="h-3 w-3" /> {row.attachments.join(", ")}
                    </div>
                  )}
                </div>
              </DialogDescription>
            </DialogHeader>
            <div className="flex-1 min-h-[320px] border rounded-md overflow-hidden bg-white">
              {!row.hasBody ? (
                <div className="p-6 text-sm text-muted-foreground">This email's content isn't kept.</div>
              ) : isLoading ? (
                <div className="p-6 text-sm text-muted-foreground">Loading…</div>
              ) : isError || !data ? (
                <div className="p-6 text-sm text-muted-foreground">This email's content isn't kept.</div>
              ) : data.type === "html" ? (
                <iframe
                  title="Email as sent"
                  sandbox=""
                  srcDoc={data.body}
                  className="w-full h-[60vh] border-0"
                />
              ) : (
                <pre className="p-4 text-sm whitespace-pre-wrap font-sans text-black h-[60vh] overflow-auto">{data.body}</pre>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Shown without tracking, so viewing it here doesn't count as an open or click.
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
