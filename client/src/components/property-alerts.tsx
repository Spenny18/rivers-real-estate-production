import type { previewDraft } from "../../../server/lead-alert-cron";
// Property alerts: MLS searches a contact is emailed about (new listings and
// price reductions, or a market snapshot) daily, weekly or monthly.
//
//   ContactPropertyAlerts  the list + "New alert" for one CRM contact, shown in
//                          the CRM contact drawer and the inbox side panel
//   AlertFilterFields      the search filters form, shared with /admin/saved-searches
//
// Server: server/contact-alerts.ts (list / create) and /api/saved-searches/:id
// (edit, pause, send now, preview, delete). The hourly cron sends them.

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, Edit3, Eye, Loader2, Plus, Search, Send, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiErrorMessage, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { formatPrice, formatPriceCompact, timeAgoShort } from "@/lib/format";

// ---- Filters ---------------------------------------------------------------------------

export interface AlertFilters {
  q?: string;
  minPrice?: number;
  maxPrice?: number;
  beds?: string;
  baths?: string;
  propertyType?: string;
  neighbourhood?: string;
  propertySubTypes?: string;
  cities?: string;
  subdivisions?: string;
  districts?: string;
}

export const EMPTY_ALERT_FILTERS: AlertFilters = {
  q: "",
  minPrice: undefined,
  maxPrice: undefined,
  beds: "any",
  baths: "any",
  propertyType: "any",
  neighbourhood: "",
};

const csvList = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** A short human summary of a search's filters: ["Aspen Woods", "$800K – $1.2M", "4+ bd"]. */
export function alertFilterChips(f: AlertFilters): string[] {
  const out: string[] = [];
  const places = [...csvList(f.subdivisions), ...csvList(f.districts), ...(f.neighbourhood ? [f.neighbourhood] : [])];
  if (places.length) out.push(places.length > 3 ? `${places.slice(0, 3).join(", ")} +${places.length - 3}` : places.join(", "));
  const cities = csvList(f.cities);
  if (cities.length) out.push(cities.join(", "));
  if (f.propertyType && f.propertyType !== "any") out.push(f.propertyType);
  const subTypes = csvList(f.propertySubTypes);
  if (subTypes.length) out.push(subTypes.join(", "));
  if (f.minPrice || f.maxPrice) {
    out.push(`${f.minPrice ? formatPriceCompact(f.minPrice) : "any"} – ${f.maxPrice ? formatPriceCompact(f.maxPrice) : "any"}`);
  }
  if (f.beds && f.beds !== "any") out.push(`${f.beds}+ bd`);
  if (f.baths && f.baths !== "any") out.push(`${f.baths}+ ba`);
  if (f.q) out.push(`"${f.q}"`);
  return out;
}

