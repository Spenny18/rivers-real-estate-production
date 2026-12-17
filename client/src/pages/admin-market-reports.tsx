// /admin/market-reports — the community market reports.
//
// Pick a community (or a city) and a property type, look at the two pages,
// generate and keep the report, and manage the monthly set that the server
// generates on its own from the 2nd of each month.

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { RadiusPicker, type Centre } from "@/components/radius-picker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Eye, FileDown, Loader2, Plus, Trash2, Layers, Image as ImageIcon, RefreshCw, Sparkles, SlidersHorizontal, X } from "lucide-react";
import { apiErrorMessage, apiRequest, apiUrl } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuthedImage } from "@/lib/authed-blob";

type Kind = "city" | "subdivision" | "district" | "radius";
const KIND_LABEL: Record<Kind, string> = { city: "City", subdivision: "Community", district: "District", radius: "Radius" };
const KIND_PLURAL: Record<Kind, string> = { city: "cities", subdivision: "communities", district: "districts", radius: "places" };

/** Mirrors server/report-filters.ts ReportFilters. */
interface Filters {
  radius?: { lat: number; lng: number; km: number; label: string };
  yearMin?: number;
  yearMax?: number;
  sqftMin?: number;
  sqftMax?: number;
  garageMin?: number;
  features?: string[];
}
interface FilterOptions {
  features: Array<{ key: string; label: string }>;
  garage: Array<{ min: number; label: string }>;
}
interface Match {
  months: number;
  sales: number;
  medianSoldPrice: number | null;
  active: number;
  featureData: { known: number; total: number } | null;
  title: string;
  filterLine: string | null;
}
interface Draft {
  kind: Kind | null;
  name: string | null;
  city: string | null;
  cls: Cls | null;
  filters: Filters | null;
  notes: string[];
  unapplied: string[];
}

const GARAGE_SHORT: Record<number, string> = { 1: "Garage", 2: "Double garage+", 3: "Triple garage+", 4: "4-car garage+" };

/** A short line for lists: "Built 2005–2015 · 2,500+ sq ft · Walkout basement". */
function describe(f: Filters | null | undefined, featureLabel: (k: string) => string): string {
  if (!f) return "";
  const out: string[] = [];
  if (f.yearMin != null && f.yearMax != null) out.push(`Built ${f.yearMin}–${f.yearMax}`);
  else if (f.yearMin != null) out.push(`Built ${f.yearMin}+`);
  else if (f.yearMax != null) out.push(`Built ≤${f.yearMax}`);
  if (f.sqftMin != null && f.sqftMax != null) out.push(`${f.sqftMin.toLocaleString()}–${f.sqftMax.toLocaleString()} sq ft`);
  else if (f.sqftMin != null) out.push(`${f.sqftMin.toLocaleString()}+ sq ft`);
  else if (f.sqftMax != null) out.push(`under ${f.sqftMax.toLocaleString()} sq ft`);
  if (f.garageMin) out.push(GARAGE_SHORT[f.garageMin] ?? `${f.garageMin}+ garage`);
  for (const k of f.features ?? []) out.push(featureLabel(k));
  return out.join(" · ");
}

const intOrUndef = (v: string): number | undefined => {
  const n = Number(v.replace(/[^0-9]/g, ""));
  return v.trim() && Number.isFinite(n) && n > 0 ? n : undefined;
};
type Cls = "detached" | "semi_detached" | "row" | "apartment" | "all";

const CLASS_LABEL: Record<Cls, string> = {
  detached: "Detached",
  semi_detached: "Semi-Detached",
  row: "Row",
  apartment: "Apartment",
  all: "All residential",
};

