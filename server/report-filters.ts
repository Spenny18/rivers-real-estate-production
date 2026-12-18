// Finer filters for community market reports.
//
// A standard report covers one scope (a city, a community, a board district)
// and one property class. These narrow it to the product a client actually
// owns or wants: homes within a few kilometres of a point, built in a range of
// years, inside a size band, with a triple garage or a walkout basement.
//
// Filters are pure SQL over columns that mls_history and mls_listings share by
// name, so the same clause reads sold history and today's active listings and
// every figure on the report (sales, inventory, absorption, price bands, the
// ten-year chart) is narrowed the same way.
//
// Feature columns hold the feed's raw multi-value strings ("Finished,Full,
// Walk-Out To Grade"), matched case-insensitively. A sale whose feature fields
// were never synced can't match a feature filter; featureCoverage() says how
// much of a scope that is, so the admin can tell a thin sample from a gap in
// the data.

import crypto from "node:crypto";
import { sqlite } from "./storage";

export interface RadiusFilter {
  lat: number;
  lng: number;
  km: number;
  /** What the centre is, for the report title: an address or a place name. */
  label: string;
}

export interface ReportFilters {
  radius?: RadiusFilter;
  /** Community names exactly as the feed spells them; a home in any of them counts. */
  communities?: string[];
  /** List price, so active and sold homes are measured the same way. */
  priceMin?: number;
  priceMax?: number;
  bedsMin?: number;
  bathsMin?: number;
  lotSqftMin?: number;
  lotSqftMax?: number;
  yearMin?: number;
  yearMax?: number;
  sqftMin?: number;
  sqftMax?: number;
  /** Garage stalls, at least. 3 = "triple garage or bigger". */
  garageMin?: number;
  /** Keys of FEATURES; a home must have every one. */
  features?: string[];
  /** Homes taken out by hand from the list of matches (MLS® listing ids). */
  excludeIds?: string[];
  /** Close matches put in by hand: in the place, but short of a criterion. */
  includeIds?: string[];
  /**
   * Count homes whose match score (matchCriteria) is at least this, 50–99,
   * instead of only those meeting every criterion. Unset means 100.
   */
  minScore?: number;
}

// ---- The feature catalogue --------------------------------------------------

const low = (col: string) => `lower(COALESCE(${col}, ''))`;
const anyLike = (col: string, patterns: string[]) => `(${patterns.map((p) => `${low(col)} LIKE '${p}'`).join(" OR ")})`;
/** One whole value of a comma-separated list: "finished" but not "unfinished" or "partially finished". */
const hasValue = (col: string, value: string) =>
  `(',' || replace(${low(col)}, ', ', ',') || ',') LIKE '%,${value},%'`;

export interface FeatureDef {
  key: string;
  label: string;
  /** The columns it reads; a sale with all of them empty has no data for it. */
  columns: string[];
  sql: string;
  /** "map": read from the City of Calgary lot check (lot-checks.ts), not the MLS® listing. */
  source?: "map";
}

const lotCheck = (cond: string) => `id IN (SELECT id FROM lot_checks WHERE status = 'ok' AND ${cond})`;

