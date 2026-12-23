// The homes behind a custom report, one row each, like the comparables of a
// CMA: open any of them to check it, and untick the ones that don't belong.
// A home left out stays listed (greyed) so it can be put back; the report
// counts only the ticked ones.
//
// Every home carries a match score against the criteria. Close matches (in
// the place, short of a criterion) can be shown too and ticked in by hand.

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ArrowDown, Check, ChevronDown, ChevronRight, ExternalLink, HelpCircle, Home, Loader2, MapPin, Minus, X } from "lucide-react";
import { apiErrorMessage, apiUrl } from "@/lib/queryClient";

export interface MatchedHome {
  id: string;
  /** Pending and expired homes are listed for comparison; the report's figures count sold and active. */
  status: "sold" | "active" | "pending" | "expired";
  /** Pending since, or the expiry/termination date. */
  offMarketDate: string | null;
  address: string | null;
  community: string | null;
  city: string | null;
  listPrice: number | null;
  soldPrice: number | null;
  soldDate: string | null;
  daysOnMarket: number | null;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  lotSqft: number | null;
  yearBuilt: number | null;
  garageSpaces: number | null;
  parking: string | null;
  basement: string | null;
  lotFeatures: string | null;
  style: string | null;
  lat: number | null;
  lng: number | null;
  hasPage: boolean;
  excluded: boolean;
  fits: boolean;
  included: boolean;
  /** 0–100 against the criteria. */
  score: number;
  /** One grade per criterion: y meets, ~ just misses, ? unknown, n misses. */
  grades: string;
  map: {
    status: "ok" | "no_parcel" | "outside" | "error";
    backsGreen: boolean;
    greenName: string | null;
    busyRoad: boolean;
    busyName: string | null;
    cornerLot: boolean;
    culDeSac: boolean;
    frontStreet: string | null;
  } | null;
}

/** Short badges for what the City map shows about the lot. */
function mapBadges(m: MatchedHome["map"]): string[] {
  if (!m || m.status !== "ok") return [];
  return [m.backsGreen && "Backs onto green", m.cornerLot && "Corner", m.culDeSac && "Cul-de-sac", m.busyRoad && "Busy road"].filter(Boolean) as string[];
}

const money = (n: number | null) => (n == null ? "—" : `$${n.toLocaleString()}`);
const num = (n: number | null, suffix = "") => (n == null ? "—" : `${n.toLocaleString()}${suffix}`);
const dateText = (d: string | null) =>
  d ? new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : "—";

const MIN_SCORES = [100, 95, 90, 85, 80, 75, 70, 60, 50];

type SortKey = "match" | "price" | "ppsf" | "date" | "beds" | "sqft" | "built" | "lot";