interface ScopeOption {
  name: string;
  city?: string;
  sales: number;
}
interface Scopes {
  cities: ScopeOption[];
  subdivisions: ScopeOption[];
  districts: ScopeOption[];
  floor: string | null;
}
interface Preset {
  id: number;
  kind: Kind;
  name: string;
  city: string | null;
  cls: Cls;
  filters: Filters | null;
}
interface StoredReport {
  id: number;
  period: string;
  kind: Kind;
  name: string;
  city: string | null;
  cls: Cls;
  title: string;
  subtitle: string;
  pdfUrl: string;
  png1Url: string;
  png2Url: string;
  png3Url: string | null;
  filters: Filters | null;
  generatedAt: string;
}
interface ReportsPayload {
  reports: StoredReport[];
  defaultPeriod: string;
  batch: {
    running: boolean;
    period: string | null;
    total: number;
    done: number;
    current: string | null;
    errors: string[];
  };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function periodLabel(p: string): string {
  return `${MONTHS[Number(p.slice(5)) - 1]} ${p.slice(0, 4)}`;
}
function shift(p: string, n: number): string {
  const [y, m] = p.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Fetch an authenticated image and hand back an object URL for an <img>. */
export default function AdminMarketReportsPage() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const scopes = useQuery<Scopes>({ queryKey: ["/api/admin/market/scopes"] });
  const presets = useQuery<{ presets: Preset[] }>({ queryKey: ["/api/admin/market/reports/presets"] });
  // The sold history behind every number here. Shown at the top so an empty
  // community list explains itself instead of reading as a broken search.
  const history = useQuery<{
    summary: { rows: number; sold: number; earliestClose: string | null; latestClose: string | null; lastSyncedAt: string | null };
    progress: { running: boolean; mode: string | null; windows: number; windowsDone: number; fetched: number; lastError: string | null };
  }>({
    queryKey: ["/api/admin/mls-sync/history"],
    refetchInterval: (q) => (q.state.data?.progress.running ? 5_000 : 60_000),
  });
  const reports = useQuery<ReportsPayload>({
    queryKey: ["/api/admin/market/reports"],
    refetchInterval: (q) => (q.state.data?.batch.running ? 3_000 : 60_000),
  });

  const [kind, setKind] = useState<Kind>("subdivision");
  const [name, setName] = useState("");
  const [city, setCity] = useState<string | null>(null);
  const [cls, setCls] = useState<Cls>("detached");
  const [period, setPeriod] = useState<string>("");
  const [search, setSearch] = useState("");
  const [previewKey, setPreviewKey] = useState<string | null>(null);

  // ---- Custom filters ----
  const filterOptions = useQuery<FilterOptions>({ queryKey: ["/api/admin/market/reports/filter-options"] });
  const featureLabel = (k: string) => filterOptions.data?.features.find((f) => f.key === k)?.label ?? k;
  const [showFilters, setShowFilters] = useState(false);
  const [centre, setCentre] = useState<Centre | null>(null);
  const [km, setKm] = useState(2);
  const [yearMin, setYearMin] = useState("");
  const [yearMax, setYearMax] = useState("");
  const [sqftMin, setSqftMin] = useState("");
  const [sqftMax, setSqftMax] = useState("");
  const [garageMin, setGarageMin] = useState(0);
  const [features, setFeatures] = useState<string[]>([]);
  const [describeText, setDescribeText] = useState("");
  const [reading, setReading] = useState<{ notes: string[]; unapplied: string[] } | null>(null);

  const filters = useMemo<Filters | null>(() => {
    const f: Filters = {};
    if (kind === "radius" && centre) f.radius = { lat: centre.lat, lng: centre.lng, km, label: centre.label };
    f.yearMin = intOrUndef(yearMin);
    f.yearMax = intOrUndef(yearMax);
    f.sqftMin = intOrUndef(sqftMin);
    f.sqftMax = intOrUndef(sqftMax);
    if (garageMin) f.garageMin = garageMin;
    if (features.length) f.features = features;
    const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) as Filters;
    return Object.keys(clean).length ? clean : null;
  }, [kind, centre, km, yearMin, yearMax, sqftMin, sqftMax, garageMin, features]);
  const filtersJson = filters ? JSON.stringify(filters) : "";
  const activeFilterCount = [yearMin || yearMax, sqftMin || sqftMax, garageMin, ...features].filter(Boolean).length;

  const clearFilters = () => {
    setYearMin("");
    setYearMax("");
    setSqftMin("");
    setSqftMax("");
    setGarageMin(0);
    setFeatures([]);
    setReading(null);
  };

