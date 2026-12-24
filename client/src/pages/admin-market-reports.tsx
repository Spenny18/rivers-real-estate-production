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
import { CmaBuilder } from "@/components/cma-report";
import { ReportHomes } from "@/components/report-homes";
import { ReportInsights } from "@/components/report-insights";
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

type Kind = "city" | "subdivision" | "district" | "radius" | "communities";
const KIND_LABEL: Record<Kind, string> = { city: "City", subdivision: "Community", district: "District", radius: "Radius", communities: "Communities" };
const KIND_PLURAL: Record<Kind, string> = { city: "cities", subdivision: "communities", district: "districts", radius: "places", communities: "communities" };

/** Mirrors server/report-filters.ts ReportFilters. */
interface Filters {
  radius?: { lat: number; lng: number; km: number; label: string };
  communities?: string[];
  priceMin?: number;
  priceMax?: number;
  bedsMin?: number;
  bathsMin?: number;
  lotSqftMin?: number;
  lotSqftMax?: number;
  excludeIds?: string[];
  includeIds?: string[];
  minScore?: number;
  yearMin?: number;
  yearMax?: number;
  sqftMin?: number;
  sqftMax?: number;
  garageMin?: number;
  features?: string[];
}
interface FilterOptions {
  features: Array<{ key: string; label: string; source?: "mls" | "map" }>;
  garage: Array<{ min: number; label: string }>;
}
interface Match {
  months: number;
  sales: number;
  medianSoldPrice: number | null;
  active: number;
  featureData: { known: number; total: number } | null;
  mapData: { checked: number; outside: number; total: number } | null;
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
  const k = (n: number) => (n >= 1_000_000 ? `$${+(n / 1_000_000).toFixed(2)}M` : `$${Math.round(n / 1000)}K`);
  if (f.priceMin != null && f.priceMax != null) out.push(`${k(f.priceMin)}–${k(f.priceMax)}`);
  else if (f.priceMin != null) out.push(`${k(f.priceMin)}+`);
  else if (f.priceMax != null) out.push(`under ${k(f.priceMax)}`);
  if (f.bedsMin != null) out.push(`${f.bedsMin}+ beds`);
  if (f.bathsMin != null) out.push(`${f.bathsMin}+ baths`);
  if (f.yearMin != null && f.yearMax != null) out.push(`Built ${f.yearMin}–${f.yearMax}`);
  else if (f.yearMin != null) out.push(`Built ${f.yearMin}+`);
  else if (f.yearMax != null) out.push(`Built ≤${f.yearMax}`);
  if (f.sqftMin != null && f.sqftMax != null) out.push(`${f.sqftMin.toLocaleString()}–${f.sqftMax.toLocaleString()} sq ft`);
  else if (f.sqftMin != null) out.push(`${f.sqftMin.toLocaleString()}+ sq ft`);
  else if (f.sqftMax != null) out.push(`under ${f.sqftMax.toLocaleString()} sq ft`);
  if (f.garageMin) out.push(GARAGE_SHORT[f.garageMin] ?? `${f.garageMin}+ garage`);
  if (f.lotSqftMin != null && f.lotSqftMax != null) out.push(`lot ${f.lotSqftMin.toLocaleString()}–${f.lotSqftMax.toLocaleString()} sq ft`);
  else if (f.lotSqftMin != null) out.push(`lot ${f.lotSqftMin.toLocaleString()}+ sq ft`);
  else if (f.lotSqftMax != null) out.push(`lot under ${f.lotSqftMax.toLocaleString()} sq ft`);
  for (const key of f.features ?? []) out.push(featureLabel(key));
  if (f.minScore != null) out.push(`${f.minScore}%+ match`);
  if (f.includeIds?.length) out.push(`${f.includeIds.length} close ${f.includeIds.length === 1 ? "match" : "matches"} added`);
  if (f.excludeIds?.length) out.push(`${f.excludeIds.length} left out`);
  return out.join(" · ");
}

