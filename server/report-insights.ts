// What the homes behind a custom report say about value.
//
// Spencer's ask: from the set of sales a report counts, work out what a third
// garage stall, a walkout or a finished basement seems to be worth, whether
// those homes sell closer to asking or faster, and where extra square footage
// stops paying for itself. All of it is arithmetic on the sales; nothing here
// calls a paid service.
//
// Three methods, each stated on the insight so it can be weighed:
//   - A multiple regression of sold price on size, age, lot, beds, baths,
//     garage stalls and the yes/no features, so each feature's dollar figure is
//     "holding the rest equal" rather than "bigger homes have walkouts".
//   - Plain with/without comparisons of sale-to-list and days on market.
//   - A two-slope fit of price on square footage, trying every break point,
//     to find where each extra square foot starts adding less.
// Small samples are called out instead of hidden: a feature needs a handful of
// homes on each side before it gets a figure at all.

import { matchedHomes, type MatchedHome, type Scope, type ClassFilter } from "./market-stats";

export interface Insight {
  key: string;
  /** Short heading, e.g. "Third garage stall". */
  title: string;
  /** One or two plain-English sentences. */
  text: string;
  /** How much to trust it, from the sample size and how consistent the homes are. */
  strength: "strong" | "moderate" | "weak";
  /** Homes behind the figure. */
  n: number;
  /** The figure itself, for sorting and display: dollars, or null. */
  value: number | null;
}

export interface InsightsResult {
  sales: number;
  medianPrice: number | null;
  /** Of the sales, how many have garage and basement details on file. */
  withFeatureData: number;
  insights: Insight[];
  /** Why there is little or nothing to say, when that is the case. */
  note: string | null;
}

/** Fewer sales than this and the regression is not attempted. */
export const MIN_SALES = 15;
/** A yes/no feature needs at least this many homes with it and without it. */
const MIN_EACH_SIDE = 4;

// ---- What a home has ----------------------------------------------------------

export interface Sale {
  id: string;
  price: number;
  listPrice: number | null;
  dom: number | null;
  sqft: number | null;
  beds: number | null;
  baths: number | null;
  year: number | null;
  lot: number | null;
  /** Garage stalls, from the count or the parking words; null when the listing says nothing. */
  stalls: number | null;
  walkout: boolean | null;
  finishedBasement: boolean | null;
  backsGreen: boolean | null;
  cornerLot: boolean | null;
  culDeSac: boolean | null;
  busyRoad: boolean | null;
  /** Months before the newest sale in the set; prices drift, so the regression allows for it. */
  monthsAgo: number;
}

const has = (text: string | null, words: string[]) => (text == null || text.trim() === "" ? null : words.some((w) => text.toLowerCase().includes(w)));

export function stallsOf(h: Pick<MatchedHome, "garageSpaces" | "parking">): number | null {
  if (h.garageSpaces != null && h.garageSpaces > 0) return Math.min(6, h.garageSpaces);
  const p = (h.parking ?? "").toLowerCase();
  if (!p.trim()) return h.garageSpaces === 0 ? 0 : null;
  if (p.includes("no garage")) return 0;
  if (p.includes("quad")) return 4;
  if (p.includes("triple garage")) return 3;
  if (p.includes("double garage")) return 2;
  if (p.includes("single garage") || p.includes("garage")) return 1;
  return 0;
}