  const interpret = useMutation({
    mutationFn: async () => {
      const r = await apiRequest("POST", "/api/admin/market/reports/interpret", { text: describeText });
      return ((await r.json()) as { draft: Draft }).draft;
    },
    onSuccess: (d) => {
      // Fill the form; every field stays editable.
      if (d.kind) {
        setKind(d.kind);
        if (d.kind === "radius" && d.filters?.radius) {
          setCentre({ lat: d.filters.radius.lat, lng: d.filters.radius.lng, label: d.filters.radius.label, city: d.city });
          setKm(d.filters.radius.km);
          setName("");
          setCity(d.city);
        } else if (d.name) {
          setName(d.name);
          setCity(d.city);
        }
      }
      if (d.cls) setCls(d.cls);
      const f = d.filters ?? {};
      setYearMin(f.yearMin ? String(f.yearMin) : "");
      setYearMax(f.yearMax ? String(f.yearMax) : "");
      setSqftMin(f.sqftMin ? String(f.sqftMin) : "");
      setSqftMax(f.sqftMax ? String(f.sqftMax) : "");
      setGarageMin(f.garageMin ?? 0);
      setFeatures(f.features ?? []);
      setShowFilters(true);
      setReading({ notes: d.notes, unapplied: d.unapplied });
    },
    onError: (e) => toast({ title: "Couldn't read that", description: apiErrorMessage(e), variant: "destructive" }),
  });

  useEffect(() => {
    if (reports.data?.defaultPeriod && !period) setPeriod(reports.data.defaultPeriod);
  }, [reports.data?.defaultPeriod, period]);

  const periods = useMemo(() => {
    const base = reports.data?.defaultPeriod;
    if (!base) return [];
    return Array.from({ length: 13 }, (_, i) => shift(base, -i));
  }, [reports.data?.defaultPeriod]);

  const options = useMemo(() => {
    if (kind === "radius") return [];
    const list = kind === "city" ? scopes.data?.cities ?? [] : kind === "district" ? scopes.data?.districts ?? [] : scopes.data?.subdivisions ?? [];
    const q = search.trim().toLowerCase();
    return (q ? list.filter((o) => o.name.toLowerCase().includes(q)) : list).slice(0, 40);
  }, [scopes.data, kind, search]);

  const scopeReady = kind === "radius" ? !!centre : !!name;
  const query =
    scopeReady && period
      ? `kind=${kind}&name=${encodeURIComponent(kind === "radius" ? "radius" : name)}${city ? `&city=${encodeURIComponent(city)}` : ""}&cls=${cls}&period=${period}${filtersJson ? `&filters=${encodeURIComponent(filtersJson)}` : ""}`
      : null;
  // How many sales fit, before anything is rendered. Only worth asking once
  // filters narrow the scope.
  const matchQuery = query && filters ? query.replace(/&period=[^&]*/, "") : null;
  const match = useQuery<Match>({ queryKey: [`/api/admin/market/reports/match?${matchQuery}`], enabled: !!matchQuery });
  const page1 = useAuthedImage(previewKey ? `/api/admin/market/reports/preview?${previewKey}&page=1` : null);
  const page2 = useAuthedImage(previewKey ? `/api/admin/market/reports/preview?${previewKey}&page=2` : null);
  const page3 = useAuthedImage(previewKey ? `/api/admin/market/reports/preview?${previewKey}&page=3` : null);

