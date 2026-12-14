// /admin/crm — the app's own CRM.
//
// Follow Up Boss has been cancelled. Its people, deals, pipelines and history
// were imported into the app's database and stay here; nothing syncs from it.

import { AttachButton, AttachmentChips, useAttachments } from "@/components/email-attachments";
import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { RecentlyActiveList, WebActivityPanel } from "@/components/web-activity";
import { EditContactForm, NewContactDialog } from "@/components/contact-forms";
import { ContactNotesTasks, ExportCard, NoteActions, TaskBoard } from "@/components/notes-tasks";
import { SmartListContacts, SmartListsBar } from "@/components/smart-lists";
import { CrmReports } from "@/components/crm-reports";
import { CommunityReportSubsPanel } from "@/components/community-reports";
import { ContactTagsEditor } from "@/components/tags";
import { ContactPropertyAlerts } from "@/components/property-alerts";
import { ContactEmailPreferences } from "@/components/email-preferences";
import { ContactRecords } from "@/components/contact-records";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Activity,
  Archive,
  CalendarClock,
  CheckCircle2,
  FileText,
  Loader2,
  Mail,
  MessageSquare,
  Phone,
  Search,
  Send,
  TrendingUp,
  Users,
  Plus,
} from "lucide-react";
import { Link } from "wouter";
import { apiErrorMessage, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

// ---- Types ------------------------------------------------------------------

interface Overview {
  contacts: {
    total: number;
    newThisWeek: number;
    byStage: Array<{ stage: string; count: number }>;
  };
  deals: {
    total: number;
    open: number;
    openValue: number;
    wonValue: number;
    stages: Array<{ fubId: string; name: string | null; count: number; value: number }>;
  };
  activity: { calls: number; texts: number; events: number };
  openTasks: CrmActivity[];
}

interface CrmContact {
  fubId: string;
  origin?: "app" | "fub";
  tags?: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  stage: string | null;
  source: string | null;
  assignedTo: string | null;
  fubCreatedAt: string | null;
  lastActivityAt: string | null;
  // On the detail view: imported fields that have been edited in the app.
  editedFields?: string[];
}

interface CrmActivity {
  id: number;
  uid?: string;
  kind: string;
  contactFubId: string | null;
  title: string | null;
  body: string | null;
  direction: string | null;
  outcome: string | null;
  durationSeconds: number | null;
  occurredAt: string | null;
  dueAt: string | null;
  completed: boolean;
}

interface CrmDeal {
  fubId: string;
  name: string | null;
  value: number | null;
  // The counts in the overview are computed on stageFubId, so the cards match
  // on it too. Matching on stageName instead put a deal in every column whose
  // stage happened to share a name, and showed none at all when a deal had an
  // id but no mapped name.
  stageFubId: string | null;
  stageName: string | null;
  status: string | null;
  contactFubId: string | null;
}

// ---- Helpers ----------------------------------------------------------------

function money(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "$0";
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000) return `$${Math.round(n / 1_000)}K`;
  return `$${Math.round(n).toLocaleString("en-CA")}`;
}

function when(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-CA", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
}

