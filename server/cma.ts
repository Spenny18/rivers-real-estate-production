import { z } from "zod";
import { sqlite } from "./storage";
import { CLASS_SQL } from "./property-class-sql";
import {
  CLASS_LABEL,
  comparableBounds,
  median,
  matchSummary,
  reportSelection,
  type ClassFilter,
  type Scope,
} from "./market-stats";
import { describeFilters } from "./report-filters";

export const subjectSchema = z.object({
  id: z.string().max(32).optional(),
  priorPrice: z.number().positive().nullish(),
  sizeBand: z
    .tuple([z.number().positive(), z.number().positive().max(100000)])
    .refine(([a, b]) => a <= b)
    .optional(),
  address: z.string().trim().min(3).max(180),
  city: z.string().trim().max(100).default(""),
  community: z.string().max(140).default(""),
  sqft: z.number().positive().max(100000),
  year: z.number().int().min(1700).max(2200).nullable(),
  beds: z.number().int().min(0).max(99).nullable(),
});
export type Subject = z.infer<typeof subjectSchema>;
export type Candidate = Omit<Subject, "sqft"> & {
  id: string;
  sqft: number | null;
  cls: ClassFilter;
  status: string;
  date: string | null;
  sold: number | null;
};

const columns = `id, full_address AS address, city, subdivision AS community, sqft, year_built AS year, beds`;

export function findSubjects(text: string): Candidate[] {
  const search = text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\b(southwest|southeast|northwest|northeast)\b/gi, (word) => word[0] + word[5]);
  if (search.length < 3 || search.length > 120) return [];
  const match = `full_address IS NOT NULL AND (id = @id OR instr(lower(full_address), lower(@search)) > 0)`;
  return sqlite
    .prepare(
      `
    SELECT * FROM (
      SELECT ${columns}, ${CLASS_SQL} AS cls, status, list_date AS date, NULL AS sold
      FROM mls_listings WHERE status = 'Active' AND ${match}
      UNION ALL
      SELECT ${columns}, ${CLASS_SQL} AS cls,
        CASE status WHEN 'S' THEN 'Sold' WHEN 'T' THEN 'Terminated' WHEN 'W' THEN 'Withdrawn' ELSE 'Expired' END,
        coalesce(close_date, off_market_date) AS date, close_price AS sold
      FROM mls_history WHERE ${match}
    ) WHERE cls IS NOT NULL ORDER BY id = @id DESC, date DESC LIMIT 20
  `,
    )
    .all({ search, id: search.toUpperCase() }) as Candidate[];
}

type Listing = {
  id: string;
  address: string;
  city: string;
  community: string | null;
  sqft: number | null;
  year: number | null;
  beds: number | null;
  start: string | null;
  end: string;
  sale: number | null;
  ask: number | null;
  status: string;
};

function addressKey(address: string) {
  return address
    .toLowerCase()
    .replace(/[.,]/g, "")
    .replace(/\bboulevard\b/g, "blvd")
    .replace(/\bstreet\b/g, "st")
    .replace(/\bavenue\b/g, "ave")
    .replace(/\b(south|north)(east|west)\b/g, (_, a, b) => a[0] + b[0])
    .trim()
    .replace(/\s+/g, " ");
}
const day = (s: string) => Date.parse(s) / 86400000;
const iso = (n: number) => new Date(n * 86400000).toISOString().slice(0, 10);

/** Ordinary least squares of total sale price against above-grade area.
 * Evaluate at the subject only after fitting the comparable sales. */
export function fitSoldPrices(points: ReadonlyArray<{ sqft: number; sale: number }>, size: number) {
  if (points.length < 2) return null;
  const sizes = points.map((p) => p.sqft);
  const meanSize = sizes.reduce((sum, x) => sum + x, 0) / points.length;
  const meanPrice = points.reduce((sum, p) => sum + p.sale, 0) / points.length;
  const variance = points.reduce((sum, p) => sum + (p.sqft - meanSize) ** 2, 0);
  if (!variance) return null;
  const slope = points.reduce((sum, p) => sum + (p.sqft - meanSize) * (p.sale - meanPrice), 0) / variance;
  const evaluate = (sqft: number) => ({ sqft, price: meanPrice + slope * (sqft - meanSize) });
  const left = evaluate(Math.min(...sizes));
  const right = evaluate(Math.max(...sizes));
  const subject = evaluate(size);
  const outside = size < left.sqft || size > right.sqft;
  return { left, right, subject, outside, slope };
}