/** The search filters form: price, beds/baths, type, sub-types, cities, communities, keyword. */
export function AlertFilterFields({ value, onChange }: { value: AlertFilters; onChange: (next: AlertFilters) => void }) {
  const set = (patch: Partial<AlertFilters>) => onChange({ ...value, ...patch });
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label className="eyebrow text-muted-foreground">Min price</Label>
          <Input
            inputMode="numeric"
            value={value.minPrice ?? ""}
            onChange={(e) => set({ minPrice: e.target.value ? Number(e.target.value.replace(/[^\d]/g, "")) || undefined : undefined })}
            placeholder="$"
            className="mt-1.5 rounded-sm"
            data-testid="alert-min-price"
          />
        </div>
        <div>
          <Label className="eyebrow text-muted-foreground">Max price</Label>
          <Input
            inputMode="numeric"
            value={value.maxPrice ?? ""}
            onChange={(e) => set({ maxPrice: e.target.value ? Number(e.target.value.replace(/[^\d]/g, "")) || undefined : undefined })}
            placeholder="$"
            className="mt-1.5 rounded-sm"
            data-testid="alert-max-price"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label className="eyebrow text-muted-foreground">Beds (min)</Label>
          <Input
            value={value.beds === "any" ? "" : value.beds ?? ""}
            onChange={(e) => set({ beds: e.target.value || "any" })}
            placeholder="any"
            className="mt-1.5 rounded-sm"
          />
        </div>
        <div>
          <Label className="eyebrow text-muted-foreground">Baths (min)</Label>
          <Input
            value={value.baths === "any" ? "" : value.baths ?? ""}
            onChange={(e) => set({ baths: e.target.value || "any" })}
            placeholder="any"
            className="mt-1.5 rounded-sm"
          />
        </div>
      </div>

      <div>
        <Label className="eyebrow text-muted-foreground">Property type</Label>
        <select
          value={value.propertyType ?? "any"}
          onChange={(e) => set({ propertyType: e.target.value === "any" ? undefined : e.target.value })}
          className="mt-1.5 w-full h-10 rounded-sm border border-border bg-background px-3 text-sm"
        >
          <option value="any">Any property type</option>
          <option value="Detached">Detached</option>
          <option value="Semi-Detached">Semi-Detached</option>
          <option value="Row/Townhouse">Row / Townhouse</option>
          <option value="Apartment">Apartment</option>
          <option value="Duplex">Duplex</option>
          <option value="Land">Land</option>
        </select>
      </div>

      <div>
        <Label className="eyebrow text-muted-foreground">Property sub-types</Label>
        <CsvCheckboxes
          value={value.propertySubTypes ?? ""}
          onChange={(v) => set({ propertySubTypes: v || undefined })}
          options={["Detached", "Semi Detached (Half Duplex)", "Row/Townhouse", "Apartment", "Full Duplex", "Recreational"]}
        />
      </div>

      <div>
        <Label className="eyebrow text-muted-foreground">Cities</Label>
        <CsvCheckboxes
          value={value.cities ?? ""}
          onChange={(v) => set({ cities: v || undefined })}
          options={[
            "Calgary",
            "Airdrie",
            "Cochrane",
            "Okotoks",
            "Chestermere",
            "Strathmore",
            "Rocky View County",
            "Foothills County",
            "Canmore",
            "Banff",
          ]}
        />
      </div>

      <div>
        <Label className="eyebrow text-muted-foreground">Communities (subdivisions)</Label>
        <DistinctCheckboxes
          field="subdivision"
          value={value.subdivisions ?? ""}
          onChange={(v) => set({ subdivisions: v || undefined })}
          placeholder="Search communities…"
        />
      </div>

      <div>
        <Label className="eyebrow text-muted-foreground">Districts</Label>
        <DistinctCheckboxes
          field="district"
          value={value.districts ?? ""}
          onChange={(v) => set({ districts: v || undefined })}
          placeholder="Search districts…"
        />
      </div>

      <div>
        <Label className="eyebrow text-muted-foreground">Neighbourhood (legacy)</Label>
        <Input
          value={value.neighbourhood ?? ""}
          onChange={(e) => set({ neighbourhood: e.target.value })}
          placeholder="Aspen Woods, Upper Mount Royal…"
          className="mt-1.5 rounded-sm"
        />
      </div>

      <div>
        <Label className="eyebrow text-muted-foreground">Search text</Label>
        <Input
          value={value.q ?? ""}
          onChange={(e) => set({ q: e.target.value })}
          placeholder="Address, MLS#, keyword…"
          className="mt-1.5 rounded-sm"
        />
      </div>
    </>
  );
}

// Toggle a value in a comma-separated string (csv).
function csvHas(csv: string, value: string): boolean {
  return csvList(csv).includes(value);
}
function csvToggle(csv: string, value: string): string {
  const set = new Set(csvList(csv));
  if (set.has(value)) set.delete(value);
  else set.add(value);
  return Array.from(set).join(",");
}