function duration(seconds: number | null): string | null {
  if (!seconds || seconds <= 0) return null;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

const KIND_ICON: Record<string, typeof Phone> = {
  call: Phone,
  text: MessageSquare,
  event: Activity,
  note: FileText,
  email: Mail,
  task: CheckCircle2,
  appointment: CalendarClock,
};

/** Debounce so typing in the search box isn't one request per keystroke. */
function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

// =============================================================================

export default function AdminCrmPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  // ?contact=<fubId> opens that contact straight away — the link in a
  // "back on the site" alert email lands here.
  // The smart list showing on the Contacts tab; null is "All contacts".
  const [smartList, setSmartList] = useState<number | null>(null);
  const [openContact, setOpenContact] = useState<string | null>(() =>
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("contact"),
  );
  const [activityKind, setActivityKind] = useState<string>("all");

  const { data: overview, isLoading } = useQuery<Overview>({
    queryKey: ["/api/admin/crm/overview"],
  });
  // The search term and the activity kind go to the server. Filtering the
  // loaded array instead would silently search only the page in hand, so a
  // contact outside the newest 200 could never be found.
  const debouncedSearch = useDebounced(search, 250);
  const { data: contacts = [], isFetching: contactsFetching } = useQuery<CrmContact[]>({
    queryKey: [`/api/admin/crm/contacts?q=${encodeURIComponent(debouncedSearch)}&limit=200`],
  });
  const { data: activities = [] } = useQuery<CrmActivity[]>({
    queryKey: [
      `/api/admin/crm/activities?limit=200${activityKind === "all" ? "" : `&kind=${activityKind}`}`,
    ],
  });
  const { data: deals = [] } = useQuery<CrmDeal[]>({
    queryKey: ["/api/admin/crm/deals?limit=500"],
  });
  const { data: detail, isFetching: detailFetching } = useQuery<{
    contact: CrmContact;
    activities: CrmActivity[];
    deals: CrmDeal[];
  }>({
    queryKey: [`/api/admin/crm/contacts/${openContact}`],
    enabled: !!openContact,
  });

  // Email goes out through Spencer's own Google mailbox, so it threads with
  // replies. A connection
  // made before this existed lacks the send scope, which is worth saying up
  // front rather than at the moment someone presses Send.
  const { data: emailStatus } = useQuery<{ ok: boolean; reason?: string }>({
    queryKey: ["/api/admin/crm/email-status"],
  });
  const [composeOpen, setComposeOpen] = useState(false);
  const [newContactOpen, setNewContactOpen] = useState(false);
  const [editingContact, setEditingContact] = useState(false);
  const [subject, setSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const attachments = useAttachments();

  const sendEmail = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/crm/contacts/${openContact}/email`, {
        subject,
        body: emailBody,
        attachmentIds: attachments.ids,
      });
      return (await res.json()) as { messageId: string };
    },
    onSuccess: () => {
      setComposeOpen(false);
      setSubject("");
      setEmailBody("");
      attachments.clear();
      qc.invalidateQueries({ queryKey: [`/api/admin/crm/contacts/${openContact}`] });
      toast({ title: "Sent", description: "It's in your Gmail Sent folder and this contact's history." });
    },
    onError: (e) =>
      toast({ title: "Couldn't send", description: apiErrorMessage(e), variant: "destructive" }),
  });

  // Both lists arrive already filtered by the query above.
  const filteredContacts = contacts;
  const visibleActivities = activities;

  const contactName = (fubId: string | null) =>
    contacts.find((c) => c.fubId === fubId)?.name ?? null;

  return (
    <AppShell pageTitle="CRM">
      <div className="p-6 max-w-[1200px] mx-auto">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
          <div>
            <h1 className="font-serif text-3xl text-foreground" style={{ letterSpacing: "-0.01em" }}>
              CRM
            </h1>
            <p className="text-sm text-muted-foreground mt-1.5 max-w-2xl">
              Your contacts. New website leads, bookings and portal sign-ups are added here
              automatically, and you can add people by hand. Everything imported from Follow Up
              Boss is kept here and can be edited.
            </p>
          </div>
        </div>

        {/* ---- KPIs ---- */}
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-4 mb-6">
          {[
            { label: "Contacts", value: String(overview?.contacts.total ?? 0), icon: Users },
            { label: "New this week", value: String(overview?.contacts.newThisWeek ?? 0), icon: TrendingUp },
            { label: "Open deals", value: String(overview?.deals.open ?? 0), icon: Activity },
            { label: "Pipeline value", value: money(overview?.deals.openValue ?? 0), icon: TrendingUp },
          ].map((k) => (
            <Card key={k.label}>
              <CardContent className="p-4">
                <div className="flex items-center gap-2 text-[10px] font-display tracking-[0.16em] text-muted-foreground mb-2">
                  <k.icon className="h-3.5 w-3.5" />
                  {k.label.toUpperCase()}
                </div>
                <div
                  className="font-serif text-3xl"
                  data-testid={`crm-stat-${k.label.toLowerCase().replace(/\s/g, "-")}`}
                >
                  {k.value}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        {isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-10">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading CRM…
          </div>
        ) : (
          <Tabs
            defaultValue={
              (typeof window !== "undefined"
                ? (["tasks", "reports"] as const).find((t) => t === new URLSearchParams(window.location.search).get("tab"))
                : undefined) ?? "pipeline"
            }
          >
            <TabsList className="mb-5">
              <TabsTrigger value="pipeline" data-testid="tab-crm-pipeline">Pipeline</TabsTrigger>
              <TabsTrigger value="contacts" data-testid="tab-crm-contacts">Contacts</TabsTrigger>
              <TabsTrigger value="activity" data-testid="tab-crm-activity">Activity</TabsTrigger>
              <TabsTrigger value="website" data-testid="tab-crm-website">Website</TabsTrigger>
              <TabsTrigger value="tasks" data-testid="tab-crm-tasks">Tasks</TabsTrigger>
              <TabsTrigger value="reports" data-testid="tab-crm-reports">Reports</TabsTrigger>
              <TabsTrigger value="export" data-testid="tab-crm-export">Export</TabsTrigger>
            </TabsList>

            {/* ================= PIPELINE ================= */}
            <TabsContent value="pipeline">
              {(overview?.deals.stages.length ?? 0) === 0 ? (
                <Card>
                  <CardContent className="p-10 text-center">
                    <p className="text-sm text-muted-foreground max-w-lg mx-auto leading-relaxed">
                      No pipeline deals were imported from Follow Up Boss. Transactions are tracked
                      under <Link href="/admin/deals" className="underline underline-offset-2">Deals</Link>.
                    </p>
                  </CardContent>
                </Card>
              ) : (
                <>
                <p className="text-[12px] text-muted-foreground mb-3" data-testid="pipeline-imported-note">
                  The pipeline as it stood in Follow Up Boss when it was cancelled, kept for reference. Transactions are
                  tracked under <Link href="/admin/deals" className="underline underline-offset-2">Deals</Link>.
                </p>
                <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3" data-testid="pipeline-board">
                  {overview!.deals.stages.map((s) => (
                    <Card key={s.fubId} data-testid={`stage-${s.fubId}`}>
                      <CardContent className="p-4">
                        <div className="flex items-baseline justify-between gap-2 mb-3">
                          <h3 className="font-serif text-[18px]">{s.name ?? "Unnamed stage"}</h3>
                          <span className="text-[12px] text-muted-foreground shrink-0">
                            {s.count} · {money(s.value)}
                          </span>
                        </div>
                        <div className="space-y-1.5">
                          {deals
                            .filter((d) => d.stageFubId === s.fubId)
                            .slice(0, 6)
                            .map((d) => (
                              <button
                                key={d.fubId}
                                onClick={() => d.contactFubId && setOpenContact(d.contactFubId)}
                                className="w-full text-left px-3 py-2 rounded-sm bg-secondary/40 hover:bg-secondary/70 transition-colors"
                              >
                                <div className="text-[13px] truncate">
                                  {d.name ?? contactName(d.contactFubId) ?? "Untitled deal"}
                                </div>
                                <div className="text-[12px] text-muted-foreground">
                                  {money(d.value ?? 0)}
                                </div>
                              </button>
                            ))}
                          {s.count === 0 && (
                            <p className="text-[12px] text-muted-foreground py-1">Nothing here yet.</p>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
                </>
              )}
            </TabsContent>

            {/* ================= WEBSITE ================= */}
            <TabsContent value="website">
              <RecentlyActiveList onOpen={setOpenContact} />
            </TabsContent>

                        {/* ================= CONTACTS ================= */}
            <TabsContent value="contacts">
              <SmartListsBar selected={smartList} onSelect={setSmartList} />
              {smartList !== null ? (
                <SmartListContacts listId={smartList} onOpenContact={setOpenContact} />
              ) : (
              <>
              <div className="flex flex-wrap items-center gap-3 mb-4">
              <Button
                size="sm"
                onClick={() => setNewContactOpen(true)}
                className="rounded-sm h-9 font-display text-[11px] tracking-[0.14em]"
                data-testid="button-new-contact"
              >
                <Plus className="h-3.5 w-3.5 mr-1.5" /> NEW CONTACT
              </Button>
              <div className="relative max-w-md flex-1 min-w-[220px]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name, email, phone, stage…"
                  data-testid="input-crm-search"
                  className="pl-9 rounded-sm"
                />
                {contactsFetching && (
                  <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 animate-spin text-muted-foreground" />
                )}
              </div>
              </div>
              {filteredContacts.length === 0 ? (
                <Card>
                  <CardContent className="p-10 text-center">
                    <p className="text-sm text-muted-foreground">
                      {contacts.length === 0 ? "No contacts synced yet." : "Nothing matches that search."}
                    </p>
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-1.5" data-testid="crm-contact-list">
                  {filteredContacts.map((c) => (
                    <button
                      key={c.fubId}
                      onClick={() => setOpenContact(c.fubId)}
                      data-testid={`crm-contact-${c.fubId}`}
                      className="w-full text-left"
                    >
                      <Card className="hover:border-foreground/30 transition-colors">
                        <CardContent className="p-3.5 flex flex-wrap items-center gap-x-4 gap-y-1">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-medium text-[14px]">{c.name ?? "Unnamed"}</span>
                              {c.stage && (
                                <Badge variant="outline" className="text-[10px] tracking-[0.1em]">
                                  {c.stage.toUpperCase()}
                                </Badge>
                              )}
                            </div>
                            <div className="text-[12px] text-muted-foreground flex flex-wrap gap-x-3">
                              {c.email && (
                                <span className="inline-flex items-center gap-1.5">
                                  <Mail className="h-3 w-3" />
                                  {c.email}
                                </span>
                              )}
                              {c.phone && (
                                <span className="inline-flex items-center gap-1.5">
                                  <Phone className="h-3 w-3" />
                                  {c.phone}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="text-[12px] text-muted-foreground shrink-0 text-right">
                            {c.source && <div>{c.source}</div>}
                            <div>{when(c.lastActivityAt)}</div>
                          </div>
                        </CardContent>
                      </Card>
                    </button>
                  ))}
                  {filteredContacts.length >= 200 && (
                    <p className="text-[12px] text-muted-foreground pt-2">
                      Showing the 200 most recently updated matches — narrow the search to see more.
                    </p>
                  )}
                </div>
              )}
              </>
              )}
            </TabsContent>

            {/* ================= ACTIVITY ================= */}
            <TabsContent value="activity">
              <div className="flex flex-wrap gap-2 mb-4">
                {["all", "call", "text", "event", "task", "appointment"].map((k) => (
                  <button
                    key={k}
                    onClick={() => setActivityKind(k)}
                    data-testid={`filter-activity-${k}`}
                    className={`px-3 py-1.5 rounded-sm text-[11px] font-display tracking-[0.14em] border transition-colors ${
                      activityKind === k
                        ? "bg-foreground text-background border-foreground"
                        : "border-border text-muted-foreground hover:bg-secondary/60"
                    }`}
                  >
                    {k.toUpperCase()}
                  </button>
                ))}
              </div>
              {visibleActivities.length === 0 ? (
                <Card>
                  <CardContent className="p-10 text-center">
                    <p className="text-sm text-muted-foreground">Nothing to show for this filter.</p>
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-1.5" data-testid="crm-activity-list">
                  {visibleActivities.map((a) => {
                    const Icon = KIND_ICON[a.kind] ?? Activity;
                    const dur = duration(a.durationSeconds);
                    return (
                      <Card key={a.id}>
                        <CardContent className="p-3.5 flex items-start gap-3">
                          <Icon className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[14px] font-medium">{a.title ?? a.kind}</span>
                              {a.direction && (
                                <Badge variant="outline" className="text-[10px] tracking-[0.1em]">
                                  {a.direction.toUpperCase()}
                                </Badge>
                              )}
                              {a.outcome && (
                                <span className="text-[12px] text-muted-foreground">{a.outcome}</span>
                              )}
                              {dur && <span className="text-[12px] text-muted-foreground">{dur}</span>}
                            </div>
                            {a.body && (
                              <p className="text-[13px] text-foreground/80 mt-1 leading-relaxed line-clamp-3">
                                {a.body}
                              </p>
                            )}
                            <div className="text-[12px] text-muted-foreground mt-1">
                              {contactName(a.contactFubId) ?? "Unlinked"} · {when(a.occurredAt)}
                            </div>
                          </div>
                          {a.contactFubId && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setOpenContact(a.contactFubId)}
                              className="rounded-sm text-[11px] shrink-0"
                            >
                              OPEN
                            </Button>
                          )}
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </TabsContent>

            {/* ================= TASKS ================= */}
            <TabsContent value="tasks">
              <TaskBoard onOpenContact={setOpenContact} />
            </TabsContent>

            {/* ================= REPORTS (server/crm-reports.ts) ================= */}
            <TabsContent value="reports">
              <CrmReports onOpenContact={setOpenContact} />
            </TabsContent>

            {/* ================= EXPORT ================= */}
            <TabsContent value="export">
              <div className="mb-4">
                <ExportCard />
              </div>
              <ImportedFromFubNote />
            </TabsContent>
          </Tabs>
        )}
      </div>

      {/* ---- Contact detail ---- */}
      <NewContactDialog open={newContactOpen} onOpenChange={setNewContactOpen} onCreated={(id) => setOpenContact(id)} />
      <Dialog
        open={!!openContact}
        onOpenChange={(o) => {
          if (!o) {
            setOpenContact(null);
            setEditingContact(false);
          }
        }}
      >
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="font-serif text-2xl flex items-center gap-2.5">
              {detail?.contact.name ?? "Contact"}
              {detailFetching && (
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground shrink-0" />
              )}
            </DialogTitle>
          </DialogHeader>
          {detail && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-3 text-[12px] -mt-2">
                {detail.contact.origin === "app" ? (
                  <Badge variant="outline">Added in app</Badge>
                ) : (
                  <span className="text-muted-foreground">Imported from Follow Up Boss</span>
                )}
                <Link
                  href={`/admin/inbox?contact=${encodeURIComponent(detail.contact.fubId)}`}
                  className="underline underline-offset-2 text-muted-foreground hover:text-foreground"
                >
                  Open in Inbox
                </Link>
                {!editingContact && (
                  <button
                    onClick={() => setEditingContact(true)}
                    className="underline underline-offset-2 text-muted-foreground hover:text-foreground"
                    data-testid="button-edit-contact"
                  >
                    Edit contact
                  </button>
                )}
              </div>
              {detail.contact.origin !== "app" && (detail.contact.editedFields?.length ?? 0) > 0 && (
                <div className="text-[12px] text-muted-foreground -mt-2" data-testid="contact-edited-fields">
                  Edited here: {detail.contact.editedFields!.join(", ")}.
                </div>
              )}
              {editingContact && (
                <div className="space-y-1.5">
                  <EditContactForm contact={detail.contact} onDone={() => setEditingContact(false)} />
                </div>
              )}
              <ContactNotesTasks contactId={detail.contact.fubId} />
              {/* ---- Compose ----
                  Sends from Spencer's own mailbox, so a reply threads against it. */}
              {detail.contact.email && (
                <div className="rounded-sm border border-border p-3.5">
                  {composeOpen ? (
                    <div className="space-y-2.5">
                      <div className="text-[12px] text-muted-foreground">
                        To <span className="text-foreground">{detail.contact.email}</span>
                      </div>
                      <Input
                        value={subject}
                        onChange={(e) => setSubject(e.target.value)}
                        placeholder="Subject"
                        data-testid="input-email-subject"
                        className="rounded-sm"
                      />
                      <textarea
                        value={emailBody}
                        onChange={(e) => setEmailBody(e.target.value)}
                        placeholder="Write your message…"
                        rows={7}
                        data-testid="input-email-body"
                        className="w-full text-[14px] leading-relaxed rounded-sm border border-border bg-transparent p-3 resize-y"
                        onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
                        onDrop={(e) => {
                          if (!e.dataTransfer.files.length) return;
                          e.preventDefault();
                          attachments.add(e.dataTransfer.files);
                        }}
                      />
                      <AttachmentChips files={attachments.files} onRemove={attachments.remove} />
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          onClick={() => sendEmail.mutate()}
                          disabled={sendEmail.isPending || !subject.trim() || !emailBody.trim() || attachments.uploading || attachments.hasErrors}
                          data-testid="button-send-email"
                          className="rounded-sm text-[11px] font-display tracking-[0.14em]"
                        >
                          {sendEmail.isPending ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin mr-2" /> SENDING…
                            </>
                          ) : (
                            <>
                              <Send className="h-3.5 w-3.5 mr-2" /> SEND
                            </>
                          )}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setComposeOpen(false)}
                          className="rounded-sm text-[11px]"
                        >
                          CANCEL
                        </Button>
                        <AttachButton onFiles={attachments.add} />
                        <span className="text-[11.5px] text-muted-foreground">
                          Sends from your Gmail, so replies come back to you normally.
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setComposeOpen(true)}
                        disabled={!emailStatus?.ok}
                        data-testid="button-compose-email"
                        className="rounded-sm text-[11px] font-display tracking-[0.14em]"
                      >
                        <Send className="h-3.5 w-3.5 mr-2" /> EMAIL
                      </Button>
                      {emailStatus && !emailStatus.ok && (
                        <span className="text-[12px] text-muted-foreground leading-relaxed">
                          {emailStatus.reason}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted-foreground">
                {detail.contact.email && (
                  <a href={`mailto:${detail.contact.email}`} className="inline-flex items-center gap-1.5 hover:text-foreground">
                    <Mail className="h-3.5 w-3.5" />
                    {detail.contact.email}
                  </a>
                )}
                {detail.contact.phone && (
                  <a href={`tel:${detail.contact.phone}`} className="inline-flex items-center gap-1.5 hover:text-foreground">
                    <Phone className="h-3.5 w-3.5" />
                    {detail.contact.phone}
                  </a>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {detail.contact.stage && <Badge variant="outline">{detail.contact.stage}</Badge>}
                {detail.contact.source && <Badge variant="outline">{detail.contact.source}</Badge>}
                {detail.contact.assignedTo && (
                  <Badge variant="outline">{detail.contact.assignedTo}</Badge>
                )}
              </div>
              <ContactTagsEditor contactId={detail.contact.fubId} />

              {detail.deals.length > 0 && (
                <div>
                  <div className="font-display text-[10px] tracking-[0.18em] text-muted-foreground mb-2">
                    DEALS
                  </div>
                  <div className="space-y-1.5">
                    {detail.deals.map((d) => (
                      <div key={d.fubId} className="flex items-center justify-between gap-3 px-3 py-2 rounded-sm bg-secondary/40">
                        <span className="text-[13px]">{d.name ?? "Untitled"}</span>
                        <span className="text-[13px] text-muted-foreground">
                          {d.stageName} · {money(d.value ?? 0)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <ContactRecords
                contact={{
                  fubId: detail.contact.fubId,
                  name: detail.contact.name,
                  email: detail.contact.email,
                  phone: detail.contact.phone,
                  stage: detail.contact.stage,
                }}
              />

              <ContactPropertyAlerts fubId={detail.contact.fubId} contactName={detail.contact.name} />

              {detail.contact.email && (
                <CommunityReportSubsPanel
                  email={detail.contact.email}
                  name={detail.contact.name ?? detail.contact.email}
                  crmContactId={detail.contact.fubId}
                />
              )}

              {detail.contact.email && <ContactEmailPreferences email={detail.contact.email} />}

              {detail.contact.email && <WebActivityPanel email={detail.contact.email} />}

              <div>
                <div className="font-display text-[10px] tracking-[0.18em] text-muted-foreground mb-2">
                  HISTORY
                </div>
                {detail.activities.length === 0 ? (
                  <p className="text-[13px] text-muted-foreground">Nothing recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {detail.activities.map((a) => {
                      const Icon = KIND_ICON[a.kind] ?? Activity;
                      return (
                        <div key={a.id} className="flex items-start gap-2.5">
                          <Icon className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-1" />
                          <div className="min-w-0">
                            <div className="text-[13px]">
                              {a.title ?? a.kind}
                              {a.direction ? ` · ${a.direction}` : ""}
                              {duration(a.durationSeconds) ? ` · ${duration(a.durationSeconds)}` : ""}
                            </div>
                            {a.body && (
                              <p className="text-[12.5px] text-foreground/75 leading-relaxed whitespace-pre-line">{a.body}</p>
                            )}
                            <div className="text-[11.5px] text-muted-foreground">
                              {when(a.occurredAt)}
                              {a.kind === "note" && a.uid && <NoteActions uid={a.uid} body={a.body} />}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}

/** What happened to the Follow Up Boss data, for the Export tab. */
function ImportedFromFubNote() {
  return (
    <Card data-testid="crm-fub-retired">
      <CardContent className="p-5 flex items-start gap-3">
        <Archive className="h-5 w-5 text-muted-foreground shrink-0 mt-0.5" />
        <div>
          <div className="font-medium text-[15px] mb-1">Follow Up Boss has been cancelled</div>
          <p className="text-sm text-muted-foreground leading-relaxed max-w-2xl">
            The contacts, deals, pipelines, notes, tasks, calls, texts and emails imported from it before
            it closed are kept here, and nothing syncs from it any more. Call recordings were stored as
            links to Follow Up Boss, so their audio is no longer available, and texts were only copied for
            contacts that had been opened or backfilled.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
