// /admin/crm — the app's own CRM.
//
// Follow Up Boss has been cancelled. Its people, deals, pipelines and history
// were imported into the app's database and stay here; nothing syncs from it.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { RecentlyActiveList } from "@/components/web-activity";
import { NewContactDialog } from "@/components/contact-forms";
import { ExportCard, TaskBoard } from "@/components/notes-tasks";
import { SmartListContacts, SmartListsBar } from "@/components/smart-lists";
import { CrmReports } from "@/components/crm-reports";
import { ContactPage } from "@/components/contact-page";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Activity, Archive, Loader2, Mail, Phone, Search, TrendingUp, Users, Plus } from "lucide-react";
import { Link, useLocation, useSearch } from "wouter";
import { KIND_ICON, duration, money, when, type CrmActivity, type CrmContact, type CrmDeal } from "@/lib/crm";
import { contactIdFromSearch, searchWithContact } from "@shared/contact-url";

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

// ---- Helpers ----------------------------------------------------------------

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
  const [search, setSearch] = useState("");
  // The smart list showing on the Contacts tab; null is "All contacts".
  const [smartList, setSmartList] = useState<number | null>(null);
  // A contact opens as a full page at ?contact=<fubId> (shared/contact-url.ts),
  // the way Follow Up Boss opens a person. Every link the app and its alert
  // emails send lands on it, Back returns to the list, and a reload keeps it.
  const [location, navigate] = useLocation();
  const searchString = useSearch();
  const openContact = contactIdFromSearch(searchString);
  // The list stays mounted (hidden) under an open contact, so its tab, search
  // and smart list are as they were on the way back; the scroll is put back too.
  const listScroll = useRef(0);
  const scroller = () => document.querySelector("main");
  const setOpenContact = (id: string | null) => {
    if (id && !openContact) listScroll.current = scroller()?.scrollTop ?? 0;
    navigate(`${location}${searchWithContact(searchString, id)}`);
  };
  useLayoutEffect(() => {
    const main = scroller();
    if (!main) return;
    main.scrollTop = openContact ? 0 : listScroll.current;
  }, [openContact]);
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
  const [newContactOpen, setNewContactOpen] = useState(false);

  // Both lists arrive already filtered by the query above.
  const filteredContacts = contacts;
  const visibleActivities = activities;

  const contactName = (fubId: string | null) =>
    contacts.find((c) => c.fubId === fubId)?.name ?? null;

  return (
    <AppShell pageTitle={openContact ? "Contact" : "CRM"}>
      {openContact && (
        <ContactPage key={openContact} contactId={openContact} onBack={() => setOpenContact(null)} />
      )}
      <div className={`p-6 max-w-[1200px] mx-auto ${openContact ? "hidden" : ""}`} data-testid="crm-list-view">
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

      <NewContactDialog open={newContactOpen} onOpenChange={setNewContactOpen} onCreated={(id) => setOpenContact(id)} />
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