type Status = MatchedHome["status"];
const STATUSES: Status[] = ["active", "pending", "sold", "expired"];
const STATUS_LABEL: Record<Status, string> = { active: "For sale", pending: "Pending", sold: "Sold", expired: "Expired / terminated" };
const STATUS_BADGE: Record<Status, { text: string; tone: string }> = {
  active: { text: "For sale", tone: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200" },
  pending: { text: "Pending", tone: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200" },
  sold: { text: "Sold", tone: "bg-secondary" },
  expired: { text: "Expired", tone: "bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200" },
};

/** Sold price for a sale; list price otherwise. */
const priceOf = (h: MatchedHome) => (h.status === "sold" ? h.soldPrice : h.listPrice);
/** Dollars per square foot, on the same price. */
export const ppsfOf = (h: MatchedHome): number | null => {
  const p = priceOf(h);
  return p && h.sqft && h.sqft > 300 ? p / h.sqft : null;
};
function medianOf(xs: number[]): number | null {
  if (!xs.length) return null;
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

const sortValue: Record<SortKey, (h: MatchedHome) => number> = {
  match: (h) => h.score,
  price: (h) => priceOf(h) ?? -1,
  ppsf: (h) => ppsfOf(h) ?? -1,
  // For sale now sorts as the newest.
  date: (h) => {
    if (h.status === "active") return Infinity;
    const d = h.status === "sold" ? h.soldDate : h.offMarketDate;
    return d ? Date.parse(d) : -1;
  },
  beds: (h) => h.beds ?? -1,
  sqft: (h) => h.sqft ?? -1,
  built: (h) => h.yearBuilt ?? -1,
  lot: (h) => h.lotSqft ?? -1,
};

/** Green at 100, amber in the 70s and 80s, grey below. */
function scoreTone(score: number): string {
  if (score >= 100) return "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200";
  if (score >= 70) return "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200";
  return "bg-secondary text-muted-foreground";
}

export function ReportHomes({
  query,
  excluded,
  included,
  minScore,
  onMinScore,
  onToggle,
  onInclude,
  onKeepAll,
  onMapCheck,
  mapChecking,
  mapProgress,
}: {
  /** The report request without excluded homes, so they stay visible. */
  query: string;
  excluded: string[];
  included: string[];
  /** Homes scoring at least this count in the report (100 = every criterion). */
  minScore: number;
  onMinScore: (n: number) => void;
  onToggle: (id: string, keep: boolean) => void;
  /** Tick a close match into the report, or take it back out. */
  onInclude: (id: string, add: boolean) => void;
  onKeepAll: () => void;
  onMapCheck: () => void;
  mapChecking: boolean;
  mapProgress: string | null;
}) {
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [show, setShow] = useState<"all" | Status>("all");
  const [showClose, setShowClose] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "match", desc: true });
  const homes = useQuery<{ homes: MatchedHome[]; criteria: Array<{ key: string; label: string }>; truncated: boolean }>({
    queryKey: [`/api/admin/market/reports/homes?${query}`],
  });
  const [mlsInput, setMlsInput] = useState("");
  const [mls, setMls] = useState("");
  const lookup = useQuery<{ homes: MatchedHome[]; criteria: Array<{ key: string; label: string }> }>({
    queryKey: [`/api/admin/market/reports/homes?${query}&mls=${encodeURIComponent(mls)}`],
    enabled: !!mls,
  });
  const found = lookup.data?.homes[0];
  const out = useMemo(() => new Set(excluded), [excluded]);
  const added = useMemo(() => new Set(included), [included]);
  const criteria = homes.data?.criteria ?? [];

  const all = homes.data?.homes ?? [];
  const inReport = (h: MatchedHome) => (h.fits || added.has(h.id)) && !out.has(h.id);
  const foundKept = found && (added.has(found.id) || all.some((home) => home.id === found.id && inReport(home))) && !out.has(found.id);
  const closeCount = all.filter((h) => !h.fits).length;
  // Close matches show when asked for, and always once ticked in.
  const list = all.filter((h) => h.fits || showClose || added.has(h.id));
  const byStatus = (st: Status) => list.filter((h) => h.status === st);
  // Median $/sq ft of the homes ticked in, for each status.
  const ppsf = STATUSES.map((st) => {
    const vals = all.filter((h) => h.status === st && inReport(h)).map(ppsfOf).filter((v): v is number => v != null);
    return { st, median: medianOf(vals), n: vals.length };
  });
  const shown = useMemo(() => {
    const rows = show === "all" ? list : byStatus(show);
    const v = sortValue[sort.key];
    // Ties keep the server's order (exact matches first, best score, newest).
    return rows
      .map((h, i) => ({ h, i }))
      .sort((a, b) => (v(a.h) === v(b.h) ? a.i - b.i : (v(a.h) < v(b.h) ? -1 : 1) * (sort.desc ? -1 : 1)))
      .map((x) => x.h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homes.data, show, showClose, sort, included]);
  const counted = (rows: MatchedHome[]) => rows.filter(inReport).length;
  const fitting = (rows: MatchedHome[]) => rows.filter((h) => h.fits).length;

  const header = (key: SortKey, label: string, right = true) => (
    <th className={`px-2 py-1.5 ${right ? "text-right" : ""}`}>
      <button
        type="button"
        onClick={() => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: true }))}
        className={`inline-flex items-center gap-0.5 whitespace-nowrap uppercase tracking-wide hover:text-foreground ${sort.key === key ? "text-foreground" : ""}`}
        data-testid={`sort-${key}`}
      >
        {label}
        {sort.key === key && <ArrowDown className={`w-3 h-3 ${sort.desc ? "" : "rotate-180"}`} />}
      </button>
    </th>
  );

  return (
    <div className="mt-3 rounded-sm border border-border" data-testid="report-homes">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm hover:bg-secondary"
        data-testid="button-toggle-homes"
      >
        {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        <Home className="w-4 h-4" />
        <span className="font-medium">Homes in this report</span>
        {homes.data && (
          <span className="text-muted-foreground">
            · {counted(all.filter((h) => h.status === "sold"))} sold in the last 12 months · {counted(all.filter((h) => h.status === "active"))} for sale now
            {` · ${counted(all.filter((h) => h.status === "pending"))} pending · ${counted(all.filter((h) => h.status === "expired"))} expired or terminated`}
            {included.length > 0 && ` · ${included.length} close ${included.length === 1 ? "match" : "matches"} added`}
            {excluded.length > 0 && ` · ${excluded.length} left out`}
          </span>
        )}
      </button>
      {open && (
        <div className="border-t border-border">
          <div className="space-y-2 px-4 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="report-mls">MLS number</label>
              <input
                id="report-mls"
                value={mlsInput}
                onChange={(event) => { setMlsInput(event.target.value); setMls(""); }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    setMls(mlsInput.trim().toUpperCase());
                  }
                }}
                className="h-8 rounded-sm border border-border bg-background px-2"
                placeholder="A2351097"
                maxLength={24}
              />
              <Button type="button" size="sm" variant="outline" disabled={!mlsInput.trim()} onClick={() => setMls(mlsInput.trim().toUpperCase())}>
                Look up
              </Button>
            </div>
            {mls && (
              <div aria-live="polite">
                {lookup.isLoading && "Looking up listing…"}
                {lookup.error && apiErrorMessage(lookup.error)}
                {lookup.data && !found && "No listing with that MLS number in this report’s area, property class and date window."}
                {found && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span>{found.address ?? found.id} · {STATUS_LABEL[found.status]} · {found.score}% match</span>
                    <Button type="button" size="sm" variant="outline" disabled={foundKept} onClick={() => {
                      onToggle(found.id, true);
                      onInclude(found.id, true);
                      setShow("all");
                      setExpanded(found.id);
                    }}>
                      {foundKept ? "Included" : "Include in report"}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
          {homes.isLoading && (
            <div className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" /> Finding the homes…
            </div>
          )}
          {homes.error && <div className="px-4 py-3 text-sm text-destructive">{apiErrorMessage(homes.error)}</div>}
          {homes.data && (
            <>
              <div className="flex flex-wrap items-center gap-3 px-4 py-2 text-xs text-muted-foreground">
                <span>
                  {criteria.length
                    ? "Match is how well each home fits what you asked for. Tick or untick to decide what the report counts. Click a row to see why."
                    : "Untick a home to leave it out of the report. Click a row for its details."}
                </span>
                <span className="ml-auto flex gap-1">
                  {(["all", ...STATUSES] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setShow(k)}
                      className={`rounded-sm px-2 py-0.5 ${show === k ? "bg-foreground text-background" : "hover:bg-secondary"}`}
                      data-testid={`button-homes-${k}`}
                    >
                      {k === "all" ? `All ${list.length}` : `${STATUS_LABEL[k]} ${byStatus(k).length}`}
                    </button>
                  ))}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pb-2 text-xs text-muted-foreground">
                {criteria.length > 0 && (
                  <label className="inline-flex items-center gap-1.5 text-foreground">
                    Count homes matching at least
                    <select
                      value={minScore}
                      onChange={(e) => onMinScore(Number(e.target.value))}
                      className="h-7 rounded-sm border border-border bg-background px-1.5 text-xs"
                      data-testid="select-min-score"
                    >
                      {MIN_SCORES.map((n) => (
                        <option key={n} value={n}>
                          {n === 100 ? "100% (every criterion)" : `${n}%`}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {criteria.length > 0 && (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-foreground" data-testid="toggle-close-matches">
                    <Checkbox checked={showClose} onCheckedChange={(on) => setShowClose(!!on)} disabled={closeCount === 0} />
                    Show close matches ({closeCount} more scoring 50% or better{minScore < 100 ? `, under ${minScore}%` : ""})
                  </label>
                )}
                {criteria.length > 0 && (
                  <span>
                    {fitting(all)} {minScore < 100 ? `reach ${minScore}%` : "meet every criterion"}
                  </span>
                )}
                <button
                  type="button"
                  onClick={onMapCheck}
                  disabled={mapChecking}
                  className="inline-flex items-center gap-1 underline hover:text-foreground disabled:no-underline disabled:opacity-70"
                  data-testid="button-map-check"
                >
                  {mapChecking ? <Loader2 className="w-3 h-3 animate-spin" /> : <MapPin className="w-3 h-3" />}
                  {mapChecking ? `Checking on the City map${mapProgress ? ` ${mapProgress}` : ""}…` : "Check these homes on the City map"}
                </button>
                {(excluded.length > 0 || included.length > 0) && (
                  <button type="button" onClick={onKeepAll} className="underline hover:text-foreground" data-testid="button-keep-all">
                    Undo my picks
                  </button>
                )}
              </div>
              <div className="mx-4 mb-2 grid grid-cols-2 gap-px overflow-hidden rounded-sm border border-border bg-border text-xs sm:grid-cols-4" data-testid="ppsf-by-status">
                {ppsf.map(({ st, median, n }) => (
                  <div key={st} className="bg-background px-3 py-2">
                    <div className="text-muted-foreground">Median $/sq ft · {STATUS_LABEL[st]}</div>
                    <div className="mt-0.5 text-base font-medium tabular-nums text-foreground" data-testid={`ppsf-${st}`}>
                      {median == null ? "—" : `$${Math.round(median).toLocaleString()}`}
                    </div>
                    <div className="text-muted-foreground">
                      {n === 0 ? "no homes with a size" : `${n} ${n === 1 ? "home" : "homes"} · ${st === "sold" ? "sold price" : "list price"}`}
                    </div>
                  </div>
                ))}
              </div>
              <div className="px-4 pb-2 text-[11px] text-muted-foreground">
                Pending and expired homes are listed for comparison. The report's charts count sold and for-sale homes. Untick any home to drop it from these medians.
              </div>
              {shown.length === 0 ? (
                <div className="px-4 pb-3 text-sm text-muted-foreground">
                  No homes match.{!showClose && closeCount > 0 && " Tick “Show close matches” to see the near misses."}
                </div>
              ) : (
                <div className="max-h-[520px] overflow-y-auto">
                  <table className="w-full text-[13px]">
                    <thead className="sticky top-0 bg-background text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                      <tr className="border-b border-border">
                        <th className="w-10 px-3 py-1.5">Keep</th>
                        {criteria.length > 0 && header("match", "Match", false)}
                        <th className="px-2 py-1.5">Address</th>
                        <th className="px-2 py-1.5">Community</th>
                        {header("price", "Price")}
                        {header("ppsf", "$/sq ft")}
                        {header("date", "Date", false)}
                        {header("beds", "Beds")}
                        <th className="px-2 py-1.5 text-right">Baths</th>
                        {header("sqft", "Sq ft")}
                        {header("built", "Built")}
                        {header("lot", "Lot sq ft")}
                        <th className="px-2 py-1.5">City map</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((h) => {
                        const isOpen = expanded === h.id;
                        return (
                          <HomeRow
                            key={h.id}
                            home={h}
                            criteria={criteria}
                            kept={inReport(h)}
                            isOpen={isOpen}
                            onToggle={(keep) => {
                              if (h.fits) onToggle(h.id, keep);
                              else {
                                onInclude(h.id, keep);
                                if (keep) onToggle(h.id, true);
                              }
                            }}
                            onOpen={() => setExpanded(isOpen ? null : h.id)}
                          />
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {homes.data.truncated && (
                <div className="px-4 py-2 text-xs text-muted-foreground">Showing the best 500 of each. Narrow the filters to see every home.</div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const GRADE: Record<string, { icon: typeof Check; word: string; tone: string }> = {
  y: { icon: Check, word: "Meets", tone: "text-emerald-700 dark:text-emerald-400" },
  "~": { icon: Minus, word: "Just misses", tone: "text-amber-700 dark:text-amber-400" },
  "?": { icon: HelpCircle, word: "Unknown", tone: "text-muted-foreground" },
  n: { icon: X, word: "Misses", tone: "text-red-700 dark:text-red-400" },
};

function HomeRow({
  home: h,
  criteria,
  kept,
  isOpen,
  onToggle,
  onOpen,
}: {
  home: MatchedHome;
  criteria: Array<{ key: string; label: string }>;
  kept: boolean;
  isOpen: boolean;
  onToggle: (keep: boolean) => void;
  onOpen: () => void;
}) {
  const [photoOk, setPhotoOk] = useState(true);
  const price = priceOf(h);
  const perSqft = ppsfOf(h);
  const mapUrl =
    h.lat != null && h.lng != null
      ? `https://www.google.com/maps/search/?api=1&query=${h.lat},${h.lng}`
      : h.address
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(h.address)}`
        : null;
  return (
    <>
      <tr
        className={`cursor-pointer border-b border-border hover:bg-secondary/60 ${
          !kept ? (h.fits ? "text-muted-foreground line-through decoration-muted-foreground/50" : "text-muted-foreground") : ""
        }`}
        onClick={onOpen}
        data-testid={`row-home-${h.id}`}
      >
        <td className="px-3 py-1.5" onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={kept} onCheckedChange={(on) => onToggle(!!on)} aria-label={`Keep ${h.address ?? h.id}`} data-testid={`checkbox-home-${h.id}`} />
        </td>
        {criteria.length > 0 && (
          <td className="px-2 py-1.5">
            <span className={`inline-block min-w-[3rem] rounded-sm px-1.5 py-px text-center text-[12px] font-medium tabular-nums ${scoreTone(h.score)}`} data-testid={`score-${h.id}`}>
              {h.score}%
            </span>
          </td>
        )}
        <td className="px-2 py-1.5">
          <span className="font-medium">{h.address ?? h.id}</span>
          <span
            className={`ml-2 rounded-sm px-1.5 py-px text-[10px] uppercase tracking-wide no-underline ${STATUS_BADGE[h.status].tone}`}
          >
            {STATUS_BADGE[h.status].text}
          </span>
        </td>
        <td className="px-2 py-1.5">{h.community ?? "—"}</td>
        <td className="px-2 py-1.5 text-right tabular-nums">{money(price)}</td>
        <td className="px-2 py-1.5 text-right tabular-nums">{perSqft == null ? "—" : `$${Math.round(perSqft).toLocaleString()}`}</td>
        <td className="px-2 py-1.5 whitespace-nowrap">
          {h.status === "sold" ? dateText(h.soldDate) : h.status === "active" ? "Now" : h.status === "pending" ? `Since ${dateText(h.offMarketDate)}` : dateText(h.offMarketDate)}
        </td>
        <td className="px-2 py-1.5 text-right tabular-nums">{num(h.beds)}</td>
        <td className="px-2 py-1.5 text-right tabular-nums">{num(h.baths)}</td>
        <td className="px-2 py-1.5 text-right tabular-nums">{num(h.sqft)}</td>
        <td className="px-2 py-1.5 text-right tabular-nums">{h.yearBuilt ?? "—"}</td>
        <td className="px-2 py-1.5 text-right tabular-nums">{num(h.lotSqft)}</td>
        <td className="px-2 py-1.5 text-[11px]">
          {h.map == null ? (
            <span className="text-muted-foreground">—</span>
          ) : h.map.status === "outside" ? (
            <span className="text-muted-foreground">Outside Calgary</span>
          ) : h.map.status !== "ok" ? (
            <span className="text-muted-foreground">{h.map.status === "no_parcel" ? "No lot found" : "Not reached"}</span>
          ) : mapBadges(h.map).length ? (
            <span className="flex flex-wrap gap-1">
              {mapBadges(h.map).map((b) => (
                <span key={b} className={`rounded-sm px-1.5 py-px ${b === "Busy road" ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200" : "bg-secondary"}`}>{b}</span>
              ))}
            </span>
          ) : (
            <span className="text-muted-foreground">Nothing special</span>
          )}
        </td>
      </tr>
      {isOpen && (
        <tr className="border-b border-border bg-secondary/40" data-testid={`details-home-${h.id}`}>
          <td />
          <td colSpan={criteria.length ? 12 : 11} className="px-2 py-3">
            {criteria.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-[13px]" data-testid={`criteria-${h.id}`}>
                <span className="font-medium">{h.score}% match:</span>
                {criteria.map((c, i) => {
                  const g = GRADE[h.grades[i] ?? "n"] ?? GRADE.n;
                  const Icon = g.icon;
                  return (
                    <span key={c.key} className={`inline-flex items-center gap-1 ${g.tone}`} title={g.word}>
                      <Icon className="w-3.5 h-3.5" />
                      {c.label}
                      {h.grades[i] !== "y" && <span className="text-muted-foreground">({g.word.toLowerCase()})</span>}
                    </span>
                  );
                })}
              </div>
            )}
            <div className="flex gap-4">
              {photoOk && (
                <img
                  src={apiUrl(`/api/mls/${h.id}/photo/0`)}
                  alt=""
                  onError={() => setPhotoOk(false)}
                  className="h-28 w-40 shrink-0 rounded-sm object-cover bg-secondary"
                />
              )}
              <div className="grid flex-1 gap-x-6 gap-y-1 text-[13px] sm:grid-cols-2">
                <Detail label="MLS®" value={h.id} />
                <Detail label={h.status === "sold" ? "Sold / listed" : h.status === "expired" ? "Last listed at" : "Listed at"} value={h.status === "sold" ? `${money(h.soldPrice)} / ${money(h.listPrice)}` : money(h.listPrice)} />
                <Detail label="Days on market" value={num(h.daysOnMarket)} />
                <Detail label="Style" value={h.style} />
                <Detail label="Garage" value={[h.garageSpaces ? `${h.garageSpaces} stalls` : null, h.parking].filter(Boolean).join(" · ") || null} />
                <Detail label="Basement" value={h.basement} />
                <Detail label="Lot (as listed)" value={h.lotFeatures} />
                {h.map?.status === "ok" && (
                  <Detail
                    label="Lot (City map)"
                    value={[
                      h.map.frontStreet ? `On ${titleCase(h.map.frontStreet)}` : null,
                      h.map.backsGreen ? `backs onto ${h.map.greenName ? titleCase(h.map.greenName) : "green space"}` : null,
                      h.map.cornerLot ? "corner lot" : null,
                      h.map.culDeSac ? "cul-de-sac" : null,
                      h.map.busyRoad ? `along ${h.map.busyName ? titleCase(h.map.busyName) : "a busy road"}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  />
                )}
                <div className="flex gap-3 pt-1 sm:col-span-2">
                  {h.hasPage && (
                    <a href={`/mls/${encodeURIComponent(h.id)}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
                      <ExternalLink className="w-3.5 h-3.5" /> Listing page
                    </a>
                  )}
                  {mapUrl && (
                    <a href={mapUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
                      <MapPin className="w-3.5 h-3.5" /> Map and street view
                    </a>
                  )}
                </div>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function Detail({ label, value }: { label: string; value: string | null }) {
  return (
    <div>
      <span className="text-muted-foreground">{label}: </span>
      {value || "—"}
    </div>
  );
}

const titleCase = (t: string) => t.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(Sw|Se|Nw|Ne)\b/g, (q) => q.toUpperCase());