export function toSale(h: MatchedHome, newest: number): Sale | null {
  if (h.status !== "sold" || !h.soldPrice || !h.soldDate) return null;
  const finished = h.basement == null || h.basement.trim() === "" ? null : /(^|,\s*)finished(,|$)/i.test(h.basement) || /fully finished/i.test(h.basement);
  const lotListed = has(h.lotFeatures, ["backs on to", "backs onto", "green space"]);
  const map = h.map?.status === "ok" ? h.map : null;
  return {
    id: h.id,
    price: h.soldPrice,
    listPrice: h.listPrice,
    dom: h.daysOnMarket,
    sqft: h.sqft && h.sqft > 300 ? h.sqft : null,
    beds: h.beds,
    baths: h.baths,
    year: h.yearBuilt && h.yearBuilt > 1850 ? h.yearBuilt : null,
    lot: h.lotSqft && h.lotSqft > 0 ? h.lotSqft : null,
    stalls: stallsOf(h),
    walkout: has(h.basement, ["walk-out", "walkout", "walk out"]),
    finishedBasement: finished,
    // The City map, where checked, over the agent's tick box.
    backsGreen: map ? map.backsGreen : lotListed,
    cornerLot: map ? map.cornerLot : has(h.lotFeatures, ["corner lot"]),
    culDeSac: map ? map.culDeSac : has(h.lotFeatures, ["cul-de-sac", "cul de sac"]),
    busyRoad: map ? map.busyRoad : null,
    monthsAgo: Math.max(0, (newest - Date.parse(h.soldDate)) / (30.44 * 864e5)),
  };
}

// ---- Small statistics ----------------------------------------------------------

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Ordinary least squares with a whisker of ridge so a near-duplicate column
 * can't blow up the solve. Returns coefficients and their standard errors.
 */
export function ols(X: number[][], y: number[]): { beta: number[]; se: number[]; r2: number; sse: number } | null {
  const n = X.length;
  const k = X[0]?.length ?? 0;
  if (n <= k + 2) return null;
  // Standardise columns (except the intercept) so the ridge treats them alike.
  const mean = Array(k).fill(0);
  const sd = Array(k).fill(1);
  for (let j = 1; j < k; j++) {
    mean[j] = X.reduce((s, r) => s + r[j], 0) / n;
    sd[j] = Math.sqrt(X.reduce((s, r) => s + (r[j] - mean[j]) ** 2, 0) / n) || 1;
  }
  const Z = X.map((r) => r.map((v, j) => (j === 0 ? 1 : (v - mean[j]) / sd[j])));
  const A = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => Z.reduce((s, r) => s + r[i] * r[j], 0) + (i === j && i > 0 ? 1e-6 * n : 0)));
  const b = Array.from({ length: k }, (_, i) => Z.reduce((s, r, t) => s + r[i] * y[t], 0));
  const inv = invert(A);
  if (!inv) return null;
  const g = inv.map((row) => row.reduce((s, v, j) => s + v * b[j], 0));
  const fit = Z.map((r) => r.reduce((s, v, j) => s + v * g[j], 0));
  const sse = y.reduce((s, v, t) => s + (v - fit[t]) ** 2, 0);
  const ybar = y.reduce((s, v) => s + v, 0) / n;
  const sst = y.reduce((s, v) => s + (v - ybar) ** 2, 0) || 1;
  const sigma2 = sse / (n - k);
  // Back to the original units.
  const beta = g.map((v, j) => (j === 0 ? v : v / sd[j]));
  beta[0] = g[0] - g.slice(1).reduce((s, v, j) => s + (v * mean[j + 1]) / sd[j + 1], 0);
  const se = inv.map((row, j) => Math.sqrt(Math.max(0, row[j] * sigma2)) / (j === 0 ? 1 : sd[j]));
  return { beta, se, r2: 1 - sse / sst, sse };
}

function invert(M: number[][]): number[][] | null {
  const n = M.length;
  const A = M.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c];
    for (let j = 0; j < 2 * n; j++) A[c][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c];
      if (f) for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[c][j];
    }
  }
  return A.map((r) => r.slice(n));
}

function strengthOf(t: number, n: number): Insight["strength"] {
  const a = Math.abs(t);
  if (a >= 2.5 && n >= 30) return "strong";
  if (a >= 1.6) return "moderate";
  return "weak";
}

// ---- Words -----------------------------------------------------------------------

const roundMoney = (n: number) => {
  const a = Math.abs(n);
  const step = a >= 100_000 ? 5_000 : a >= 10_000 ? 1_000 : 500;
  return Math.round(n / step) * step;
};
export const money = (n: number) => {
  const r = roundMoney(n);
  const a = Math.abs(r);
  const s = a >= 1_000_000 ? `$${(a / 1_000_000).toFixed(2).replace(/0$/, "")}M` : `$${a.toLocaleString("en-CA")}`;
  return r < 0 ? `-${s}` : s;
};
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---- The analysis -----------------------------------------------------------------

