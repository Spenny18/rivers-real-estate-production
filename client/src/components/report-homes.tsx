// The homes behind a custom report, one row each, like the comparables of a
// CMA: open any of them to check it, and untick the ones that don't belong.
// A home left out stays listed (greyed) so it can be put back; the report
// counts only the ticked ones.

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Checkbox } from "@/components/ui/checkbox";
import { ChevronDown, ChevronRight, ExternalLink, Home, Loader2, MapPin } from "lucide-react";
import { apiErrorMessage, apiUrl } from "@/lib/queryClient";

export interface MatchedHome {
  id: string;
  status: "sold" | "active";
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

export function ReportHomes({
  query,
  excluded,
  onToggle,
  onKeepAll,
  onMapCheck,
  mapChecking,
  mapProgress,
}: {
  /** The report request without the homes left out, so ticking doesn't refetch. */
  query: string;
  excluded: string[];
  onToggle: (id: string, keep: boolean) => void;
  onKeepAll: () => void;
  onMapCheck: () => void;
  mapChecking: boolean;
  mapProgress: string | null;
}) {
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [show, setShow] = useState<"all" | "sold" | "active">("all");
  const homes = useQuery<{ homes: MatchedHome[]; truncated: boolean }>({ queryKey: [`/api/admin/market/reports/homes?${query}`] });
  const out = useMemo(() => new Set(excluded), [excluded]);

  const list = homes.data?.homes ?? [];
  const sold = list.filter((h) => h.status === "sold");
  const active = list.filter((h) => h.status === "active");
  const shown = show === "sold" ? sold : show === "active" ? active : list;
  const kept = (rows: MatchedHome[]) => rows.filter((h) => !out.has(h.id)).length;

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
            · {kept(sold)} of {sold.length} sold in the last 12 months · {kept(active)} of {active.length} for sale now
            {excluded.length > 0 && ` · ${excluded.length} left out`}
          </span>
        )}
      </button>
      {open && (
        <div className="border-t border-border">
          {homes.isLoading && (
            <div className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" /> Finding the homes…
            </div>
          )}
          {homes.error && <div className="px-4 py-3 text-sm text-destructive">{apiErrorMessage(homes.error)}</div>}
          {homes.data && (
            <>
              <div className="flex flex-wrap items-center gap-3 px-4 py-2 text-xs text-muted-foreground">
                <span>Untick a home to leave it out of the report. Click a row for its details.</span>
                <span className="ml-auto flex gap-1">
                  {(["all", "sold", "active"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setShow(k)}
                      className={`rounded-sm px-2 py-0.5 ${show === k ? "bg-foreground text-background" : "hover:bg-secondary"}`}
                      data-testid={`button-homes-${k}`}
                    >
                      {k === "all" ? `All ${list.length}` : k === "sold" ? `Sold ${sold.length}` : `For sale ${active.length}`}
                    </button>
                  ))}
                </span>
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
                {excluded.length > 0 && (
                  <button type="button" onClick={onKeepAll} className="underline hover:text-foreground" data-testid="button-keep-all">
                    Put all back
                  </button>
                )}
              </div>
              {shown.length === 0 ? (
                <div className="px-4 pb-3 text-sm text-muted-foreground">No homes match.</div>
              ) : (
                <div className="max-h-[520px] overflow-y-auto">
                  <table className="w-full text-[13px]">
                    <thead className="sticky top-0 bg-background text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                      <tr className="border-b border-border">
                        <th className="w-10 px-3 py-1.5">Keep</th>
                        <th className="px-2 py-1.5">Address</th>
                        <th className="px-2 py-1.5">Community</th>
                        <th className="px-2 py-1.5 text-right">Price</th>
                        <th className="px-2 py-1.5">Date</th>
                        <th className="px-2 py-1.5 text-right">Beds</th>
                        <th className="px-2 py-1.5 text-right">Baths</th>
                        <th className="px-2 py-1.5 text-right">Sq ft</th>
                        <th className="px-2 py-1.5 text-right">Built</th>
                        <th className="px-2 py-1.5 text-right">Lot sq ft</th>
                        <th className="px-2 py-1.5">City map</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((h) => {
                        const isOut = out.has(h.id);
                        const isOpen = expanded === h.id;
                        return (
                          <HomeRow
                            key={h.id}
                            home={h}
                            isOut={isOut}
                            isOpen={isOpen}
                            onToggle={(keep) => onToggle(h.id, keep)}
                            onOpen={() => setExpanded(isOpen ? null : h.id)}
                          />
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {homes.data.truncated && (
                <div className="px-4 py-2 text-xs text-muted-foreground">Showing the first 500 of each. Narrow the filters to see every home.</div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function HomeRow({
  home: h,
  isOut,
  isOpen,
  onToggle,
  onOpen,
}: {
  home: MatchedHome;
  isOut: boolean;
  isOpen: boolean;
  onToggle: (keep: boolean) => void;
  onOpen: () => void;
}) {
  const [photoOk, setPhotoOk] = useState(true);
  const price = h.status === "sold" ? h.soldPrice : h.listPrice;
  const mapUrl =
    h.lat != null && h.lng != null
      ? `https://www.google.com/maps/search/?api=1&query=${h.lat},${h.lng}`
      : h.address
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(h.address)}`
        : null;
  return (
    <>
      <tr
        className={`cursor-pointer border-b border-border hover:bg-secondary/60 ${isOut ? "text-muted-foreground line-through decoration-muted-foreground/50" : ""}`}
        onClick={onOpen}
        data-testid={`row-home-${h.id}`}
      >
        <td className="px-3 py-1.5" onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={!isOut} onCheckedChange={(on) => onToggle(!!on)} aria-label={`Keep ${h.address ?? h.id}`} data-testid={`checkbox-home-${h.id}`} />
        </td>
        <td className="px-2 py-1.5">
          <span className="font-medium">{h.address ?? h.id}</span>
          <span
            className={`ml-2 rounded-sm px-1.5 py-px text-[10px] uppercase tracking-wide no-underline ${h.status === "sold" ? "bg-secondary" : "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"}`}
          >
            {h.status === "sold" ? "Sold" : "For sale"}
          </span>
        </td>
        <td className="px-2 py-1.5">{h.community ?? "—"}</td>
        <td className="px-2 py-1.5 text-right tabular-nums">{money(price)}</td>
        <td className="px-2 py-1.5 whitespace-nowrap">{h.status === "sold" ? dateText(h.soldDate) : "Now"}</td>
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
          <td colSpan={10} className="px-2 py-3">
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
                <Detail label={h.status === "sold" ? "Sold / listed" : "Listed at"} value={h.status === "sold" ? `${money(h.soldPrice)} / ${money(h.listPrice)}` : money(h.listPrice)} />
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