function CsvCheckboxes({ options, value, onChange }: { options: string[]; value: string; onChange: (next: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-1.5 mt-1.5">
      {options.map((opt) => {
        const checked = csvHas(value, opt);
        return (
          <label
            key={opt}
            className={`flex items-center gap-2 px-2.5 py-1.5 rounded-sm border cursor-pointer text-[12px] transition-colors ${
              checked ? "bg-foreground text-background border-foreground" : "bg-background border-border hover:bg-secondary/50"
            }`}
          >
            <input type="checkbox" className="h-3.5 w-3.5 rounded-sm shrink-0" checked={checked} onChange={() => onChange(csvToggle(value, opt))} />
            <span className="truncate">{opt}</span>
          </label>
        );
      })}
    </div>
  );
}

// Searchable checkbox list — fetches its options from /api/public/mls/distinct.
function DistinctCheckboxes({
  field,
  value,
  onChange,
  placeholder = "Search…",
}: {
  field: "subdivision" | "district";
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
}) {
  const [search, setSearch] = useState("");
  const { data } = useQuery<{ values: string[] }>({
    queryKey: ["/api/public/mls/distinct", field],
    queryFn: async () => (await apiRequest("GET", `/api/public/mls/distinct?field=${field}`)).json(),
    staleTime: 1000 * 60 * 5,
  });
  const all = data?.values ?? [];
  const selected = csvList(value);
  const q = search.trim().toLowerCase();
  const visible = q ? all.filter((v) => v.toLowerCase().includes(q)) : all;
  return (
    <div className="space-y-2 mt-1.5">
      <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={placeholder} className="h-9 rounded-sm" />
      <div className="text-[11px] text-muted-foreground tabular-nums">
        {selected.length} selected · {visible.length} of {all.length} matches
      </div>
      <div className="max-h-[180px] overflow-y-auto border border-border rounded-sm divide-y divide-border">
        {selected
          .filter((s) => !visible.includes(s))
          .map((s) => (
            <label key={`pinned-${s}`} className="flex items-center gap-2 px-2.5 py-1.5 cursor-pointer text-[12px] bg-foreground/5">
              <input type="checkbox" className="h-3.5 w-3.5 rounded-sm shrink-0" checked onChange={() => onChange(csvToggle(value, s))} />
              <span className="truncate">{s}</span>
              <span className="ml-auto text-[10px] text-muted-foreground italic">selected</span>
            </label>
          ))}
        {visible.slice(0, 150).map((opt) => {
          const checked = selected.includes(opt);
          return (
            <label key={opt} className={`flex items-center gap-2 px-2.5 py-1.5 cursor-pointer text-[12px] ${checked ? "bg-foreground/5" : "hover:bg-secondary/40"}`}>
              <input type="checkbox" className="h-3.5 w-3.5 rounded-sm shrink-0" checked={checked} onChange={() => onChange(csvToggle(value, opt))} />
              <span className="truncate">{opt}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

// ---- One contact's alerts ------------------------------------------------------------

type AlertType = "listings" | "snapshot";
type Frequency = "instant" | "daily" | "weekly" | "monthly";

export interface ContactAlert {
  id: number;
  name: string;
  filters: AlertFilters;
  alertType: AlertType;
  frequency: Frequency;
  emailAlerts: boolean;
  active: boolean;
  emailRecipient: string | null;
  lastSentAt: string | null;
  lastMatchCount: number;
  createdAt: string;
  source: "contact" | "lead" | "portal";
  sendsTo: string | null;
  /** The address it goes to unsubscribed from property alerts: nothing sends. */
  unsubscribed?: boolean;
}

type SelectedHome = NonNullable<ReturnType<typeof previewDraft>>["activePreview"]["items"][number];

interface AlertsResponse {
  contactEmail: string | null;
  alerts: ContactAlert[];
  hasEmail: boolean;
  suggestion: { name: string; filters: AlertFilters; basedOn: number } | null;
  sendingConfigured: boolean;
}

interface Draft {
  name: string;
  alertType: AlertType;
  frequency: Frequency;
  emailRecipient: string;
  filters: AlertFilters;
}

const FREQ_LABEL: Record<Frequency, string> = { instant: "Instant", daily: "Daily", weekly: "Weekly", monthly: "Monthly" };
const SOURCE_LABEL: Record<ContactAlert["source"], string | null> = {
  contact: null,
  lead: "from their website lead",
  portal: "they set this up in their portal",
};

const isPaused = (a: ContactAlert) => !a.emailAlerts || !a.active;

export function ContactPropertyAlerts({
  fubId,
  contactName,
  variant = "drawer",
}: {
  fubId: string;
  contactName?: string | null;
  /** "drawer": the CRM contact dialog. "panel": the narrow inbox side panel. */
  variant?: "drawer" | "panel";
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = [`/api/admin/crm/contacts/${fubId}/alerts`];
  const { data, isLoading } = useQuery<AlertsResponse>({ queryKey: key });
  const alerts = data?.alerts ?? [];

  const [editing, setEditing] = useState<ContactAlert | null>(null);
  const [open, setOpen] = useState(false);
  const [fromSuggestion, setFromSuggestion] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [draft, setDraft] = useState<Draft>(blankDraft());

  const [homes, setHomes] = useState<SelectedHome[]>([]);
  const [review, setReview] = useState<{recipient: string; requestId: string} | null>(null);
  const recipient = draft.emailRecipient.trim() || data?.contactEmail || "";
  const [message, setMessage] = useState("");
  const selectionUrl = `/api/admin/crm/contacts/${encodeURIComponent(fubId)}/selected-homes`;
  function selectionBody() {
    if (!review || !homes.length) throw Error("Review the selection first.");
    return {
      ...review, message, override: !!draft.emailRecipient.trim(),
      homes: homes.map(({id, listPrice, fullAddress, mlsNumber}) => ({id, listPrice, fullAddress, mlsNumber})),
    };
  }
  const emailPreview = useMutation({
    retry: false, gcTime: 0,
    mutationFn: async (): Promise<{subject: string; html: string; previewId: string}> =>
      (await apiRequest("POST", selectionUrl + "/preview", selectionBody())).json(),
  });
  const sendOnce = useMutation({
    retry: false,
    mutationFn: async () => {
      if (!emailPreview.data) throw Error("Preview the email first.");
      await apiRequest("POST", selectionUrl, {
        ...selectionBody(), previewId: emailPreview.data.previewId,
      });
    },
    onSuccess: () => {
      refresh();
      toast({title: "Selection sent", description: `One email to ${review?.recipient}. No alert was created or changed.`});
      setOpen(false);
      setHomes([]);
      setReview(null);
    },
  });
  function toggleHome(home: SelectedHome) {
    setHomes(list => list.some(h => h.id === home.id) ? list.filter(h => h.id !== home.id) : [...list, home]);
  }

  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: [`/api/admin/inbox/contact/${fubId}`] });
    qc.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith("/api/admin/inbox/conversations") });
    qc.invalidateQueries({ queryKey: ["/api/saved-searches"] });
  };
  const onError = (e: unknown) => toast({ title: "Couldn't do that", description: apiErrorMessage(e), variant: "destructive" });

  function openCreate() {
    const s = data?.suggestion;
    setEditing(null);
    setFromSuggestion(!!s);
    setDraft(s ? { ...blankDraft(), name: s.name, filters: { ...EMPTY_ALERT_FILTERS, ...s.filters } } : blankDraft());
    setHomes([]); setReview(null); sendOnce.reset(); setMessage(""); emailPreview.reset();
    setPreviewing(false);
    setOpen(true);
  }
  function openEdit(a: ContactAlert) {
    setEditing(a);
    setFromSuggestion(false);
    setDraft({
      name: a.name,
      alertType: a.alertType,
      frequency: a.frequency,
      emailRecipient: a.emailRecipient ?? "",
      filters: { ...EMPTY_ALERT_FILTERS, ...a.filters },
    });
    setHomes([]); setReview(null); sendOnce.reset(); setMessage(""); emailPreview.reset();
    setPreviewing(false);
    setOpen(true);
  }

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        name: draft.name.trim(),
        alertType: draft.alertType,
        frequency: draft.frequency,
        emailRecipient: draft.emailRecipient.trim() || null,
        filters: draft.filters,
      };
      if (editing) return (await apiRequest("PATCH", `/api/saved-searches/${editing.id}`, body)).json();
      return (await apiRequest("POST", `/api/admin/crm/contacts/${fubId}/alerts`, body)).json();
    },
    onSuccess: () => {
      refresh();
      setOpen(false);
      toast(
        editing
          ? { title: "Alert updated" }
          : {
              title: "Property alert set up",
              description: "The first email goes out within the hour if anything matches. Use Send now to send one right away.",
            },
      );
    },
    onError,
  });

  const togglePause = useMutation({
    mutationFn: async (a: ContactAlert) =>
      apiRequest("PATCH", `/api/saved-searches/${a.id}`, isPaused(a) ? { emailAlerts: true, active: true } : { emailAlerts: false }),
    onSuccess: refresh,
    onError,
  });

  const remove = useMutation({
    mutationFn: async (id: number) => apiRequest("DELETE", `/api/saved-searches/${id}`),
    onSuccess: () => {
      refresh();
      toast({ title: "Alert deleted" });
    },
    onError,
  });

  const sendNow = useMutation({
    mutationFn: async (id: number) => (await apiRequest("POST", `/api/saved-searches/${id}/send`)).json(),
    onSuccess: (r: { sent?: number; errors?: number; matches?: number; error?: string }) => {
      refresh();
      if (r.errors) toast({ title: "Not sent", description: r.error ?? "The email service refused it.", variant: "destructive" });
      else if (r.sent) toast({ title: "Sent", description: `${r.matches ?? 0} matching listing${r.matches === 1 ? "" : "s"} in this one.` });
      else toast({ title: "Not sent", description: r.error ?? "Nothing to send.", variant: "destructive" });
    },
    onError,
  });

  const preview = async (id: number) => {
    // Opened first so the browser doesn't block it as a popup after the await.
    const win = window.open("", "_blank");
    try {
      const html = await (await apiRequest("GET", `/api/saved-searches/${id}/preview`)).text();
      if (win) {
        win.document.open();
        win.document.write(html);
        win.document.close();
      }
    } catch (e) {
      win?.close();
      onError(e);
    }
  };

  const panel = variant === "panel";
  const canSave = !!draft.name.trim() && (!!data?.hasEmail || !!draft.emailRecipient.trim()) && !save.isPending;

  return (
    <div className={panel ? "py-3 border-b border-border" : ""} data-testid="contact-property-alerts">
      <div className="flex items-center justify-between mb-2">
        <div className="font-display text-[10px] tracking-[0.18em] text-muted-foreground flex items-center gap-1.5">
          {panel && <Search className="h-3 w-3" strokeWidth={1.6} />}
          PROPERTY ALERTS
          {alerts.length > 0 && <span className="tabular-nums">({alerts.length})</span>}
        </div>
        {panel ? (
          <button
            type="button"
            onClick={openCreate}
            className="text-[11px] flex items-center gap-0.5 underline underline-offset-2 text-foreground hover:opacity-70"
            data-testid="button-new-property-alert"
          >
            <Plus className="h-3 w-3" /> New alert
          </button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="rounded-sm font-display tracking-[0.14em] text-[10px] h-7"
            onClick={openCreate}
            data-testid="button-new-property-alert"
          >
            + NEW ALERT
          </Button>
        )}
      </div>

      {data && !data.sendingConfigured && (
        <p className="text-[11.5px] text-amber-700 dark:text-amber-400 mb-1.5">Email sending (Resend) isn't set up, so alerts won't go out yet.</p>
      )}

      {isLoading ? (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      ) : alerts.length === 0 ? (
        <p className={`${panel ? "text-[12.5px]" : "text-[13px]"} text-muted-foreground`}>
          {data?.suggestion
            ? `None yet. They've viewed ${data.suggestion.basedOn} listing${data.suggestion.basedOn === 1 ? "" : "s"} recently, so a new alert starts from those.`
            : "None yet. Set one up to email them new listings and price drops that match what they want."}
          {data && !data.hasEmail && " This contact has no email address, so you'll need to type one."}
        </p>
      ) : (
        <div className="space-y-1.5">
          {alerts.map((a) => {
            const chips = alertFilterChips(a.filters);
            const paused = isPaused(a);
            return (
              <div key={a.id} className={`group rounded-sm ${panel ? "py-1" : "px-3 py-2 bg-secondary/40"}`} data-testid={`property-alert-${a.id}`}>
                {/* The inbox panel is narrow: actions go on their own row so the name has the width. */}
                <div className={panel ? "flex flex-col gap-0.5" : "flex items-start justify-between gap-2"}>
                  <div className="min-w-0">
                    <div className={`${panel ? "text-[12.5px]" : "text-[13px]"} truncate ${paused ? "text-muted-foreground" : ""}`}>{a.name}</div>
                    {chips.length > 0 && <div className="text-[11px] text-muted-foreground truncate">{chips.join(" · ")}</div>}
                    <div className="text-[11px] text-muted-foreground">
                      {paused ? (
                        <span className="text-foreground">Paused</span>
                      ) : (
                        <>
                          {FREQ_LABEL[a.frequency] ?? a.frequency} · {a.alertType === "snapshot" ? "market snapshot" : "new listings & price drops"}
                        </>
                      )}
                      {a.lastSentAt ? ` · last sent ${timeAgoShort(a.lastSentAt)}` : !paused ? " · not sent yet" : ""}
                      {SOURCE_LABEL[a.source] && ` · ${SOURCE_LABEL[a.source]}`}
                      {!a.sendsTo && <span className="text-destructive"> · no email address</span>}
                      {a.unsubscribed && <span className="text-destructive"> · they unsubscribed from property alerts, so nothing sends</span>}
                      {a.emailRecipient && a.sendsTo && <span> · to {a.sendsTo}</span>}
                    </div>
                  </div>
                  <div className={`flex items-center shrink-0 ${panel ? "gap-0 -ml-2" : "gap-0.5"}`}>
                    <IconButton
                      title={paused ? "Resume" : "Pause"}
                      onClick={() => togglePause.mutate(a)}
                      disabled={togglePause.isPending}
                      testId={`alert-toggle-${a.id}`}
                    >
                      {paused ? <BellOff className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.6} /> : <Bell className="h-3.5 w-3.5" strokeWidth={1.6} />}
                    </IconButton>
                    <IconButton title="Preview the email" onClick={() => preview(a.id)} testId={`alert-preview-${a.id}`}>
                      <Eye className="h-3.5 w-3.5" strokeWidth={1.6} />
                    </IconButton>
                    <IconButton
                      title={a.sendsTo ? `Send now to ${a.sendsTo}` : "No email address to send to"}
                      onClick={() => {
                        if (confirm(`Email "${a.name}" to ${a.sendsTo} now?`)) sendNow.mutate(a.id);
                      }}
                      disabled={!a.sendsTo || sendNow.isPending}
                      testId={`alert-send-${a.id}`}
                    >
                      {sendNow.isPending && sendNow.variables === a.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" strokeWidth={1.6} />
                      )}
                    </IconButton>
                    <IconButton title="Edit" onClick={() => openEdit(a)} testId={`alert-edit-${a.id}`}>
                      <Edit3 className="h-3.5 w-3.5" strokeWidth={1.6} />
                    </IconButton>
                    <IconButton
                      title="Delete"
                      onClick={() => {
                        if (confirm(`Delete the "${a.name}" alert? ${contactName ?? "They"} will stop getting it.`)) remove.mutate(a.id);
                      }}
                      className="text-destructive"
                      testId={`alert-delete-${a.id}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                    </IconButton>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Dialog open={open} onOpenChange={v => { if (!sendOnce.isPending && !emailPreview.isPending) setOpen(v); }}>
        <DialogContent className={`flex flex-col max-h-[92dvh] ${review && emailPreview.data ? "max-w-3xl" : "max-w-lg"}`}>
          <DialogHeader>
            <DialogTitle className="font-serif text-2xl" style={{ letterSpacing: "-0.01em" }}>
              {review ? emailPreview.data ? "Email preview" : "Review one-time email" : previewing ? "Preview results" : editing ? "Edit property alert" : `New property alert${contactName ? ` for ${contactName}` : ""}`}
            </DialogTitle>
          </DialogHeader>
          {previewing && <div hidden={!!review} className="min-h-0 overflow-y-auto">
            <DraftResults draft={draft} homes={homes} toggle={toggleHome} />
          </div>}
          {review && <div key={emailPreview.data ? "preview" : "compose"} className="space-y-3 overflow-y-auto text-sm">
            <p className="break-all">To <strong>{review.recipient}</strong>{draft.emailRecipient.trim() && " (alternate address)"}</p>
            {emailPreview.data ? <>
              <p>Subject <strong>{emailPreview.data.subject}</strong></p>
              <iframe sandbox="" referrerPolicy="no-referrer" title="One-time property email preview"
                className="block w-full h-[55dvh] border rounded-md bg-white"
                srcDoc={emailPreview.data.html.replace("<head>", '<head><base target="_blank">')} />
            </> : <>
            <label className="block font-medium" htmlFor="selected-home-message">Personal message (optional)</label>
            <textarea id="selected-home-message" className="w-full min-h-32 rounded-md border bg-background p-3"
              value={message} onChange={e => setMessage(e.target.value)} maxLength={3000} disabled={emailPreview.isPending}
              placeholder="Hi, I thought you might like these homes…" />
            <p className="text-xs text-muted-foreground">Include your greeting. Leave blank for the standard introduction. · {message.length.toLocaleString()} / 3,000</p>
            {emailPreview.error && <p role="alert" className="text-destructive">{apiErrorMessage(emailPreview.error)}</p>}
            <p>One email with {homes.length === 1 ? "only this property" : "only these " + homes.length + " properties"}. No alert will be created or changed.</p>
            {homes.map(h => <div key={h.id} className="border-t pt-2">
              <strong>{h.fullAddress}</strong> · {h.city}
              <p>{formatPrice(h.listPrice)} · MLS {h.mlsNumber}</p>
            </div>)}
            </>}
            {sendOnce.error && <p role="alert" className="text-destructive">{apiErrorMessage(sendOnce.error)}</p>}
          </div>}
          <div hidden={previewing} className="space-y-4 max-h-[65vh] overflow-y-auto pr-1">
            {fromSuggestion && data?.suggestion && (
              <div className="text-[12px] rounded-sm bg-secondary/60 px-3 py-2 flex items-start gap-2" data-testid="alert-suggestion-note">
                <Sparkles className="h-3.5 w-3.5 mt-0.5 shrink-0" strokeWidth={1.6} />
                <span>
                  Filled in from the {data.suggestion.basedOn} listing{data.suggestion.basedOn === 1 ? "" : "s"} they've viewed recently. Adjust anything,
                  or{" "}
                  <button
                    type="button"
                    className="underline underline-offset-2"
                    onClick={() => {
                      setFromSuggestion(false);
                      setDraft(blankDraft());
                    }}
                  >
                    start blank
                  </button>
                  .
                </span>
              </div>
            )}

            <div>
              <Label className="eyebrow text-muted-foreground">Name</Label>
              <Input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="Aspen Woods · 4+ bed"
                className="mt-1.5 rounded-sm"
                data-testid="alert-name"
              />
              <p className="text-[11px] text-muted-foreground mt-1">They'll see this in the email subject.</p>
            </div>

            <div>
              <Label className="eyebrow text-muted-foreground">What they get</Label>
              <div className="grid grid-cols-2 gap-2 mt-1.5">
                {(
                  [
                    ["listings", "PROPERTY ALERTS", "New matches + price drops"],
                    ["snapshot", "MARKET SNAPSHOT", "Stats only"],
                  ] as const
                ).map(([v, title, sub]) => (
                  <button
                    key={v}
                    type="button"
                    // A market snapshot can't be instant (it'd be stats every hour).
                    onClick={() =>
                      setDraft({ ...draft, alertType: v, frequency: v === "snapshot" && draft.frequency === "instant" ? "daily" : draft.frequency })
                    }
                    className={`px-3 py-2 rounded-sm border text-[11px] font-display tracking-[0.16em] transition-colors ${
                      draft.alertType === v ? "bg-foreground text-background border-foreground" : "bg-background border-border hover:bg-secondary/40"
                    }`}
                  >
                    {title}
                    <div className="font-sans normal-case tracking-normal text-[10px] mt-0.5 opacity-80">{sub}</div>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <Label className="eyebrow text-muted-foreground">How often</Label>
              <select
                value={draft.frequency}
                onChange={(e) => setDraft({ ...draft, frequency: e.target.value as Frequency })}
                className="mt-1.5 w-full h-10 rounded-sm border border-border bg-background px-3 text-sm"
                data-testid="alert-frequency"
              >
                {draft.alertType !== "snapshot" && <option value="instant">Instant — within the hour a listing hits the MLS</option>}
                <option value="daily">Daily — only when something new matches</option>
                <option value="weekly">Weekly digest</option>
                <option value="monthly">Monthly digest</option>
              </select>
            </div>

            <div>
              <Label className="eyebrow text-muted-foreground">
                {data?.hasEmail ? "Send to a different address (optional)" : "Send to (this contact has no email)"}
              </Label>
              <Input
                type="email"
                value={draft.emailRecipient}
                onChange={(e) => setDraft({ ...draft, emailRecipient: e.target.value })}
                placeholder={data?.hasEmail ? "Leave blank to use the contact's email" : "name@example.com"}
                className="mt-1.5 rounded-sm"
                data-testid="alert-recipient"
              />
            </div>

            <div className="pt-2 border-t border-border font-display text-[10px] tracking-[0.18em] text-muted-foreground">WHAT TO SEARCH FOR</div>
            <AlertFilterFields value={draft.filters} onChange={(filters) => setDraft({ ...draft, filters })} />
          </div>
          {review ? <DialogFooter className="gap-y-2">
            {emailPreview.data ? <>
              <Button type="button" variant="outline" disabled={sendOnce.isPending} onClick={()=>{emailPreview.reset();sendOnce.reset()}}>Edit message</Button>
              <Button type="button" disabled={sendOnce.isPending} onClick={()=>sendOnce.mutate()} data-testid="send-selected-once">
                {sendOnce.isPending ? "Sending…" : "Send once"}
              </Button>
            </> : <>
              <Button type="button" variant="outline" disabled={emailPreview.isPending} onClick={()=>{setReview(null);emailPreview.reset()}}>Back to selection</Button>
              <Button type="button" disabled={emailPreview.isPending} onClick={()=>emailPreview.mutate()} data-testid="preview-selected-email">
                {emailPreview.isPending ? "Preparing…" : "Preview email"}
              </Button>
            </>}
          </DialogFooter> : previewing && homes.length > 0 ? <div className="space-y-2 border-t pt-3">
            <p className="text-sm" aria-live="polite">{homes.length} selected · One-time email</p>
            {!data?.contactEmail && <label className="block text-sm">Send to
              <Input type="email" placeholder="name@example.com" value={draft.emailRecipient}
                onChange={e => setDraft({...draft,emailRecipient:e.target.value})} />
            </label>}
            {!data?.sendingConfigured && <p className="text-sm">Email sending is unavailable.</p>}
            <DialogFooter className="gap-y-2">
              <Button type="button" variant="outline" onClick={()=>setHomes([])}>Clear selection</Button>
              <Button type="button" disabled={!recipient || !data?.sendingConfigured}
                onClick={()=>setReview({recipient,requestId:crypto.randomUUID()})}>Review email</Button>
            </DialogFooter>
          </div> : <DialogFooter className="gap-y-2">
            <Button type="button" variant="outline" disabled={save.isPending} data-testid="alert-draft-preview" onClick={() => setPreviewing(!previewing)}>
              {!previewing && <Eye className="h-4 w-4 mr-1" />}
              {previewing ? "Back to filters" : "Preview results"}
            </Button>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} className="rounded-sm">
              Cancel
            </Button>
            <Button
              type="button" onClick={() => save.mutate()}
              disabled={!canSave}
              className="rounded-sm font-display tracking-[0.14em] text-[11px]"
              data-testid="alert-save"
            >
              {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              {editing ? "SAVE CHANGES" : "SET UP ALERT"}
            </Button>
          </DialogFooter>}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function blankDraft(): Draft {
  return { name: "", alertType: "listings", frequency: "daily", emailRecipient: "", filters: { ...EMPTY_ALERT_FILTERS } };
}

function IconButton({
  title,
  onClick,
  disabled,
  className = "",
  testId,
  children,
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className={`rounded-sm h-7 w-7 ${className}`}
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
    >
      {children}
    </Button>
  );
}

function DraftResults({ draft, homes, toggle }: { draft: Draft; homes: SelectedHome[]; toggle: (home: SelectedHome) => void }) {
  const [page, setPage] = useState(0);
  const { filters, frequency, alertType } = draft;
  const input = { filters, frequency, alertType, page };
  const endpoint = "/api/admin/property-alerts/preview";
  const { data, error, refetch } = useQuery<NonNullable<ReturnType<typeof previewDraft>>>({
    queryKey: [endpoint, input],
    queryFn: async () => (await apiRequest("POST", endpoint, input)).json(),
    retry: false, gcTime: 0,
  });
  if (error) return <p role="alert">Unable to load matches. <Button type="button" variant="outline" onClick={() => refetch()}>Try again</Button></p>;
  if (!data) return <p role="status">Checking MLS matches…</p>;
  const { activePreview: { total, items }, daysBack, samples } = data;
  return (
    <div key={page} className="space-y-4 overflow-y-auto pr-1 text-sm" data-testid="alert-draft-results">
      <p className="text-muted-foreground">Preview only · Nothing saved or sent.</p>
      <div className="rounded-md bg-muted p-3 space-y-1">
        <strong>{alertType === "snapshot" ? "Market snapshot" : "Email activity"} · Last {daysBack === 1 ? "24 hours" : daysBack + " days"}</strong>
        <p>{data.newListings} new listings · {data.priceReductions} price reductions</p>
        {alertType === "snapshot" ? <>
          <p>{data.sold} sold · {data.terminated} terminated</p>
          <p>Average asking {data.averageListPrice ? formatPrice(data.averageListPrice) : "—"} · Average sold {data.averageSoldPrice ? formatPrice(data.averageSoldPrice) : "—"}</p>
        </> : <>
          {frequency === "instant" && <p className="text-xs">Instant alerts track changes after setup. The last 24 hours illustrate a manual send.</p>}
          {(data.newListings + data.priceReductions > 0) && <details>
            <summary className="cursor-pointer py-1">View email highlights</summary>
            {samples.newListings.map(l => <p key={l.id}>New · {l.fullAddress} · {formatPrice(l.listPrice)}</p>)}
            {samples.priceReductions.map(l => <p key={l.id}>Reduced · {l.fullAddress} · {formatPrice(l.oldPrice)} → {formatPrice(l.newPrice)}</p>)}
          </details>}
        </>}
      </div>
      <div>
        <h3 className="font-semibold">{total.toLocaleString("en-CA")} active {total === 1 ? "match" : "matches"}</h3>
        <p className="text-xs text-muted-foreground">{total ? "Select up to 50 homes across pages to send a one-time email." : "No active listings match. Try widening your filters."}</p>
      </div>
      {items.map(l => (
        <div key={l.id} className="flex items-start gap-3 border-t pt-3">
          <input type="checkbox" className="mt-1 h-5 w-5 shrink-0 cursor-pointer"
            aria-label={`Select ${l.fullAddress}, MLS ${l.mlsNumber}`}
            checked={homes.some(h => h.id === l.id)}
            disabled={homes.length >= 50 && !homes.some(h => h.id === l.id)}
            onChange={() => toggle(l)} />
        <a href={`/mls/${encodeURIComponent(l.id)}`} target="_blank" rel="noopener noreferrer" className="flex gap-3 hover:underline">
          {l.heroImage && <img alt="" loading="lazy" src={l.heroImage} className="h-20 w-24 rounded object-cover" />}
          <div>
            <strong>{formatPrice(l.listPrice)}</strong>
            <p>{l.fullAddress}</p>
            <p className="text-xs">{[l.subdivision, l.city, l.propertySubType].filter(Boolean).join(" · ")}</p>
            <p className="text-xs text-muted-foreground">{[l.beds != null && l.beds + " beds", l.baths != null && l.baths + " baths", "MLS " + l.mlsNumber].filter(Boolean).join(" · ")}</p>
          </div>
        </a></div>
      ))}
      {(page > 0 || total > items.length) && <div className="flex justify-between items-center">
        <Button type="button" variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Button>
        Page {page + 1}
        <Button type="button" variant="outline" disabled={(page + 1) * 12 >= total} onClick={() => setPage(page + 1)}>Next</Button>
      </div>}
    </div>
  );
}