interface Binary {
  key: string;
  title: string;
  /** "a walkout basement" — reads after "homes with". */
  phrase: string;
  get: (s: Sale) => boolean | null;
}

const BINARIES: Binary[] = [
  { key: "walkout", title: "Walkout basement", phrase: "a walkout basement", get: (s) => s.walkout },
  { key: "finished_basement", title: "Finished basement", phrase: "a finished basement", get: (s) => s.finishedBasement },
  { key: "backs_green", title: "Backing onto green space", phrase: "a lot backing onto green space", get: (s) => s.backsGreen },
  { key: "corner_lot", title: "Corner lot", phrase: "a corner lot", get: (s) => s.cornerLot },
  { key: "cul_de_sac", title: "Cul-de-sac", phrase: "a cul-de-sac location", get: (s) => s.culDeSac },
  { key: "busy_road", title: "Busy road", phrase: "a busy road out front or behind", get: (s) => s.busyRoad },
];

/** The analysis over a set of sales. Exported for tests; insightsFor() feeds it a report's homes. */
export function analyse(sales: Sale[]): InsightsResult {
  const prices = sales.map((s) => s.price);
  const med = median(prices);
  const withFeatureData = sales.filter((s) => s.stalls != null || s.walkout != null).length;
  const base: InsightsResult = { sales: sales.length, medianPrice: med, withFeatureData, insights: [], note: null };
  if (sales.length < MIN_SALES) {
    base.note = `Only ${plural(sales.length, "sale")} in this report, too few to separate what each feature is worth. Widen the place, loosen a filter or lower the minimum match to bring in more sales (${MIN_SALES} or more).`;
    return base;
  }
  const out: Insight[] = [];

  // ---- The regression ----
  // Numeric columns are used when most homes have them; a missing value is
  // filled with the median and the gap noted by the "known" count.
  const numeric: Array<{ key: string; get: (s: Sale) => number | null }> = [
    { key: "sqft", get: (s) => s.sqft },
    { key: "year", get: (s) => s.year },
    { key: "lot", get: (s) => s.lot },
    { key: "beds", get: (s) => s.beds },
    { key: "baths", get: (s) => s.baths },
    { key: "stalls", get: (s) => s.stalls },
    { key: "monthsAgo", get: (s) => s.monthsAgo },
  ];
  const usable = numeric.filter((c) => {
    const vals = sales.map(c.get).filter((v): v is number => v != null);
    return vals.length >= sales.length * 0.6 && new Set(vals).size > 1;
  });
  const fills = new Map(usable.map((c) => [c.key, median(sales.map(c.get).filter((v): v is number => v != null)) ?? 0]));
  const binaries = BINARIES.filter((b) => {
    const yes = sales.filter((s) => b.get(s) === true).length;
    const no = sales.filter((s) => b.get(s) === false).length;
    return yes >= MIN_EACH_SIDE && no >= MIN_EACH_SIDE;
  });
  const cols = [...usable.map((c) => c.key), ...binaries.map((b) => b.key)];
  const row = (s: Sale) => [
    1,
    ...usable.map((c) => c.get(s) ?? fills.get(c.key)!),
    // Unknown counts as "no": a listing that doesn't mention a walkout rarely has one.
    ...binaries.map((b) => (b.get(s) ? 1 : 0)),
  ];
  const fit = cols.length && sales.length > cols.length + 8 ? ols(sales.map(row), prices) : null;
  const coef = (key: string) => {
    const i = cols.indexOf(key);
    return fit && i >= 0 ? { b: fit.beta[i + 1], t: fit.beta[i + 1] / (fit.se[i + 1] || Infinity) } : null;
  };

  // ---- Garage stalls ----
  const byStalls = new Map<number, Sale[]>();
  for (const s of sales) if (s.stalls != null && s.stalls > 0) byStalls.set(Math.min(4, s.stalls), [...(byStalls.get(Math.min(4, s.stalls)) ?? []), s]);
  const stallGroups = Array.from(byStalls.entries()).filter(([, g]) => g.length >= 3).sort((a, b) => a[0] - b[0]);
  const g = coef("stalls");
  if (g && stallGroups.length >= 2) {
    const name = stallGroups.some(([k]) => k === 3) ? "Third garage stall" : "Each extra garage stall";
    const groups = stallGroups.map(([k, list]) => `${k === 4 ? "4+" : k}-car: ${plural(list.length, "sale")}, median ${money(median(list.map((s) => s.price))!)}`).join("; ");
    out.push({
      key: "garage",
      title: name,
      text:
        g.b > 0
          ? `Holding size, age, lot and the rest equal, each extra garage stall goes with about ${money(g.b)} more in sold price. ${groups}.`
          : `Once size, age and lot are allowed for, an extra garage stall shows no price premium here (${money(g.b)}). ${groups}.`,
      strength: strengthOf(g.t, sales.length),
      n: stallGroups.reduce((s, [, l]) => s + l.length, 0),
      value: g.b,
    });
  }

  // ---- Yes/no features: price, then pace ----
  for (const b of BINARIES) {
    const yes = sales.filter((s) => b.get(s) === true);
    const no = sales.filter((s) => b.get(s) !== true);
    if (yes.length < MIN_EACH_SIDE || no.length < MIN_EACH_SIDE) continue;
    const c = coef(b.key);
    const pace = paceLine(yes, no, b.phrase);
    if (c) {
      const strength = strengthOf(c.t, sales.length);
      out.push({
        key: b.key,
        title: b.title,
        text: `${
          strength === "weak"
            ? `No clear price difference for ${b.phrase}: the estimate (${money(c.b)}) is within what chance alone could produce.`
            : c.b >= 0
            ? `Homes with ${b.phrase} sold for about ${money(c.b)} more than comparable homes without, once size, age, lot and the other features are allowed for.`
            : `Homes with ${b.phrase} sold for about ${money(-c.b)} less than comparable homes without, once size, age, lot and the other features are allowed for.`
        } (${yes.length} with, ${no.length} without.)${pace ? ` ${pace}` : ""}`,
        strength,
        n: sales.length,
        value: c.b,
      });
    } else if (pace) {
      out.push({ key: b.key, title: b.title, text: `${pace} (${yes.length} with, ${no.length} without.)`, strength: "weak", n: sales.length, value: null });
    }
  }

  // ---- Bedrooms and bathrooms ----
  for (const [key, word] of [
    ["beds", "bedroom"],
    ["baths", "bathroom"],
  ] as const) {
    const c = coef(key);
    if (!c) continue;
    const step = key === "baths" ? "bathroom" : "bedroom";
    out.push({
      key,
      title: key === "beds" ? "Extra bedroom" : "Extra bathroom",
      text:
        strengthOf(c.t, sales.length) === "weak"
          ? `At the same square footage, an extra ${step} adds nothing measurable here (${money(c.b)}); buyers are paying for size, not room count.`
          : c.b > 0
            ? `At the same square footage, each extra ${word} goes with about ${money(c.b)} more in sold price.`
            : `At the same square footage, each extra ${word} goes with about ${money(-c.b)} less: more rooms in the same space means smaller rooms, and buyers here pay for size.`,
      strength: strengthOf(c.t, sales.length),
      n: sales.length,
      value: c.b,
    });
  }

  // ---- Square footage: the sweet spot ----
  const sweet = sweetSpot(sales);
  if (sweet) out.push(sweet);
  else {
    const s = coef("sqft");
    if (s && s.b > 0)
      out.push({
        key: "sqft",
        title: "Value of size",
        text: `Each extra square foot goes with about $${Math.round(s.b)} more in sold price, all else equal, with no clear point where that drops off.`,
        strength: strengthOf(s.t, sales.length),
        n: sales.length,
        value: s.b,
      });
  }

  const order = { strong: 0, moderate: 1, weak: 2 };
  base.insights = out.sort((a, b) => order[a.strength] - order[b.strength]);
  if (withFeatureData < sales.length * 0.6)
    base.note = `Garage and basement details are on file for only ${withFeatureData} of ${sales.length} sales, so feature figures lean on a part of the set. Running Backfill 25 months on MLS Sync fills in the rest.`;
  return base;
}