const intOrUndef = (v: string): number | undefined => {
  const n = Number(v.replace(/[^0-9]/g, ""));
  return v.trim() && Number.isFinite(n) && n > 0 ? n : undefined;
};
/** "1.5m", "$900k", "1,250,000" → dollars. */
const moneyOrUndef = (v: string): number | undefined => {
  const t = v.trim().toLowerCase().replace(/[$,\s]/g, "");
  const m = t.match(/^(\d+(?:\.\d+)?)(m|k)?$/);
  if (!m) return undefined;
  const n = Number(m[1]) * (m[2] === "m" ? 1_000_000 : m[2] === "k" ? 1000 : 1);
  return n > 0 ? Math.round(n) : undefined;
};
const halfOrUndef = (v: string): number | undefined => {
  const n = Number(v.trim());
  return v.trim() && Number.isFinite(n) && n > 0 ? Math.round(n * 2) / 2 : undefined;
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
/** A report made with custom filters, several communities or a radius: it belongs on the custom tab. */
function isCustomReport(r: { kind: Kind; filters?: Filters | null }): boolean {
  return r.kind === "radius" || r.kind === "communities" || (!!r.filters && Object.keys(r.filters).length > 0);
}

/** The standard community reports: one place, one property type, no custom filters. */
export default function AdminMarketReportsPage() {
  return <MarketReportsPage mode="community" />;
}

/** Custom market reports: several communities or a radius, filters, match scores and the homes list. */
export function AdminCustomReportsPage() {
  return <MarketReportsPage mode="custom" />;
}

function MarketReportsPage({ mode }: { mode: "community" | "custom" }) {
  const custom = mode === "custom";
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
  const [showFilters, setShowFilters] = useState(custom);
  const [centre, setCentre] = useState<Centre | null>(null);
  const [km, setKm] = useState(2);
  const [yearMin, setYearMin] = useState("");
  const [yearMax, setYearMax] = useState("");
  const [sqftMin, setSqftMin] = useState("");
  const [sqftMax, setSqftMax] = useState("");
  const [garageMin, setGarageMin] = useState(0);
  const [features, setFeatures] = useState<string[]>([]);
  const [priceMin, setPriceMin] = useState("");
  const [priceMax, setPriceMax] = useState("");
  const [bedsMin, setBedsMin] = useState("");
  const [bathsMin, setBathsMin] = useState("");
  const [lotMin, setLotMin] = useState("");
  const [lotMax, setLotMax] = useState("");
  /** Communities picked for a community report: one is a community report, more are reported together. */
  const [picked, setPicked] = useState<Array<{ name: string; city: string | null }>>([]);
  const [areaName, setAreaName] = useState("");
  /** Homes unticked in the list below. */
  const [excluded, setExcluded] = useState<string[]>([]);
  /** Close matches ticked into the report by hand. */
  const [included, setIncluded] = useState<string[]>([]);
  const multi = custom && kind === "subdivision" && picked.length > 1;
  /** Homes scoring at least this count in the report; 100 = every criterion. */
  const [minScore, setMinScore] = useState(100);
  const reqKind: Kind = multi ? "communities" : kind;
  const pickedCities = Array.from(new Set(picked.map((p) => p.city ?? "")));
  const reqName = kind === "radius" ? "radius" : multi ? areaName.trim() || "communities" : kind === "subdivision" ? picked[0]?.name ?? "" : name;
  const reqCity = kind === "subdivision" ? (multi ? (pickedCities.length === 1 && pickedCities[0] ? pickedCities[0] : null) : picked[0]?.city ?? null) : city;
  const [describeText, setDescribeText] = useState("");
  const [reading, setReading] = useState<{ notes: string[]; unapplied: string[] } | null>(null);

  const filters = useMemo<Filters | null>(() => {
    // Community reports are the whole place; filters live on the custom tab.
    if (!custom) return null;
    const f: Filters = {};
    if (kind === "radius" && centre) f.radius = { lat: centre.lat, lng: centre.lng, km, label: centre.label };
    if (multi) f.communities = picked.map((p) => p.name);
    f.priceMin = moneyOrUndef(priceMin);
    f.priceMax = moneyOrUndef(priceMax);
    f.bedsMin = intOrUndef(bedsMin);
    f.bathsMin = halfOrUndef(bathsMin);
    f.lotSqftMin = intOrUndef(lotMin);
    f.lotSqftMax = intOrUndef(lotMax);
    f.yearMin = intOrUndef(yearMin);
    f.yearMax = intOrUndef(yearMax);
    f.sqftMin = intOrUndef(sqftMin);
    f.sqftMax = intOrUndef(sqftMax);
    if (garageMin) f.garageMin = garageMin;
    if (features.length) f.features = features;
    if (excluded.length) f.excludeIds = [...excluded].sort();
    if (included.length) f.includeIds = [...included].sort();
    if (minScore < 100) f.minScore = minScore;
    const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) as Filters;
    return Object.keys(clean).length ? clean : null;
  }, [kind, centre, km, multi, picked, priceMin, priceMax, bedsMin, bathsMin, lotMin, lotMax, yearMin, yearMax, sqftMin, sqftMax, garageMin, features, excluded, included, minScore, custom]);
  const filtersJson = filters ? JSON.stringify(filters) : "";
  const addCommunity = (n: string, c: string | null) =>
    setPicked((cur) => (!custom ? [{ name: n, city: c }] : cur.some((p) => p.name.toLowerCase() === n.toLowerCase()) ? cur : [...cur, { name: n, city: c }]));
  const activeFilterCount = [priceMin || priceMax, bedsMin, bathsMin, lotMin || lotMax, yearMin || yearMax, sqftMin || sqftMax, garageMin, ...features, excluded.length, included.length].filter(Boolean).length;

  const clearFilters = () => {
    setYearMin("");
    setYearMax("");
    setSqftMin("");
    setSqftMax("");
    setGarageMin(0);
    setFeatures([]);
    setPriceMin("");
    setPriceMax("");
    setBedsMin("");
    setBathsMin("");
    setLotMin("");
    setLotMax("");
    setExcluded([]); setIncluded([]);
    setMinScore(100);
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
        setKind(d.kind === "communities" ? "subdivision" : d.kind);
        if (d.kind === "communities" && d.filters?.communities?.length) {
          setPicked(d.filters.communities.map((n) => ({ name: n, city: d.city })));
          setAreaName(d.name ?? "");
        } else if (d.kind === "subdivision" && d.name) {
          setPicked([{ name: d.name, city: d.city }]);
          setAreaName("");
        } else if (d.kind === "radius" && d.filters?.radius) {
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
      setPriceMin(f.priceMin ? String(f.priceMin) : "");
      setPriceMax(f.priceMax ? String(f.priceMax) : "");
      setBedsMin(f.bedsMin ? String(f.bedsMin) : "");
      setBathsMin(f.bathsMin ? String(f.bathsMin) : "");
      setLotMin(f.lotSqftMin ? String(f.lotSqftMin) : "");
      setLotMax(f.lotSqftMax ? String(f.lotSqftMax) : "");
      setExcluded([]); setIncluded([]);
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
    if (kind === "radius" || kind === "communities") return [];
    const list = kind === "city" ? scopes.data?.cities ?? [] : kind === "district" ? scopes.data?.districts ?? [] : scopes.data?.subdivisions ?? [];
    const q = search.trim().toLowerCase();
    return (q ? list.filter((o) => o.name.toLowerCase().includes(q)) : list).slice(0, 40);
  }, [scopes.data, kind, search]);

  const scopeReady = kind === "radius" ? !!centre : kind === "subdivision" ? picked.length > 0 : !!name;
  const requestFor = (json: string) =>
    `kind=${reqKind}&name=${encodeURIComponent(reqName)}${reqCity ? `&city=${encodeURIComponent(reqCity)}` : ""}&cls=${cls}&period=${period}${json ? `&filters=${encodeURIComponent(json)}` : ""}`;
  const query = scopeReady && period ? requestFor(filtersJson) : null;
  // The list keeps excluded rows visible and fetches manually added homes.
  // It also fetches close matches so the table can reveal them on demand.
  const homesFilters = filters ? (({ excludeIds: _x, ...rest }) => (Object.keys(rest).length ? JSON.stringify(rest) : ""))(filters) : "";
  const homesQuery = scopeReady && period ? `${requestFor(homesFilters).replace(/&period=[^&]*/, "")}&close=1` : null;
  // How many sales fit, before anything is rendered. Only worth asking once
  // filters narrow the scope.
  const matchQuery = query && filters ? query.replace(/&period=[^&]*/, "") : null;
  const match = useQuery<Match>({ queryKey: [`/api/admin/market/reports/match?${matchQuery}`], enabled: !!matchQuery });

  // ---- City-map checks ----
  // Map filters can only pick from homes that have been checked, so as soon as
  // one is ticked the homes passing the other filters are sent to be checked.
  const usesMapFilter = features.some((k) => k.startsWith("map_"));
  const looseBody = useMemo(() => {
    if (!scopeReady) return null;
    const f = filters ? { ...filters, features: filters.features?.filter((k) => !k.startsWith("map_")) } : null;
    if (f && !f.features?.length) delete f.features;
    return { kind: reqKind, name: reqName, city: reqCity, cls, filters: f && Object.keys(f).length ? f : null };
  }, [scopeReady, filters, reqKind, reqName, reqCity, cls]);
  const [mapWatching, setMapWatching] = useState(false);
  const mapProgress = useQuery<{ running: boolean; total: number; done: number; failed: number; lastError: string | null }>({
    queryKey: ["/api/admin/market/reports/map-check"],
    enabled: mapWatching,
    refetchInterval: (q) => (q.state.data?.running === false ? false : 2000),
  });
  const startMapCheck = useMutation({
    mutationFn: async () => {
      const r = await apiRequest("POST", "/api/admin/market/reports/map-check", looseBody);
      return (await r.json()) as { queued: number; homes: number };
    },
    onSuccess: () => {
      setMapWatching(true);
      qc.invalidateQueries({ queryKey: ["/api/admin/market/reports/map-check"] });
    },
    onError: (e) => toast({ title: "Couldn't check the map", description: apiErrorMessage(e), variant: "destructive" }),
  });
  const looseKey = looseBody ? JSON.stringify(looseBody) : "";
  useEffect(() => {
    if (usesMapFilter && looseKey) startMapCheck.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usesMapFilter, looseKey]);
  // When a run finishes, the counts and the list change.
  const mapRunning = !!mapProgress.data?.running;
  useEffect(() => {
    if (mapWatching && mapProgress.data && !mapProgress.data.running) {
      qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && /\/api\/admin\/market\/reports\/(match|homes)\?/.test(q.queryKey[0] as string) });
      setMapWatching(false);
    }
  }, [mapWatching, mapProgress.data, qc]);
  const page1 = useAuthedImage(previewKey ? `/api/admin/market/reports/preview?${previewKey}&page=1` : null);
  const page2 = useAuthedImage(previewKey ? `/api/admin/market/reports/preview?${previewKey}&page=2` : null);
  const page3 = useAuthedImage(previewKey ? `/api/admin/market/reports/preview?${previewKey}&page=3` : null);

  const generate = useMutation({
    mutationFn: async () => {
      const r = await apiRequest("POST", "/api/admin/market/reports/generate", { kind: reqKind, name: reqName, city: reqCity, cls, period, filters });
      return (await r.json()) as { report: StoredReport };
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["/api/admin/market/reports"] });
      toast({ title: "Report saved", description: `${r.report.title} · ${r.report.subtitle} · ${periodLabel(r.report.period)}` });
    },
    onError: (e) => toast({ title: "Couldn't generate", description: apiErrorMessage(e), variant: "destructive" }),
  });

  const addPreset = useMutation({
    mutationFn: async () => apiRequest("POST", "/api/admin/market/reports/presets", { kind: reqKind, name: reqName, city: reqCity, cls, filters }),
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
  const forPeriod = (reports.data?.reports ?? []).filter((r) => r.period === period && isCustomReport(r) === custom);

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
  const presetList = (presets.data?.presets ?? []).filter((p) => isCustomReport(p) === custom);
  const isPreset = presetList.some(
    (p) =>
      p.kind === reqKind &&
      (reqKind === "radius" || reqKind === "communities" || p.name === reqName) &&
      (p.city ?? null) === (reqCity ?? null) &&
      p.cls === cls &&
      JSON.stringify(p.filters ?? null) === JSON.stringify(filters ?? null),
  );

  return (
    <AppShell
      pageTitle={custom ? "Custom Market Reports" : "Community Reports"}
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

        {custom && <CmaBuilder
          scope={scopeReady ? { kind: reqKind, name: reqName, city: reqCity, cls, filters } : null}
          onPick={home => {
            if (!scopeReady && home.community) {
              setKind("subdivision");
              setPicked([{name: home.community, city: home.city}]);
              setCls(home.cls);
            }
          }}
          onWest={() => {
            clearFilters();
            setKind("subdivision");
            setAreaName("Upper West Side");
            setPicked(["Aspen Woods", "Cougar Ridge", "Discovery Ridge", "Patterson", "Springbank Hill", "West Springs"]
              .map(name => ({ name, city: "Calgary" })));
            setCls("detached");
            setBedsMin("4");
            setYearMin("2020");
            setFeatures(["two_storey"]);
          }}
        />}

        {/* Picker */}
        <Card>
          <CardContent className="p-5">
            <div className="grid gap-4 lg:grid-cols-[210px_1fr_180px_190px]">
              <div>
                <label className="eyebrow text-muted-foreground block mb-1.5">Scope</label>
                <Select value={kind} onValueChange={(v) => { setKind(v as Kind); setName(""); setPicked([]); setAreaName(""); setExcluded([]); setIncluded([]); setCity(v === "radius" ? centre?.city ?? "Calgary" : null); }}>
                  <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="subdivision">{custom ? "Communities" : "Community"}</SelectItem>
                    <SelectItem value="district">District (board zone)</SelectItem>
                    <SelectItem value="city">City / town</SelectItem>
                    {custom && <SelectItem value="radius">Radius around a point</SelectItem>}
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
                  {kind === "subdivision"
                    ? picked.length > 1
                      ? `Communities · ${picked.length} reported together`
                      : `Community${picked[0] ? ` · ${picked[0].name}${picked[0].city ? ` (${picked[0].city})` : ""}` : custom ? " · add one or more" : ""}`
                    : `${KIND_LABEL[kind]} ${name ? `· ${name}${city ? ` (${city})` : ""}` : ""}`}
                </label>
                {kind === "subdivision" && picked.length > 0 && (
                  <div className="mb-1.5 flex flex-wrap items-center gap-1.5" data-testid="picked-communities">
                    {picked.map((p) => (
                      <span key={`${p.name}|${p.city ?? ""}`} className="inline-flex items-center gap-1 rounded-sm bg-secondary px-2 py-0.5 text-[13px]">
                        {p.name}
                        <button
                          type="button"
                          aria-label={`Remove ${p.name}`}
                          onClick={() => setPicked((cur) => cur.filter((x) => x !== p))}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                    {picked.length > 1 && (
                      <Input
                        value={areaName}
                        onChange={(e) => setAreaName(e.target.value)}
                        placeholder="Name this area (optional), e.g. Upper West Side"
                        className="h-7 w-72 text-[13px]"
                        data-testid="input-area-name"
                      />
                    )}
                  </div>
                )}
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={scopes.isLoading ? "Loading…" : kind === "subdivision" && picked.length ? (custom ? "Add another community…" : "Change community…") : `Search ${KIND_PLURAL[kind]} with sales…`}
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
                      onClick={() => {
                        if (kind === "subdivision") addCommunity(search.trim(), "Calgary");
                        else { setName(search.trim()); setCity(kind === "city" ? null : "Calgary"); }
                        setSearch("");
                      }}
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
                        onClick={() => {
                          if (kind === "subdivision") addCommunity(o.name, o.city ?? null);
                          else { setName(o.name); setCity(o.city ?? null); }
                          setSearch("");
                        }}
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
            {custom && (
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
                  {activeFilterCount ? `· ${describe(filters, featureLabel)}` : "· price, beds, lot, year built, size, garage, walkout and more"}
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
                        placeholder="e.g. Detached homes in West Springs, Aspen Woods and Springbank Hill, built 2005 to 2015, over 2,500 sq ft, 4+ beds, under $2M, triple garage and a walkout basement"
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

                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_120px_120px_1fr]">
                    <div>
                      <label className="eyebrow text-muted-foreground block mb-1.5">List price</label>
                      <div className="flex items-center gap-2">
                        <Input value={priceMin} onChange={(e) => setPriceMin(e.target.value)} placeholder="Min, e.g. 1.2m" className="h-9" data-testid="input-price-min" />
                        <span className="text-muted-foreground">–</span>
                        <Input value={priceMax} onChange={(e) => setPriceMax(e.target.value)} placeholder="Max" className="h-9" data-testid="input-price-max" />
                      </div>
                    </div>
                    <div>
                      <label className="eyebrow text-muted-foreground block mb-1.5">Beds (min)</label>
                      <Input value={bedsMin} onChange={(e) => setBedsMin(e.target.value)} placeholder="Any" inputMode="numeric" className="h-9" data-testid="input-beds-min" />
                    </div>
                    <div>
                      <label className="eyebrow text-muted-foreground block mb-1.5">Baths (min)</label>
                      <Input value={bathsMin} onChange={(e) => setBathsMin(e.target.value)} placeholder="Any" inputMode="decimal" className="h-9" data-testid="input-baths-min" />
                    </div>
                    <div>
                      <label className="eyebrow text-muted-foreground block mb-1.5">Lot size (sq ft)</label>
                      <div className="flex items-center gap-2">
                        <Input value={lotMin} onChange={(e) => setLotMin(e.target.value)} placeholder="Min" inputMode="numeric" className="h-9" data-testid="input-lot-min" />
                        <span className="text-muted-foreground">–</span>
                        <Input value={lotMax} onChange={(e) => setLotMax(e.target.value)} placeholder="Max" inputMode="numeric" className="h-9" data-testid="input-lot-max" />
                      </div>
                    </div>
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
                    <label className="eyebrow text-muted-foreground block mb-1.5">Checked on the City of Calgary map</label>
                    <div className="flex flex-wrap gap-x-5 gap-y-2">
                      {(filterOptions.data?.features ?? []).filter((f) => f.source === "map").map((f) => (
                        <label key={f.key} className="flex items-center gap-2 text-sm cursor-pointer">
                          <Checkbox
                            checked={features.includes(f.key)}
                            onCheckedChange={(on) => setFeatures((cur) => (on ? [...cur, f.key] : cur.filter((k) => k !== f.key)))}
                            data-testid={`checkbox-feature-${f.key}`}
                          />
                          {f.label.replace(" (City map)", "")}
                        </label>
                      ))}
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      Read from the City's lot, park and street maps instead of what the listing agent ticked. Calgary only; homes in other towns can't match these.
                    </div>
                  </div>

                  <div>
                    <label className="eyebrow text-muted-foreground block mb-1.5">Must have (as listed on the MLS®)</label>
                    <div className="flex flex-wrap gap-x-5 gap-y-2">
                      {(filterOptions.data?.features ?? []).filter((f) => f.source !== "map").map((f) => (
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
            )}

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
                {match.data.mapData && (
                  <div className="mt-1 text-xs" data-testid="text-map-coverage">
                    {mapRunning && mapProgress.data ? (
                      <span className="inline-flex items-center gap-1">
                        <Loader2 className="w-3 h-3 animate-spin" /> Checking homes on the City map: {mapProgress.data.done} of {mapProgress.data.total}…
                      </span>
                    ) : (
                      <>
                        Map checks done for {match.data.mapData.checked} of {match.data.mapData.total - match.data.mapData.outside} Calgary homes
                        {match.data.mapData.outside > 0 && <> · {match.data.mapData.outside} outside Calgary can't be checked</>}
                        {mapProgress.data?.failed ? <> · {mapProgress.data.failed} couldn't be reached, try again later</> : null}.
                      </>
                    )}
                  </div>
                )}
                {match.data.featureData && match.data.featureData.total > 0 && match.data.featureData.known / match.data.featureData.total < 0.9 && (
                  <div className="mt-1 text-xs">
                    Garage and basement details are on file for {match.data.featureData.known} of {match.data.featureData.total} sales here, so feature filters may undercount.
                    {" "}Running <span className="font-medium">Backfill 25 months</span> on <a href="/admin/mls-sync" className="underline">MLS Sync</a> fills in the rest.
                  </div>
                )}
              </div>
            )}
            {matchQuery && match.error && <div className="mt-3 text-sm text-destructive">{apiErrorMessage(match.error)}</div>}

            {custom && homesQuery && (
              <ReportHomes
                query={homesQuery}
                excluded={excluded}
                included={included}
                minScore={minScore}
                onMinScore={setMinScore}
                onToggle={(id, keep) => setExcluded((cur) => (keep ? cur.filter((x) => x !== id) : cur.includes(id) ? cur : [...cur, id]))}
                onInclude={(id, add) => setIncluded((cur) => (add ? (cur.includes(id) ? cur : [...cur, id]) : cur.filter((x) => x !== id)))}
                onKeepAll={() => { setExcluded([]); setIncluded([]); }}
                onMapCheck={() => startMapCheck.mutate()}
                mapChecking={mapRunning || startMapCheck.isPending}
                mapProgress={mapRunning && mapProgress.data ? `${mapProgress.data.done} of ${mapProgress.data.total}` : null}
              />
            )}

            {custom && query && <ReportInsights query={query.replace(/&period=[^&]*/, "")} />}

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