  const generate = useMutation({
    mutationFn: async () => {
      const r = await apiRequest("POST", "/api/admin/market/reports/generate", { kind, name: kind === "radius" ? "radius" : name, city, cls, period, filters });
      return (await r.json()) as { report: StoredReport };
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["/api/admin/market/reports"] });
      toast({ title: "Report saved", description: `${r.report.title} · ${r.report.subtitle} · ${periodLabel(r.report.period)}` });
    },
    onError: (e) => toast({ title: "Couldn't generate", description: apiErrorMessage(e), variant: "destructive" }),
  });

  const addPreset = useMutation({
    mutationFn: async () => apiRequest("POST", "/api/admin/market/reports/presets", { kind, name: kind === "radius" ? "radius" : name, city, cls, filters }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/market/reports/presets"] });
      toast({ title: "Added to the monthly set" });
    },
    onError: (e) => toast({ title: "Couldn't add", description: apiErrorMessage(e), variant: "destructive" }),
  });

  const removePreset = useMutation({
    mutationFn: async (id: number) => apiRequest("DELETE", `/api/admin/market/reports/presets/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["/api/admin/market/reports/presets"] }),
  });

  const generateAll = useMutation({
    mutationFn: async () => apiRequest("POST", "/api/admin/market/reports/generate-all", { period }),
    onSuccess: () => {
      toast({ title: "Generating the monthly set", description: "This page updates as each report lands." });
      setTimeout(() => qc.invalidateQueries({ queryKey: ["/api/admin/market/reports"] }), 800);
    },
    onError: (e) => toast({ title: "Couldn't start", description: apiErrorMessage(e), variant: "destructive" }),
  });

  const batch = reports.data?.batch;
  const forPeriod = (reports.data?.reports ?? []).filter((r) => r.period === period);

  // Re-render reports already on file — after the layout or the data changes —
  // one at a time in the order listed, so the list updates as each lands.
  const [regenerating, setRegenerating] = useState<number | null>(null);
  const regenerate = useMutation({
    mutationFn: async (rows: StoredReport[]) => {
      let done = 0;
      for (const r of rows) {
        setRegenerating(r.id);
        await apiRequest("POST", "/api/admin/market/reports/generate", { kind: r.kind, name: r.name, city: r.city, cls: r.cls, period: r.period, filters: r.filters });
        done++;
        qc.invalidateQueries({ queryKey: ["/api/admin/market/reports"] });
      }
      return done;
    },
    onSuccess: (done) => toast({ title: done === 1 ? "Report regenerated" : `${done} reports regenerated`, description: "The PDF and pages now reflect the current data and layout." }),
    onError: (e) => toast({ title: "Couldn't regenerate", description: apiErrorMessage(e), variant: "destructive" }),
    onSettled: () => setRegenerating(null),
  });
  const presetList = presets.data?.presets ?? [];
  const isPreset = presetList.some(
    (p) =>
      p.kind === kind &&
      (kind === "radius" || p.name === name) &&
      (p.city ?? null) === (city ?? null) &&
      p.cls === cls &&
      JSON.stringify(p.filters ?? null) === JSON.stringify(filters ?? null),
  );

  return (
    <AppShell
      pageTitle="Community Reports"
      pageActions={
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() => generateAll.mutate()}
            disabled={generateAll.isPending || !!batch?.running || presetList.length === 0 || !period}
            className="rounded-sm font-display tracking-[0.16em] text-[11px]"
            data-testid="button-generate-all"
          >
            {batch?.running ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <Layers className="w-4 h-4 mr-1.5" />}
            {batch?.running ? `${batch.done}/${batch.total}…` : `GENERATE SET · ${period ? periodLabel(period).toUpperCase() : ""}`}
          </Button>
        </div>
      }
    >
      <div className="px-8 py-7 space-y-6 max-w-7xl">
        {/* Where the numbers come from */}
        {history.data && (
          <Card className={history.data.summary.sold === 0 ? "border-amber-300 dark:border-amber-900" : ""}>
            <CardContent className="p-4 text-sm leading-relaxed" data-testid="text-history-state">
              {history.data.progress.running ? (
                <>
                  <span className="font-medium">{history.data.progress.mode === "backfill" ? "Backfilling sold history" : "Syncing sold history"}</span>
                  {" — "}{history.data.progress.windowsDone}/{history.data.progress.windows} windows, {history.data.progress.fetched.toLocaleString()} rows so far.
                  {" "}Communities appear in the search as their sales land.
                </>
              ) : history.data.summary.sold === 0 ? (
                <>
                  <span className="font-medium">No sold history yet.</span> Every number on these reports comes from the sold and
                  off-market listings synced from Pillar 9, and that table is empty. Open{" "}
                  <a href="/admin/mls-sync" className="underline">MLS Sync</a> and press <span className="font-medium">Backfill 25 months</span>.
                  {history.data.progress.lastError && <span className="block text-destructive mt-1">Last error: {history.data.progress.lastError}</span>}
                </>
              ) : (
                <span className="text-muted-foreground">
                  Sold history: {history.data.summary.sold.toLocaleString()} sales, closings from {history.data.summary.earliestClose} to {history.data.summary.latestClose},
                  last synced {history.data.summary.lastSyncedAt ? new Date(history.data.summary.lastSyncedAt).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—"}.
                </span>
              )}
            </CardContent>
          </Card>
        )}

        {/* Picker */}
        <Card>
          <CardContent className="p-5">
            <div className="grid gap-4 lg:grid-cols-[210px_1fr_180px_190px]">
              <div>
                <label className="eyebrow text-muted-foreground block mb-1.5">Scope</label>
                <Select value={kind} onValueChange={(v) => { setKind(v as Kind); setName(""); setCity(v === "radius" ? centre?.city ?? "Calgary" : null); }}>
                  <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="subdivision">Community</SelectItem>
                    <SelectItem value="district">District (board zone)</SelectItem>
                    <SelectItem value="city">City / town</SelectItem>
                    <SelectItem value="radius">Radius around a point</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {kind === "radius" ? (
                <div>
                  <label className="eyebrow text-muted-foreground block mb-1.5">Area</label>
                  <div className="h-10 flex items-center rounded-sm border border-border px-3 text-sm text-muted-foreground" data-testid="text-radius-scope">
                    {centre ? `Within ${km} km of ${centre.label}` : "Pick a centre below"}
                  </div>
                </div>
              ) : (
              <div>
                <label className="eyebrow text-muted-foreground block mb-1.5">
                  {KIND_LABEL[kind]} {name ? `· ${name}${city ? ` (${city})` : ""}` : ""}
                </label>
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={scopes.isLoading ? "Loading…" : `Search ${KIND_PLURAL[kind]} with sales…`}
                  className="h-10"
                  data-testid="input-scope-search"
                />
                {search && (
                  <div className="mt-1 max-h-48 overflow-y-auto rounded-sm border border-border bg-background text-[13px]">
                    {options.length === 0 && (
                      <div className="px-3 py-2 text-muted-foreground">
                        {(scopes.data?.subdivisions.length ?? 0) + (scopes.data?.cities.length ?? 0) === 0
                          ? "No sold history yet — see the note above."
                          : `No ${KIND_LABEL[kind].toLowerCase()} with sales matches.`}
                      </div>
                    )}
                    <button
                      type="button"
                      className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-secondary border-t border-border text-muted-foreground"
                      onClick={() => { setName(search.trim()); setCity(kind === "city" ? null : "Calgary"); setSearch(""); }}
                      data-testid="button-use-typed-scope"
                    >
                      <span>Use “{search.trim()}” as typed</span>
                      <span className="text-[11px]">renders N/A where there is no data</span>
                    </button>
                    {options.map((o) => (
                      <button
                        key={`${o.name}|${o.city ?? ""}`}
                        type="button"
                        className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-secondary"
                        onClick={() => { setName(o.name); setCity(o.city ?? null); setSearch(""); }}
                      >
                        <span>{o.name}{o.city && kind !== "city" ? <span className="text-muted-foreground"> · {o.city}</span> : null}</span>
                        <span className="text-muted-foreground tabular-nums">{o.sales} sales</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              )}
              <div>
                <label className="eyebrow text-muted-foreground block mb-1.5">Property type</label>
                <Select value={cls} onValueChange={(v) => setCls(v as Cls)}>
                  <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(CLASS_LABEL) as Cls[]).map((k) => (
                      <SelectItem key={k} value={k}>{CLASS_LABEL[k]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="eyebrow text-muted-foreground block mb-1.5">Month</label>
                <Select value={period} onValueChange={setPeriod}>
                  <SelectTrigger className="h-10"><SelectValue placeholder="…" /></SelectTrigger>
                  <SelectContent>
                    {periods.map((p) => (
                      <SelectItem key={p} value={p}>{periodLabel(p)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {kind === "radius" && (
              <div className="mt-4">
                <RadiusPicker centre={centre} km={km} onCentre={(c) => { setCentre(c); setCity(c.city ?? "Calgary"); }} onKm={setKm} />
              </div>
            )}

            {/* Custom filters: in words, or by hand */}
            <div className="mt-4 rounded-sm border border-border">
              <button
                type="button"
                onClick={() => setShowFilters((v) => !v)}
                className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm hover:bg-secondary"
                data-testid="button-toggle-filters"
              >
                <SlidersHorizontal className="w-4 h-4" />
                <span className="font-medium">Custom filters</span>
                <span className="text-muted-foreground">
                  {activeFilterCount ? `· ${describe(filters, featureLabel)}` : "· year built, size, garage, walkout and more"}
                </span>
              </button>
              {showFilters && (
                <div className="border-t border-border px-4 py-4 space-y-4">
                  <div>
                    <label className="eyebrow text-muted-foreground block mb-1.5">Describe the homes</label>
                    <div className="flex gap-2">
                      <Textarea
                        value={describeText}
                        onChange={(e) => setDescribeText(e.target.value)}
                        placeholder="e.g. Detached homes within 2 km of Aspen Woods, built 2005 to 2015, over 2,500 sq ft, triple garage and a walkout basement"
                        className="min-h-[60px] text-sm"
                        data-testid="input-describe"
                      />
                      <Button
                        variant="outline"
                        onClick={() => interpret.mutate()}
                        disabled={!describeText.trim() || interpret.isPending}
                        className="shrink-0 self-start rounded-sm font-display tracking-[0.16em] text-[11px]"
                        data-testid="button-interpret"
                      >
                        {interpret.isPending ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <Sparkles className="w-4 h-4 mr-1.5" />}
                        FILL IN FILTERS
                      </Button>
                    </div>
                    {reading && (
                      <div className="mt-2 text-xs space-y-1" data-testid="text-reading">
                        <div className="text-muted-foreground">Filled in from your description. Check the fields below and change anything that's off.</div>
                        {reading.notes.map((n, i) => <div key={i} className="text-muted-foreground">{n}</div>)}
                        {reading.unapplied.length > 0 && (
                          <div className="text-amber-700 dark:text-amber-400">Not applied (no filter for it): {reading.unapplied.join("; ")}</div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_200px]">
                    <div>
                      <label className="eyebrow text-muted-foreground block mb-1.5">Year built</label>
                      <div className="flex items-center gap-2">
                        <Input value={yearMin} onChange={(e) => setYearMin(e.target.value)} placeholder="From" inputMode="numeric" className="h-9" data-testid="input-year-min" />
                        <span className="text-muted-foreground">–</span>
                        <Input value={yearMax} onChange={(e) => setYearMax(e.target.value)} placeholder="To" inputMode="numeric" className="h-9" data-testid="input-year-max" />
                      </div>
                    </div>
                    <div>
                      <label className="eyebrow text-muted-foreground block mb-1.5">Square feet (above grade)</label>
                      <div className="flex items-center gap-2">
                        <Input value={sqftMin} onChange={(e) => setSqftMin(e.target.value)} placeholder="Min" inputMode="numeric" className="h-9" data-testid="input-sqft-min" />
                        <span className="text-muted-foreground">–</span>
                        <Input value={sqftMax} onChange={(e) => setSqftMax(e.target.value)} placeholder="Max" inputMode="numeric" className="h-9" data-testid="input-sqft-max" />
                      </div>
                    </div>
                    <div>
                      <label className="eyebrow text-muted-foreground block mb-1.5">Garage</label>
                      <Select value={String(garageMin)} onValueChange={(v) => setGarageMin(Number(v))}>
                        <SelectTrigger className="h-9" data-testid="select-garage"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="0">Any</SelectItem>
                          {(filterOptions.data?.garage ?? []).map((g) => (
                            <SelectItem key={g.min} value={String(g.min)}>{g.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div>
                    <label className="eyebrow text-muted-foreground block mb-1.5">Must have</label>
                    <div className="flex flex-wrap gap-x-5 gap-y-2">
                      {(filterOptions.data?.features ?? []).map((f) => (
                        <label key={f.key} className="flex items-center gap-2 text-sm cursor-pointer">
                          <Checkbox
                            checked={features.includes(f.key)}
                            onCheckedChange={(on) => setFeatures((cur) => (on ? [...cur, f.key] : cur.filter((k) => k !== f.key)))}
                            data-testid={`checkbox-feature-${f.key}`}
                          />
                          {f.label}
                        </label>
                      ))}
                    </div>
                  </div>

                  {activeFilterCount > 0 && (
                    <button type="button" onClick={clearFilters} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" data-testid="button-clear-filters">
                      <X className="w-3.5 h-3.5" /> Clear filters
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* What the filters leave */}
            {matchQuery && match.data && (
              <div
                className={`mt-3 rounded-sm px-4 py-2.5 text-sm ${match.data.sales < 10 ? "bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" : "bg-secondary"}`}
                data-testid="text-match"
              >
                <span className="font-medium">{match.data.sales} sale{match.data.sales === 1 ? "" : "s"}</span> in the last {match.data.months} months match
                {match.data.medianSoldPrice != null && <> · median ${match.data.medianSoldPrice.toLocaleString()}</>}
                {" · "}{match.data.active} for sale now.
                {match.data.sales < 10 && <> A sample this small makes month-to-month numbers jumpy. Widen the radius or loosen a filter for a steadier report.</>}
                {match.data.featureData && match.data.featureData.total > 0 && match.data.featureData.known / match.data.featureData.total < 0.9 && (
                  <div className="mt-1 text-xs">
                    Garage and basement details are on file for {match.data.featureData.known} of {match.data.featureData.total} sales here, so feature filters may undercount.
                    {" "}Running <span className="font-medium">Backfill 25 months</span> on <a href="/admin/mls-sync" className="underline">MLS Sync</a> fills in the rest.
                  </div>
                )}
              </div>
            )}
            {matchQuery && match.error && <div className="mt-3 text-sm text-destructive">{apiErrorMessage(match.error)}</div>}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button
                onClick={() => setPreviewKey(query)}
                disabled={!query}
                className="rounded-sm font-display tracking-[0.16em] text-[11px]"
                data-testid="button-preview"
              >
                <Eye className="w-4 h-4 mr-1.5" /> PREVIEW
              </Button>
              <Button
                variant="outline"
                onClick={() => generate.mutate()}
                disabled={!query || generate.isPending}
                className="rounded-sm font-display tracking-[0.16em] text-[11px]"
                data-testid="button-generate"
              >
                {generate.isPending ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <FileDown className="w-4 h-4 mr-1.5" />}
                GENERATE &amp; SAVE
              </Button>
              <Button
                variant="ghost"
                onClick={() => addPreset.mutate()}
                disabled={!scopeReady || isPreset || addPreset.isPending}
                className="rounded-sm font-display tracking-[0.16em] text-[11px]"
                data-testid="button-add-preset"
              >
                <Plus className="w-4 h-4 mr-1.5" /> {isPreset ? "IN THE MONTHLY SET" : "ADD TO MONTHLY SET"}
              </Button>
              {scopes.data?.floor && (
                <span className="ml-auto text-xs text-muted-foreground">
                  Sold history from {scopes.data.floor}. Earlier months show N/A.
                </span>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Preview */}
        {previewKey && (
          <div className="grid gap-4 lg:grid-cols-3">
            {[page1, page2, page3].map((p, i) => (
              <Card key={i}>
                <CardContent className="p-3">
                  <div className="eyebrow text-muted-foreground mb-2">Page {i + 1}</div>
                  {p.loading && <div className="flex h-96 items-center justify-center text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin" /></div>}
                  {p.error && <div className="text-sm text-destructive">{p.error}</div>}
                  {p.url && <img src={p.url} alt={`Report page ${i + 1}`} className="w-full border border-border" data-testid={`img-preview-${i + 1}`} />}
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        <div className="grid gap-6 lg:grid-cols-2">
          {/* Monthly set */}
          <Card>
            <CardContent className="p-0">
              <div className="px-5 py-4 border-b border-border flex items-center justify-between">
                <h2 className="font-serif text-lg" style={{ letterSpacing: "-0.01em" }}>Monthly set</h2>
                <span className="eyebrow text-muted-foreground">{presetList.length} report{presetList.length === 1 ? "" : "s"}</span>
              </div>
              <div className="px-5 py-3 text-xs text-muted-foreground">
                Generated on its own from the 2nd of each month for the month just ended. Add the communities and property types you send.
              </div>
              {presetList.length === 0 ? (
                <div className="px-5 pb-5 text-sm text-muted-foreground">Nothing yet. Pick a community above and add it.</div>
              ) : (
                <ul className="divide-y divide-border">
                  {presetList.map((p) => (
                    <li key={p.id} className="flex items-center justify-between px-5 py-2.5 text-sm">
                      <span>
                        {p.name}
                        {p.kind !== "city" && p.city ? <span className="text-muted-foreground"> · {p.city}</span> : null}
                        {p.kind === "district" ? <span className="text-muted-foreground"> · district</span> : null}
                        <Badge variant="outline" className="ml-2 text-[10px] tracking-[0.1em]">{CLASS_LABEL[p.cls]}</Badge>
                        {describe(p.filters, featureLabel) && <span className="block text-xs text-muted-foreground">{describe(p.filters, featureLabel)}</span>}
                      </span>
                      <Button variant="ghost" size="icon" onClick={() => removePreset.mutate(p.id)} aria-label="Remove" data-testid={`button-remove-preset-${p.id}`}>
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              {batch?.errors?.length ? (
                <div className="px-5 py-3 text-xs text-destructive border-t border-border">
                  {batch.errors.map((e, i) => <div key={i}>{e}</div>)}
                </div>
              ) : null}
            </CardContent>
          </Card>

          {/* Generated */}
          <Card>
            <CardContent className="p-0">
              <div className="px-5 py-4 border-b border-border flex items-center justify-between">
                <h2 className="font-serif text-lg" style={{ letterSpacing: "-0.01em" }}>
                  Generated · {period ? periodLabel(period) : ""}
                </h2>
                <span className="flex items-center gap-3">
                  {forPeriod.length > 1 && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px]"
                      disabled={regenerate.isPending || !!batch?.running}
                      onClick={() => regenerate.mutate(forPeriod)}
                      data-testid="button-regenerate-all"
                    >
                      {regenerate.isPending && regenerating != null ? <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5 mr-1" />}
                      Regenerate all
                    </Button>
                  )}
                  <span className="eyebrow text-muted-foreground">{forPeriod.length}</span>
                </span>
              </div>
              {forPeriod.length === 0 ? (
                <div className="px-5 py-5 text-sm text-muted-foreground">No reports for this month yet.</div>
              ) : (
                <ul className="divide-y divide-border">
                  {forPeriod.map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                      <span>
                        {r.title} <span className="text-muted-foreground">· {r.subtitle}</span>
                        {describe(r.filters, featureLabel) && <span className="block text-xs text-muted-foreground">{describe(r.filters, featureLabel)}</span>}
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => regenerate.mutate([r])}
                          disabled={regenerate.isPending || !!batch?.running}
                          title="Render this report again with the current data and layout"
                          className="inline-flex items-center gap-1 rounded-sm border border-border px-2 py-1 text-[11px] hover:bg-secondary disabled:opacity-50"
                          data-testid={`button-regenerate-${r.id}`}
                        >
                          {regenerating === r.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Regenerate
                        </button>
                        <a href={apiUrl(r.pdfUrl)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-sm border border-border px-2 py-1 text-[11px] hover:bg-secondary" data-testid={`link-pdf-${r.id}`}>
                          <FileDown className="w-3.5 h-3.5" /> PDF
                        </a>
                        <a href={apiUrl(r.png1Url)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-sm border border-border px-2 py-1 text-[11px] hover:bg-secondary">
                          <ImageIcon className="w-3.5 h-3.5" /> 1
                        </a>
                        <a href={apiUrl(r.png2Url)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-sm border border-border px-2 py-1 text-[11px] hover:bg-secondary">
                          <ImageIcon className="w-3.5 h-3.5" /> 2
                        </a>
                        {r.png3Url && (
                          <a href={apiUrl(r.png3Url)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-sm border border-border px-2 py-1 text-[11px] hover:bg-secondary">
                            <ImageIcon className="w-3.5 h-3.5" /> 3
                          </a>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