export const FEATURES: FeatureDef[] = [
  {
    key: "walkout",
    label: "Walkout basement",
    columns: ["basement"],
    sql: anyLike("basement", ["%walk-out%", "%walkout%", "%walk out%"]),
  },
  {
    key: "walkup",
    label: "Walk-up basement",
    columns: ["basement"],
    sql: anyLike("basement", ["%walk-up%", "%walkup%", "%walk up%"]),
  },
  {
    key: "finished_basement",
    label: "Finished basement",
    columns: ["basement", "basement_development"],
    sql: `(${hasValue("basement", "finished")} OR ${hasValue("basement_development", "finished")} OR ${anyLike("basement_development", ["%fully finished%"])})`,
  },
  {
    key: "suite",
    label: "Basement suite",
    columns: ["suite", "basement"],
    sql: `((${low("suite")} NOT IN ('', 'none', 'no', 'n')) OR ${anyLike("basement", ["%suite%"])})`,
  },
  {
    key: "backs_green",
    label: "Backs onto park / green space",
    columns: ["lot_features"],
    sql: anyLike("lot_features", ["%backs on to%", "%backs onto%", "%green space%"]),
  },
  {
    key: "cul_de_sac",
    label: "Cul-de-sac",
    columns: ["lot_features"],
    sql: anyLike("lot_features", ["%cul-de-sac%", "%cul de sac%"]),
  },
  {
    key: "corner_lot",
    label: "Corner lot",
    columns: ["lot_features"],
    sql: anyLike("lot_features", ["%corner lot%"]),
  },
  {
    key: "views",
    label: "Views",
    columns: ["lot_features"],
    sql: anyLike("lot_features", ["%view%"]),
  },
  {
    key: "bungalow",
    label: "Bungalow",
    columns: ["architectural_style"],
    sql: anyLike("architectural_style", ["%bungalow%"]),
  },
  {
    key: "two_storey",
    label: "Two storey",
    columns: ["architectural_style"],
    sql: anyLike("architectural_style", ["%2 storey%", "%two storey%", "%2 story%"]),
  },
  // Checked on the City's map rather than taken from the listing: agents get
  // these wrong. Only homes in Calgary that have been checked can match.
  { key: "map_backs_green", label: "Backs onto green space (City map)", columns: [], sql: lotCheck("backs_green = 1"), source: "map" },
  { key: "map_corner_lot", label: "Corner lot (City map)", columns: [], sql: lotCheck("corner_lot = 1"), source: "map" },
  { key: "map_cul_de_sac", label: "Cul-de-sac (City map)", columns: [], sql: lotCheck("cul_de_sac = 1"), source: "map" },
  { key: "map_not_busy", label: "Not on a busy road (City map)", columns: [], sql: lotCheck("busy_road = 0"), source: "map" },
  {
    key: "heated_garage",
    label: "Heated garage",
    columns: ["parking_features"],
    sql: anyLike("parking_features", ["%heated garage%"]),
  },
  {
    key: "rv_parking",
    label: "RV parking",
    columns: ["parking_features"],
    sql: anyLike("parking_features", ["%rv %", "%rv/%", "%rv access%", "%rv parking%"]),
  },
];

const FEATURE_BY_KEY = new Map(FEATURES.map((f) => [f.key, f]));

/**
 * "Triple Garage Attached" counts as three stalls when GarageSpaces is blank.
 * Only affirmative garage values count: "Double Carport" is not a double
 * garage and "No Garage" is not a garage. The feed's four-plus value is
 * "Quad or More Attached/Detached", which carries no "garage" word.
 */
const GARAGE_WORDS: Array<[number, string[]]> = [
  [4, ["%quad%"]],
  [3, ["%triple garage%", "%quad%"]],
  [2, ["%double garage%", "%triple garage%", "%quad%"]],
  [1, ["%garage%", "%quad%"]],
];

function garageSql(min: number): string {
  const words = GARAGE_WORDS.find(([n]) => n === Math.min(4, min))![1];
  return `(COALESCE(garage_spaces, 0) >= ${min} OR (${anyLike("parking_features", words)} AND ${low("parking_features")} NOT LIKE '%no garage%'))`;
}

export const GARAGE_LABEL: Record<number, string> = {
  1: "Garage",
  2: "Double garage or larger",
  3: "Triple garage or larger",
  4: "Four-car garage or larger",
};

// ---- Distance ---------------------------------------------------------------

/** Great-circle distance in km. */
export function distanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

// SQLite has no trig without the math extension; register our own. The
// bounding box in front of it keeps the call to rows that could match.
sqlite.function("report_distance_km", { deterministic: true }, (lat: unknown, lng: unknown, clat: unknown, clng: unknown) => {
  if (typeof lat !== "number" || typeof lng !== "number" || typeof clat !== "number" || typeof clng !== "number") return null;
  return distanceKm(lat, lng, clat, clng);
});

// ---- Validation -------------------------------------------------------------