/** Sale-to-list and days on market, with vs without, when the gap is big enough to mention. */
function paceLine(yes: Sale[], no: Sale[], phrase: string): string | null {
  const ratio = (l: Sale[]) => median(l.filter((s) => s.listPrice).map((s) => s.price / s.listPrice!));
  const dom = (l: Sale[]) => median(l.filter((s) => s.dom != null).map((s) => s.dom!));
  const parts: string[] = [];
  const ry = ratio(yes);
  const rn = ratio(no);
  if (ry != null && rn != null && Math.abs(ry - rn) >= 0.005) parts.push(`at ${pct(ry)} of asking against ${pct(rn)}`);
  const dy = dom(yes);
  const dn = dom(no);
  if (dy != null && dn != null && Math.abs(dy - dn) >= 3) parts.push(`in a median ${Math.round(dy)} days against ${Math.round(dn)}`);
  return parts.length ? `They sold ${parts.join(", and ")}.` : null;
}

/**
 * The square footage past which each extra foot adds less: fit price on size
 * with a bend at every candidate point and keep the best. Reported only when
 * the bend is real (the slope after is clearly lower) and both sides have homes.
 */
export function sweetSpot(sales: Sale[]): Insight | null {
  const pts = sales.filter((s) => s.sqft != null).map((s) => ({ x: s.sqft!, y: s.price }));
  if (pts.length < MIN_SALES) return null;
  const xs = pts.map((p) => p.x).sort((a, b) => a - b);
  const lo = xs[Math.floor(xs.length * 0.2)];
  const hi = xs[Math.floor(xs.length * 0.8)];
  const one = ols(pts.map((p) => [1, p.x]), pts.map((p) => p.y));
  if (!one) return null;
  let best: { k: number; below: number; above: number; sse: number; tBend: number } | null = null;
  for (let k = Math.ceil(lo / 50) * 50; k <= hi; k += 50) {
    const r = ols(pts.map((p) => [1, p.x, Math.max(0, p.x - k)]), pts.map((p) => p.y));
    if (!r) continue;
    if (!best || r.sse < best.sse) best = { k, below: r.beta[1], above: r.beta[1] + r.beta[2], sse: r.sse, tBend: r.beta[2] / (r.se[2] || Infinity) };
  }
  if (!best || best.below <= 0) return null;
  const nBelow = pts.filter((p) => p.x <= best!.k).length;
  const nAbove = pts.length - nBelow;
  // The bend must cut the slope by a third or more, with homes on both sides.
  if (best.above > best.below * 0.67 || nBelow < 5 || nAbove < 5) return null;
  return {
    key: "sqft",
    title: "Square-footage sweet spot",
    text: `Up to about ${best.k.toLocaleString("en-CA")} sq ft, each extra square foot added roughly $${Math.round(best.below)} to the sold price. Past that it added ${
      best.above > 0 ? `only about $${Math.round(best.above)}` : "little or nothing"
    }, so size beyond ${best.k.toLocaleString("en-CA")} sq ft brings diminishing returns. (${nBelow} sales at or under, ${nAbove} over.)`,
    strength: strengthOf(best.tBend, pts.length),
    n: pts.length,
    value: best.k,
  };
}

/** Insights for a report: its sold homes, as counted (exact or minimum matches, plus picks, less homes left out). */
export function insightsFor(scope: Scope, cls: ClassFilter, months = 12): InsightsResult {
  const { homes } = matchedHomes(scope, cls, months, undefined, 2000);
  const sold = homes.filter((h) => h.status === "sold" && (h.fits || h.included) && !h.excluded);
  const newest = Math.max(0, ...sold.map((h) => (h.soldDate ? Date.parse(h.soldDate) : 0)));
  return analyse(sold.map((h) => toSale(h, newest)).filter((s): s is Sale => !!s));
}