export function generateCma(scope: Scope, cls: ClassFilter, subject: Subject, now = new Date()) {
  const { where, bindings } = reportSelection(scope, cls);
  const { start, end } = comparableBounds(24, undefined, now);
  const six = comparableBounds(6, undefined, now).start;
  const fields = `${columns}, list_date AS start, status, list_price AS ask`;
  const records = sqlite
    .prepare(
      `
    SELECT ${fields}, CASE WHEN status='S' THEN close_date ELSE off_market_date END AS end,
      CASE WHEN status='S' THEN close_price END AS sale
    FROM mls_history WHERE ${where} AND (
      (status='S' AND close_price >= 25000 AND close_date BETWEEN @start AND @end)
      OR (status IN ('X','W','T') AND off_market_date BETWEEN @start AND @end))
    UNION ALL
    SELECT ${fields}, CASE WHEN status='Active' THEN @end ELSE substr(removed_at,1,10) END AS end, NULL AS sale
    FROM mls_listings AS listing WHERE ${where} AND (list_date IS NULL OR list_date <= @end)
      AND (status='Active' OR (status='Removed' AND substr(removed_at,1,10) BETWEEN @pending AND @end
        AND NOT EXISTS (SELECT 1 FROM mls_history h WHERE h.id = listing.id)))
  `,
    )
    .all({ ...bindings, start, end, pending: iso(day(end) - 89) }) as Listing[];

  const key = (r: Listing) => (r.address ? addressKey(r.address) + "|" + (r.city ?? "").toLowerCase() : r.id);
  const isOtherHome = (r: Listing) =>
    r.id !== subject.id &&
    (!r.address ||
      addressKey(r.address) !== addressKey(subject.address) ||
      (subject.city && r.city && subject.city.toLowerCase() !== r.city.toLowerCase()));
  const pool = records.filter(isOtherHome);
  const sales = pool.filter((r) => r.sale != null);
  const [minSize, maxSize] = subject.sizeBand ?? [Math.ceil(subject.sqft * 0.8), Math.floor(subject.sqft * 1.2)];
  const inBand = (r: Listing) => r.sqft != null && r.sqft >= minSize && r.sqft <= maxSize;
  const comparable = pool.filter(inBand);
  const unique = (a: Listing[]) => new Set(a.map(key)).size;
  const windows = [12, 6, 3, 0].map((months) => {
    const from = months ? comparableBounds(months, undefined, now).start : iso(day(end) - 29);
    function counts(group: Listing[]) {
      const exposed = group.filter((r) => r.end >= from);
      return { sold: unique(exposed.filter((r) => r.sale)), offered: unique(exposed) };
    }
    return { months, from, all: counts(pool), similar: counts(comparable) };
  });
  const first = new Map<string, string>();
  const closed = new Map<string, string>();
  for (const r of comparable) {
    const k = key(r);
    if (r.start && r.start <= r.end && r.start < (first.get(k) ?? "9999")) first.set(k, r.start);
    if (r.sale && r.end < (closed.get(k) ?? "9999")) closed.set(k, r.end);
  }
  const cohort = Array.from(first).filter(([, listed]) => listed >= start && day(listed) + 365 <= day(end));
  const horizons = [30, 90, 180, 365].map((days) => ({
    days,
    offered: cohort.length,
    sold: cohort.filter(([k, listed]) => {
      const sold = closed.get(k);
      return sold && sold >= listed && day(sold) - day(listed) <= days;
    }).length,
  }));
  const months = Array.from({ length: 24 }, (_, i) => {
    const from = comparableBounds(24 - i, undefined, now).start;
    const through = i === 23 ? end : iso(day(comparableBounds(23 - i, undefined, now).start) - 1);
    const subset = sales.filter((r) => r.end >= from && r.end <= through);
    return {
      from,
      through,
      count: subset.length,
      similar: subset.filter(inBand).length,
      dollars: subset.reduce((sum, r) => sum + r.sale!, 0),
    };
  });
  const included = new Set(scope.filters?.includeIds);
  function distance(r: Listing) {
    const age = subject.year && r.year ? Math.abs(r.year - subject.year) : 5;
    const beds = subject.beds != null && r.beds != null ? Math.abs(r.beds - subject.beds) : 1;
    return (
      Math.abs(r.sqft! / subject.sqft - 1) * 100 +
      Math.min(20, age) +
      beds * 3 +
      (subject.community && subject.community !== r.community ? 10 : 0) +
      (day(end) - day(r.end)) / 30
    );
  }
  // Prefer the closest six-month matches, then fill any gaps from the
  // most recent earlier sales. The market statistics above keep fixed windows.
  const limit = 6;
  const seen = new Set<string>();
  const comps: (Listing & { sqft: number; sale: number; rate: number })[] = [];
  const eligible = (r: Listing) =>
    r.sqft && r.sqft >= 100 && r.sqft <= 100000 && (inBand(r) || included.has(r.id));
  function take(rows: Listing[]) {
    for (const r of rows) {
      if (comps.length === limit) break;
      if (!r.sale || !r.sqft || seen.has(key(r))) continue;
      seen.add(key(r));
      comps.push({ ...r, sqft: r.sqft, sale: r.sale, rate: r.sale / r.sqft });
    }
  }
  const bestMatch = (a: Listing, b: Listing) =>
    Number(included.has(b.id)) - Number(included.has(a.id)) ||
    distance(a) - distance(b) ||
    b.end.localeCompare(a.end) ||
    a.id.localeCompare(b.id);
  const newest = (a: Listing, b: Listing) => b.end.localeCompare(a.end) || bestMatch(a, b);
  const candidates = sales.filter(eligible);
  take(candidates.filter((r) => r.end >= six || included.has(r.id)).sort(bestMatch));
  if (comps.length < limit) take(candidates.filter((r) => r.end < six).sort(newest));
  if (comps.length < limit) {
    const older = sqlite
      .prepare(
        `
      SELECT ${fields}, close_date AS end, close_price AS sale
      FROM mls_history WHERE ${where} AND status='S' AND close_price >= 25000
        AND close_date >= '1900-01-01' AND close_date < @start
        AND sqft BETWEEN @minSize AND @maxSize
    `,
      )
      .all({ ...bindings, start, minSize, maxSize }) as Listing[];
    take(older.filter(isOtherHome).filter(eligible).sort(newest));
  }
  const oldestSale = comps.reduce((date, row) => (row.end < date ? row.end : date), six);
  const olderCount = comps.filter((r) => r.end < six).length;
  const rates = comps.map((r) => r.rate).sort((a, b) => a - b);
  const typical = median(rates.map((r) => r * subject.sqft));
  const ratios = comps
    .filter((r) => r.ask && r.ask > 0)
    .map((r) => r.sale / r.ask!)
    .sort((a, b) => a - b);
  const midpoint = Math.floor(ratios.length / 2);
  const saleToList = ratios.length >= 3 ? (ratios[midpoint] + ratios[ratios.length - 1 - midpoint]) / 2 : null;
  const upcoming = Array.from({ length: 3 }, (_, i) => {
    const month = ((Number(end.slice(5, 7)) + i) % 12) + 1;
    const launches = Array.from(first).filter(
      ([, d]) => d >= start && Number(d.slice(5, 7)) === month && day(d) + 90 <= day(end),
    );
    const sold = launches.filter(([k, d]) => {
      const s = closed.get(k);
      return s && s >= d && day(s) - day(d) <= 90;
    }).length;
    return { month, sold, offered: launches.length };
  });
  return {
    subject,
    start,
    end,
    six,
    oldestSale,
    olderCount,
    saleToList,
    fit: fitSoldPrices(comps, subject.sqft),
    featureData:
      scope.filters?.features?.length || scope.filters?.garageMin
        ? matchSummary(scope, cls, 24).featureData
        : null,
    minSize,
    maxSize,
    windows,
    horizons,
    months,
    comps,
    upcoming,
    area: scope.name,
    propertyType: CLASS_LABEL[cls],
    filters: describeFilters(scope.filters, { includeRadius: true }),
    active: unique(comparable.filter((r) => r.status === "Active")),
    estimate: typical && comps.length >= 3 ? Math.round(typical) : null,
    history: sqlite
      .prepare("SELECT min(close_date) AS earliest, max(synced_at) AS sync FROM mls_history WHERE status='S'")
      .get() as { earliest: string | null; sync: string | null },
  };
}
export type Cma = ReturnType<typeof generateCma>;