const num = (v: unknown): number | undefined => {
  if (v === undefined || v === null || v === "") return undefined;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Filters from a request: an object, or the JSON of one (a query string).
 * Returns null for "no filters", and an error for anything out of range.
 */
export function parseFilters(raw: unknown): ReportFilters | null | { error: string } {
  if (raw == null || raw === "") return null;
  let o: any = raw;
  if (typeof raw === "string") {
    try {
      o = JSON.parse(raw);
    } catch {
      return { error: "filters must be JSON" };
    }
  }
  if (typeof o !== "object" || Array.isArray(o)) return { error: "filters must be an object" };

  const f: ReportFilters = {};
  if (o.radius != null) {
    const lat = num(o.radius.lat);
    const lng = num(o.radius.lng);
    const km = num(o.radius.km);
    if (lat == null || lng == null || lat < -90 || lat > 90 || lng < -180 || lng > 180) return { error: "radius needs a valid centre" };
    if (km == null || km < 0.1 || km > 50) return { error: "radius must be between 0.1 and 50 km" };
    const label = String(o.radius.label ?? "").trim().slice(0, 120);
    f.radius = { lat: round(lat, 6), lng: round(lng, 6), km: round(km, 2), label: label || `${lat.toFixed(4)}, ${lng.toFixed(4)}` };
  }
  if (o.communities != null) {
    if (!Array.isArray(o.communities)) return { error: "communities must be a list" };
    const seen = new Set<string>();
    const list: string[] = [];
    for (const c of o.communities) {
      const name = String(c ?? "").trim().slice(0, 80);
      if (name && !seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        list.push(name);
      }
    }
    if (list.length > 40) return { error: "pick at most 40 communities" };
    if (list.length) f.communities = list.sort((a, b) => a.localeCompare(b));
  }
  const thisYear = new Date().getUTCFullYear();
  for (const k of ["yearMin", "yearMax"] as const) {
    const v = num(o[k]);
    if (v == null) continue;
    if (v < 1850 || v > thisYear + 2) return { error: `${k === "yearMin" ? "Built from" : "Built to"} must be a year between 1850 and ${thisYear + 2}` };
    f[k] = Math.round(v);
  }
  if (f.yearMin != null && f.yearMax != null && f.yearMin > f.yearMax) return { error: "Built from is after built to" };
  for (const k of ["sqftMin", "sqftMax"] as const) {
    const v = num(o[k]);
    if (v == null || v === 0) continue;
    if (v < 0 || v > 50_000) return { error: "square footage must be between 0 and 50,000" };
    f[k] = Math.round(v);
  }
  if (f.sqftMin != null && f.sqftMax != null && f.sqftMin > f.sqftMax) return { error: "minimum sq ft is above the maximum" };
  for (const [lo, hi, max, what] of [
    ["priceMin", "priceMax", 100_000_000, "price"],
    ["lotSqftMin", "lotSqftMax", 50_000_000, "lot size"],
  ] as const) {
    for (const k of [lo, hi]) {
      const v = num(o[k]);
      if (v == null || v === 0) continue;
      if (v < 0 || v > max) return { error: `${what} must be between 0 and ${max.toLocaleString("en-CA")}` };
      f[k] = Math.round(v);
    }
    if (f[lo] != null && f[hi] != null && f[lo]! > f[hi]!) return { error: `minimum ${what} is above the maximum` };
  }
  const beds = num(o.bedsMin);
  if (beds != null && beds !== 0) {
    if (!Number.isInteger(beds) || beds < 1 || beds > 10) return { error: "bedrooms must be 1 to 10" };
    f.bedsMin = beds;
  }
  const baths = num(o.bathsMin);
  if (baths != null && baths !== 0) {
    if (baths < 1 || baths > 10 || (baths * 2) % 1 !== 0) return { error: "bathrooms must be 1 to 10, in halves" };
    f.bathsMin = baths;
  }
  const g = num(o.garageMin);
  if (g != null && g !== 0) {
    if (!Number.isInteger(g) || g < 1 || g > 4) return { error: "garage must be 1 to 4 stalls" };
    f.garageMin = g;
  }
  if (o.features != null) {
    if (!Array.isArray(o.features)) return { error: "features must be a list" };
    const keys = Array.from(new Set(o.features.map(String))) as string[];
    const unknown = keys.find((k) => !FEATURE_BY_KEY.has(k));
    if (unknown) return { error: `unknown feature: ${unknown}` };
    // Catalogue order, so the same set always describes and hashes the same.
    if (keys.length) f.features = FEATURES.map((d) => d.key).filter((k) => keys.includes(k));
  }
  for (const [k, what] of [
    ["excludeIds", "left out"],
    ["includeIds", "added"],
  ] as const) {
    if (o[k] == null) continue;
    if (!Array.isArray(o[k])) return { error: `${k} must be a list` };
    const ids = Array.from(new Set(o[k].map((x: unknown) => String(x).trim()).filter(Boolean))) as string[];
    if (ids.length > 500) return { error: `at most 500 homes can be ${what}` };
    if (ids.some((id) => !/^[A-Za-z0-9_-]{1,24}$/.test(id))) return { error: `${k} holds an invalid listing id` };
    if (ids.length) f[k] = ids.sort();
  }
  const ms = num(o.minScore);
  if (ms != null && ms < 100) {
    if (!Number.isInteger(ms) || ms < 50) return { error: "minimum match must be a whole number from 50 to 100" };
    f.minScore = ms;
  }
  // A home both added and left out is left out.
  if (f.includeIds && f.excludeIds) {
    const out = new Set(f.excludeIds);
    f.includeIds = f.includeIds.filter((id) => !out.has(id));
    if (!f.includeIds.length) delete f.includeIds;
  }
  return isEmpty(f) ? null : f;
}

function round(n: number, dp: number): number {
  const m = 10 ** dp;
  return Math.round(n * m) / m;
}

export function isEmpty(f: ReportFilters | null | undefined): boolean {
  if (!f) return true;
  return !f.radius && !f.communities?.length && f.priceMin == null && f.priceMax == null && f.bedsMin == null && f.bathsMin == null && f.lotSqftMin == null && f.lotSqftMax == null && f.yearMin == null && f.yearMax == null && f.sqftMin == null && f.sqftMax == null && f.garageMin == null && !f.features?.length && !f.excludeIds?.length && !f.includeIds?.length && f.minScore == null;
}

/** The same filters without the place (circle or communities) — for the city comparison line. */
export function withoutPlace(f: ReportFilters | null | undefined): ReportFilters | undefined {
  if (!f) return undefined;
  // Homes added by hand were picked for the place, so they go with it.
  const { radius: _r, communities: _c, includeIds: _i, ...rest } = f;
  return isEmpty(rest) ? undefined : rest;
}

/**
 * A short, stable key for a set of filters: same filters, same key, whatever
 * order they were sent in. Keeps two differently-filtered reports on the same
 * community from overwriting each other.
 */
export function filtersKey(f: ReportFilters | null | undefined): string {
  if (isEmpty(f)) return "";
  const canonical = JSON.stringify({
    r: f!.radius ? [f!.radius.lat, f!.radius.lng, f!.radius.km] : null,
    // New keys only when set, so reports saved before them keep their key.
    ...(f!.communities?.length ? { c: f!.communities.map((c) => c.toLowerCase()) } : {}),
    ...(f!.priceMin != null || f!.priceMax != null ? { p: [f!.priceMin ?? null, f!.priceMax ?? null] } : {}),
    ...(f!.bedsMin != null ? { b: f!.bedsMin } : {}),
    ...(f!.bathsMin != null ? { ba: f!.bathsMin } : {}),
    ...(f!.excludeIds?.length ? { e: f!.excludeIds } : {}),
    ...(f!.includeIds?.length ? { i: f!.includeIds } : {}),
    ...(f!.minScore != null ? { m: f!.minScore } : {}),
    ...(f!.lotSqftMin != null || f!.lotSqftMax != null ? { l: [f!.lotSqftMin ?? null, f!.lotSqftMax ?? null] } : {}),
    y: [f!.yearMin ?? null, f!.yearMax ?? null],
    s: [f!.sqftMin ?? null, f!.sqftMax ?? null],
    g: f!.garageMin ?? null,
    x: f!.features ?? [],
  });
  return crypto.createHash("sha1").update(canonical).digest("hex").slice(0, 8);
}

// ---- Words ------------------------------------------------------------------

const fmt = (n: number) => n.toLocaleString("en-CA");
const kmText = (km: number) => `${Number.isInteger(km) ? km : km.toFixed(1).replace(/\.0$/, "")} km`;

export function radiusTitle(r: RadiusFilter): string {
  return `Within ${kmText(r.km)} of ${r.label}`;
}

/** "West Springs, Aspen Woods & Springbank Hill" — the title of a several-community report. */
export function communitiesTitle(list: string[]): string {
  const names = list.map(titleCase);
  if (names.length <= 1) return names[0] ?? "";
  if (names.length > 4) return `${names.slice(0, 3).join(", ")} & ${names.length - 3} more`;
  return `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

function titleCase(s: string): string {
  return s === s.toUpperCase() ? s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()) : s;
}

const money = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 2).replace(/0$/, "")}M` : `$${Math.round(n / 1000)}K`);

/** The filters as short phrases, in reading order. The radius goes in the title instead. */
export function describeFilters(f: ReportFilters | null | undefined, opts: { includeRadius?: boolean } = {}): string[] {
  if (!f) return [];
  const out: string[] = [];
  if (opts.includeRadius && f.radius) out.push(radiusTitle(f.radius));
  if (opts.includeRadius && f.communities?.length) out.push(communitiesTitle(f.communities));
  if (f.priceMin != null && f.priceMax != null) out.push(`Listed ${money(f.priceMin)}–${money(f.priceMax)}`);
  else if (f.priceMin != null) out.push(`Listed ${money(f.priceMin)}+`);
  else if (f.priceMax != null) out.push(`Listed under ${money(f.priceMax)}`);
  if (f.bedsMin != null) out.push(`${f.bedsMin}+ beds`);
  if (f.bathsMin != null) out.push(`${f.bathsMin}+ baths`);
  if (f.yearMin != null && f.yearMax != null) out.push(f.yearMin === f.yearMax ? `Built ${f.yearMin}` : `Built ${f.yearMin}–${f.yearMax}`);
  else if (f.yearMin != null) out.push(`Built ${f.yearMin} or later`);
  else if (f.yearMax != null) out.push(`Built ${f.yearMax} or earlier`);
  if (f.sqftMin != null && f.sqftMax != null) out.push(`${fmt(f.sqftMin)}–${fmt(f.sqftMax)} sq ft`);
  else if (f.sqftMin != null) out.push(`${fmt(f.sqftMin)}+ sq ft`);
  else if (f.sqftMax != null) out.push(`Under ${fmt(f.sqftMax)} sq ft`);
  if (f.lotSqftMin != null && f.lotSqftMax != null) out.push(`Lot ${fmt(f.lotSqftMin)}–${fmt(f.lotSqftMax)} sq ft`);
  else if (f.lotSqftMin != null) out.push(`Lot ${fmt(f.lotSqftMin)}+ sq ft`);
  else if (f.lotSqftMax != null) out.push(`Lot under ${fmt(f.lotSqftMax)} sq ft`);
  if (f.garageMin != null) out.push(GARAGE_LABEL[f.garageMin] ?? `${f.garageMin}+ car garage`);
  for (const k of f.features ?? []) out.push(FEATURE_BY_KEY.get(k)!.label);
  if (f.minScore != null && out.length) out.push(`Homes matching ${f.minScore}%+ of these`);
  return out;
}

// ---- SQL --------------------------------------------------------------------

/**
 * The WHERE fragment and its named parameters. Columns are unqualified and
 * exist under the same names in mls_history and mls_listings.
 */
export function filterSql(f: ReportFilters | null | undefined): { sql: string; params: Record<string, unknown> } {
  if (isEmpty(f)) return { sql: "", params: {} };
  const place: string[] = [];
  const parts: string[] = [];
  const params: Record<string, unknown> = {};
  if (f!.radius) {
    const { lat, lng, km } = f!.radius;
    const dLat = km / 111.0;
    const dLng = km / (111.32 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
    Object.assign(params, {
      f_lat: lat,
      f_lng: lng,
      f_km: km,
      f_latMin: lat - dLat,
      f_latMax: lat + dLat,
      f_lngMin: lng - dLng,
      f_lngMax: lng + dLng,
    });
    place.push(
      `lat BETWEEN @f_latMin AND @f_latMax AND lng BETWEEN @f_lngMin AND @f_lngMax AND report_distance_km(lat, lng, @f_lat, @f_lng) <= @f_km`,
    );
  }
  if (f!.communities?.length) {
    const names = f!.communities.map((c, i) => {
      params[`f_c${i}`] = c.toLowerCase();
      return `@f_c${i}`;
    });
    place.push(`lower(subdivision) IN (${names.join(", ")})`);
  }
  const range = (col: string, key: string, op: ">=" | "<=", v: number | undefined) => {
    if (v == null) return;
    parts.push(`${col} ${op} @f_${key}`);
    params[`f_${key}`] = v;
  };
  range("list_price", "priceMin", ">=", f!.priceMin);
  range("list_price", "priceMax", "<=", f!.priceMax);
  range("beds", "bedsMin", ">=", f!.bedsMin);
  range("baths", "bathsMin", ">=", f!.bathsMin);
  range("lot_sqft", "lotSqftMin", ">=", f!.lotSqftMin);
  range("lot_sqft", "lotSqftMax", "<=", f!.lotSqftMax);
  if (f!.yearMin != null) {
    parts.push(`year_built >= @f_yearMin`);
    params.f_yearMin = f!.yearMin;
  }
  if (f!.yearMax != null) {
    parts.push(`year_built <= @f_yearMax`);
    params.f_yearMax = f!.yearMax;
  }
  if (f!.sqftMin != null) {
    parts.push(`sqft >= @f_sqftMin`);
    params.f_sqftMin = f!.sqftMin;
  }
  if (f!.sqftMax != null) {
    parts.push(`sqft <= @f_sqftMax`);
    params.f_sqftMax = f!.sqftMax;
  }
  if (f!.garageMin != null) parts.push(garageSql(f!.garageMin));
  for (const k of f!.features ?? []) parts.push(FEATURE_BY_KEY.get(k)!.sql);
  const idList = (ids: string[], prefix: string) =>
    ids
      .map((id, i) => {
        params[`${prefix}${i}`] = id;
        return `@${prefix}${i}`;
      })
      .join(", ");
  const all = place.map((p) => `(${p})`);
  if (parts.length) {
    const graded = f!.minScore != null ? matchCriteria(f) : [];
    // With a minimum match, a home counts when its score reaches it, not only when it meets every criterion.
    const criteria = graded.length
      ? `(${pointsSql(graded.map((c) => `(${c.sql})`))}) >= ${(f!.minScore! / 100) * graded.length - 1e-9}`
      : parts.map((p) => `(${p})`).join(" AND ");
    // A close match added by hand counts although it misses a criterion.
    all.push(f!.includeIds?.length ? `((${criteria}) OR id IN (${idList(f!.includeIds, "f_i")}))` : criteria);
  }
  if (f!.excludeIds?.length) all.push(`(id NOT IN (${idList(f!.excludeIds, "f_x")}))`);
  return { sql: all.join(" AND "), params };
}

/** SQL that is true when a row has any data at all for the feature filters in use. */
export function featureDataSql(f: ReportFilters | null | undefined): string | null {
  if (!f) return null;
  const cols = new Set<string>();
  if (f.garageMin != null) {
    cols.add("garage_spaces");
    cols.add("parking_features");
  }
  for (const k of f.features ?? []) for (const c of FEATURE_BY_KEY.get(k)!.columns) cols.add(c);
  // Map features have their own coverage line (mapDataSql).
  if (cols.size === 0) return null;
  return `(${Array.from(cols).map((c) => `${c} IS NOT NULL`).join(" OR ")})`;
}

/** The filters use City-map features. */
export function usesMap(f: ReportFilters | null | undefined): boolean {
  return !!f?.features?.some((k) => FEATURE_BY_KEY.get(k)?.source === "map");
}

/** The same filters without the City-map features: the homes that need checking. */
export function withoutMap(f: ReportFilters | null | undefined): ReportFilters | undefined {
  if (!f) return undefined;
  const features = (f.features ?? []).filter((k) => FEATURE_BY_KEY.get(k)?.source !== "map");
  const rest = { ...f, features: features.length ? features : undefined };
  return isEmpty(rest) ? undefined : rest;
}

// ---- Match scores -----------------------------------------------------------
//
// How well each home in the place fits the criteria, so close calls can be
// seen and sorted rather than silently dropped. Each criterion grades a home:
//   y  meets it (exactly the test filterSql applies)
//   ~  just misses it (a little under the size, a year or two off, one bed short)
//   ?  the listing doesn't say, or the City map hasn't been checked
//   n  doesn't meet it
// The match score is the average of the grades, so a home meeting every
// criterion is 100% and only those homes are in the report unless added by hand.

export type Grade = "y" | "~" | "?" | "n";
export const GRADE_POINTS: Record<Grade, number> = { y: 1, "~": 0.6, "?": 0.5, n: 0 };

export interface Criterion {
  key: string;
  label: string;
  /** SQL giving the home's grade, 'y' | '~' | '?' | 'n'. Numbers are inlined. */
  sql: string;
}

const lit = (n: number) => String(Number(n));

/** Grade a numeric column against a range, with a band either side that counts as a near miss. */
function rangeGrade(col: string, min: number | undefined, max: number | undefined, near: (v: number, side: "min" | "max") => number): string {
  const conds = (lo: number | undefined, hi: number | undefined) =>
    [lo != null ? `${col} >= ${lit(lo)}` : null, hi != null ? `${col} <= ${lit(hi)}` : null].filter(Boolean).join(" AND ");
  const nearLo = min != null ? near(min, "min") : undefined;
  const nearHi = max != null ? near(max, "max") : undefined;
  return `CASE WHEN ${col} IS NULL OR ${col} <= 0 THEN '?' WHEN ${conds(min, max)} THEN 'y' WHEN ${conds(nearLo, nearHi)} THEN '~' ELSE 'n' END`;
}

const pct = (frac: number) => (v: number, side: "min" | "max") => (side === "min" ? v * (1 - frac) : v * (1 + frac));
const plus = (d: number) => (v: number, side: "min" | "max") => (side === "min" ? v - d : v + d);

/** The criteria a home is graded on: every filter except the place and the hand-picked homes. */
export function matchCriteria(f: ReportFilters | null | undefined): Criterion[] {
  if (!f) return [];
  const out: Criterion[] = [];
  const one = (key: string, sub: ReportFilters, sql: string) => out.push({ key, label: describeFilters(sub)[0] ?? key, sql });
  if (f.priceMin != null || f.priceMax != null) one("price", { priceMin: f.priceMin, priceMax: f.priceMax }, rangeGrade("list_price", f.priceMin, f.priceMax, pct(0.1)));
  if (f.bedsMin != null) one("beds", { bedsMin: f.bedsMin }, rangeGrade("beds", f.bedsMin, undefined, plus(1)));
  if (f.bathsMin != null) one("baths", { bathsMin: f.bathsMin }, rangeGrade("baths", f.bathsMin, undefined, plus(0.5)));
  if (f.yearMin != null || f.yearMax != null) one("year", { yearMin: f.yearMin, yearMax: f.yearMax }, rangeGrade("year_built", f.yearMin, f.yearMax, plus(3)));
  if (f.sqftMin != null || f.sqftMax != null) one("sqft", { sqftMin: f.sqftMin, sqftMax: f.sqftMax }, rangeGrade("sqft", f.sqftMin, f.sqftMax, pct(0.1)));
  if (f.lotSqftMin != null || f.lotSqftMax != null)
    one("lot", { lotSqftMin: f.lotSqftMin, lotSqftMax: f.lotSqftMax }, rangeGrade("lot_sqft", f.lotSqftMin, f.lotSqftMax, pct(0.15)));
  if (f.garageMin != null) {
    const near = f.garageMin > 1 ? `WHEN ${garageSql(f.garageMin - 1)} THEN '~' ` : "";
    one(
      "garage",
      { garageMin: f.garageMin },
      `CASE WHEN ${garageSql(f.garageMin)} THEN 'y' WHEN garage_spaces IS NULL AND ${low("parking_features")} = '' THEN '?' ${near}ELSE 'n' END`,
    );
  }
  for (const k of f.features ?? []) {
    const d = FEATURE_BY_KEY.get(k)!;
    const sql =
      d.source === "map"
        ? `CASE WHEN ${d.sql} THEN 'y' WHEN id IN (SELECT id FROM lot_checks WHERE status = 'ok') THEN 'n' ELSE '?' END`
        : `CASE WHEN ${d.sql} THEN 'y' WHEN ${d.columns.map((c) => `${low(c)} = ''`).join(" AND ")} THEN '?' ELSE 'n' END`;
    out.push({ key: k, label: d.label, sql });
  }
  return out;
}

/** SQL summing the points of graded expressions (each giving 'y' | '~' | '?' | 'n'). */
export function pointsSql(grades: string[]): string {
  if (!grades.length) return "0";
  const w = (g: Grade) => GRADE_POINTS[g].toFixed(1);
  return grades.map((g) => `(CASE ${g} WHEN 'y' THEN ${w("y")} WHEN '~' THEN ${w("~")} WHEN '?' THEN ${w("?")} ELSE 0 END)`).join(" + ");
}

/** 0–100 from a string of grades, one character per criterion. No criteria: 100. */
export function matchScore(grades: string): number {
  if (!grades.length) return 100;
  let pts = 0;
  for (const g of grades) pts += GRADE_POINTS[g as Grade] ?? 0;
  return Math.round((pts / grades.length) * 100);
}

/** The place part of the filters alone: the pool a match score is worked out over. */
export function placeOnly(f: ReportFilters | null | undefined): ReportFilters | undefined {
  if (!f || (!f.radius && !f.communities?.length)) return undefined;
  return { radius: f.radius, communities: f.communities };
}
