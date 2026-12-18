// Map checks for custom reports: what a home's lot actually touches.
//
// Listing agents fill in "backs onto green space", "corner lot" and
// "cul-de-sac" by hand, and often get them wrong. Inside Calgary the City
// publishes every lot outline, every park and every street with its road class
// (data.calgary.ca, free, no key), so we can look instead:
//
//   lot           Current Year Property Assessments (4bsw-nn7w): the parcel
//                 polygon that holds the listing's point
//   parks         Parks Sites (kami-qbfh): park and green-space polygons
//   streets       Street Centreline (4dx8-rtm5): centrelines with ctp_class
//
// and from those:
//
//   backs green   a park polygon touches the lot (within a few metres)
//   busy road     an arterial, skeletal road, parkway, urban boulevard or
//                 primary collector runs along the lot
//   corner lot    two differently named streets, at an angle, run along it
//   cul-de-sac    the street in front dead-ends within a short walk of the lot
//
// Each home is checked once and kept in lot_checks. Homes outside Calgary are
// marked "outside": the City's data stops at the city limits.

import { sqlite } from "./storage";

const BASE = "https://data.calgary.ca/resource";
const PARCELS = "4bsw-nn7w";
const PARKS = "kami-qbfh";
const STREETS = "4dx8-rtm5";

// ---- Geometry, in metres around the lot -----------------------------------------

export type LngLat = [number, number];
type XY = [number, number];

export interface Street {
  name: string | null;
  cls: string | null;
  lines: LngLat[][];
}
export interface Park {
  name: string | null;
  category: string | null;
  rings: LngLat[][];
}

export interface LotFindings {
  backsGreen: boolean;
  greenName: string | null;
  busyRoad: boolean;
  busyName: string | null;
  cornerLot: boolean;
  culDeSac: boolean;
  frontStreet: string | null;
}

/** Road classes a buyer would call a busy road. */
const BUSY = new Set(["Arterial Street", "Skeletal Road", "Parkway", "Urban Boulevard", "Primary Collector", "Industrial Arterial", "Local Arterial"]);
/** Not streets a house fronts on. */
const NOT_FRONTAGE = new Set(["Lanes (Alleys)", "PedestrianBridge"]);
/** Parks-site categories that aren't open green space. */
const NOT_GREEN = new Set(["NON-PARK", "PARKS DEPOT"]);

/**
 * How far a centreline can be from the lot line and still run along the lot:
 * half the road allowance plus a margin for how the lines were drawn.
 */
function frontageReach(cls: string | null): number {
  if (cls && BUSY.has(cls)) return 35;
  if (cls === "Collector" || cls === "Neighbourhood Boulevard") return 18;
  return 14;
}
const GREEN_TOUCH_M = 8;
const DEAD_END_JOIN_M = 3;
const DEAD_END_NEAR_M = 45;

function projector(origin: LngLat): (p: LngLat) => XY {
  const kx = Math.cos((origin[1] * Math.PI) / 180) * 111_320;
  const ky = 110_540;
  return ([lng, lat]) => [(lng - origin[0]) * kx, (lat - origin[1]) * ky];
}

function segDist(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function segmentsCross(a: XY, b: XY, c: XY, d: XY): boolean {
  const o = (p: XY, q: XY, r: XY) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
}

function inRing(p: XY, ring: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const edges = (pts: XY[], closed: boolean): Array<[XY, XY]> => {
  const out: Array<[XY, XY]> = [];
  for (let i = 0; i + 1 < pts.length; i++) out.push([pts[i], pts[i + 1]]);
  if (closed && pts.length > 2) out.push([pts[pts.length - 1], pts[0]]);
  return out;
};

/** Shortest distance between two shapes; 0 when they cross or one holds the other. */
function shapeDist(a: XY[], aClosed: boolean, b: XY[], bClosed: boolean): number {
  if (aClosed && b.some((p) => inRing(p, a))) return 0;
  if (bClosed && a.some((p) => inRing(p, b))) return 0;
  const ea = edges(a, aClosed);
  const eb = edges(b, bClosed);
  let best = Infinity;
  for (const [p, q] of ea) {
    for (const [r, s] of eb) {
      if (segmentsCross(p, q, r, s)) return 0;
      best = Math.min(best, segDist(p, r, s), segDist(q, r, s), segDist(r, p, q), segDist(s, p, q));
    }
  }
  return best;
}

const angleBetween = (a: number, b: number) => {
  const d = Math.abs(a - b) % 180;
  return Math.min(d, 180 - d);
};

/** What a lot touches. Pure: the tests feed it shapes directly. */
export function assessLot(lotRing: LngLat[], streets: Street[], parks: Park[]): LotFindings {
  const origin = lotRing[0];
  const P = projector(origin);
  const lot = lotRing.map(P);

  // Green space
  let greenName: string | null = null;
  let backsGreen = false;
  for (const park of parks) {
    if (park.category && NOT_GREEN.has(park.category)) continue;
    if (park.rings.some((r) => shapeDist(lot, true, r.map(P), true) <= GREEN_TOUCH_M)) {
      backsGreen = true;
      greenName = park.name ?? (park.category ? park.category.toLowerCase() : null);
      break;
    }
  }

  // Streets along the lot, by frontage: the length of lot line within reach
  // of the street. A street only counts where the lot faces it, not where it
  // merely ends across another street (a T-intersection opposite the lot).
  const samples = sampleRing(lot, 1);
  const named = new Map<string, { name: string | null; cls: string | null; lines: XY[][] }>();
  const all: Array<{ key: string; name: string | null; cls: string | null; line: XY[] }> = [];
  streets.forEach((st, n) => {
    if (st.cls === "PedestrianBridge") return;
    const key = st.cls === "Lanes (Alleys)" ? `lane#${n}` : st.name ?? `unnamed#${n}`;
    const entry = named.get(key) ?? { name: st.name, cls: st.cls, lines: [] };
    for (const l of st.lines) {
      const xy = l.map(P);
      entry.lines.push(xy);
      all.push({ key, name: st.name, cls: st.cls, line: xy });
    }
    // One busy piece makes the whole street busy.
    if (st.cls && BUSY.has(st.cls)) entry.cls = st.cls;
    named.set(key, entry);
  });

  const along: Array<{ key: string; name: string | null; cls: string | null; frontage: number; bearing: number; lines: XY[][] }> = [];
  for (const [key, st] of Array.from(named.entries())) {
    if (st.cls && NOT_FRONTAGE.has(st.cls)) continue;
    const reach = frontageReach(st.cls);
    let frontage = 0;
    let bestDist = Infinity;
    let bearing = 0;
    for (const p of samples) {
      const hit = nearestOn(p, st.lines);
      if (!hit || hit.dist > reach) continue;
      // The nearest point must be along the street, or where it carries on
      // under the same name — not a free end or a join with another street.
      if (hit.atEnd && !continuesAt(hit.point, key, all)) continue;
      frontage += 1;
      if (hit.dist < bestDist) [bestDist, bearing] = [hit.dist, hit.bearing];
    }
    if (frontage >= 4) along.push({ key, name: st.name, cls: st.cls, frontage, bearing, lines: st.lines });
  }
  along.sort((a, b) => b.frontage - a.frontage);

  const busy = along.find((s) => s.cls && BUSY.has(s.cls));

  // Corner: two differently named streets, at an angle, each along the lot
  // for a real stretch. A road at the front and another parallel at the back
  // is not a corner.
  const sides = along.filter((s) => s.name && s.frontage >= 6);
  let cornerLot = false;
  for (let i = 0; i < sides.length && !cornerLot; i++) {
    for (let j = i + 1; j < sides.length; j++) {
      if (sides[i].name !== sides[j].name && angleBetween(sides[i].bearing, sides[j].bearing) >= 35) {
        cornerLot = true;
        break;
      }
    }
  }

  // Cul-de-sac: the street in front has one way in, and the lot sits near
  // its closed end (a bulb, a loop, or a plain dead end).
  const front = along.find((s) => !(s.cls && BUSY.has(s.cls))) ?? null;
  const culDeSac = front ? onClosedEnd(front, all, lot) : false;

  return {
    backsGreen,
    greenName,
    busyRoad: !!busy,
    busyName: busy?.name ?? null,
    cornerLot,
    culDeSac,
    frontStreet: front?.name ?? null,
  };
}

/** Points every `step` metres around a ring. */
function sampleRing(ring: XY[], step: number): XY[] {
  const out: XY[] = [];
  for (const [a, b] of edges(ring, true)) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.round(len / step));
    for (let i = 0; i < n; i++) out.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
  }
  return out;
}

/** The closest point on any of the lines, and whether it is a line's end. */
function nearestOn(p: XY, lines: XY[][]): { dist: number; point: XY; atEnd: boolean; bearing: number } | null {
  let best: { dist: number; point: XY; atEnd: boolean; bearing: number } | null = null;
  for (const line of lines) {
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i];
      const b = line[i + 1];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = dx * dx + dy * dy;
      const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len));
      const q: XY = [a[0] + t * dx, a[1] + t * dy];
      const dist = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (!best || dist < best.dist) {
        const atEnd = (i === 0 && t <= 0.001) || (i + 2 === line.length && t >= 0.999);
        best = { dist, point: q, atEnd, bearing: ((Math.atan2(dy, dx) * 180) / Math.PI + 180) % 180 };
      }
    }
  }
  return best;
}

/** Another piece of the same street starts or passes here. */
function continuesAt(point: XY, key: string, all: Array<{ key: string; line: XY[] }>): boolean {
  let pieces = 0;
  for (const s of all) {
    if (s.key !== key) continue;
    if (edges(s.line, false).some(([a, b]) => segDist(point, a, b) <= DEAD_END_JOIN_M)) pieces++;
    if (pieces >= 2) return true;
  }
  return false;
}

const BULB_NEAR_M = 60;
const SHORT_STREET_M = 160;

function onClosedEnd(front: { key: string; lines: XY[][] }, all: Array<{ key: string; cls: string | null; line: XY[] }>, lot: XY[]): boolean {
  const mine = all.filter((s) => s.key === front.key).map((s) => s.line);
  const otherLines = all.filter((s) => s.key !== front.key && s.cls !== "Lanes (Alleys)").map((s) => s.line);
  // Where this street meets a different one, clustered: one cluster = one way in.
  const joins: XY[] = [];
  for (const line of mine) {
    for (const p of line) {
      if (otherLines.some((o) => edges(o, false).some(([a, b]) => segDist(p, a, b) <= DEAD_END_JOIN_M))) {
        if (!joins.some((j) => Math.hypot(j[0] - p[0], j[1] - p[1]) <= 15)) joins.push(p);
      }
    }
  }
  const pts = mine.flat();
  // A free end close to the lot is a dead end whatever the rest of the street does.
  const lotNear = (q: XY) => Math.min(...lot.map((p) => Math.hypot(p[0] - q[0], p[1] - q[1]))) <= DEAD_END_NEAR_M;
  const freeEndNear = mine.some((line) =>
    [line[0], line[line.length - 1]].some(
      (end) =>
        lotNear(end) &&
        !all.some(
          (o) => o.cls !== "Lanes (Alleys)" && o.line !== line && edges(o.line, false).some(([a, b]) => segDist(end, a, b) <= DEAD_END_JOIN_M),
        ) &&
        // On its own line, only edges away from this end count (a loop meets itself).
        !edges(line, false).some(([a, b], i) => i !== 0 && i !== line.length - 2 && segDist(end, a, b) <= DEAD_END_JOIN_M),
    ),
  );
  if (freeEndNear) return true;
  // Otherwise the whole street must be in view to count its ways in.
  if (pts.some((p) => Math.hypot(p[0], p[1]) > 230)) return false;
  if (joins.length !== 1) return false;
  const length = mine.reduce((sum, l) => sum + edges(l, false).reduce((s, [a, b]) => s + Math.hypot(b[0] - a[0], b[1] - a[1]), 0), 0);
  if (length <= SHORT_STREET_M) return true;
  const far = pts.reduce((best, p) => (Math.hypot(p[0] - joins[0][0], p[1] - joins[0][1]) > Math.hypot(best[0] - joins[0][0], best[1] - joins[0][1]) ? p : best), pts[0]);
  return Math.min(...lot.map((p) => Math.hypot(p[0] - far[0], p[1] - far[1]))) <= BULB_NEAR_M;
}

// ---- Fetching from data.calgary.ca ---------------------------------------------

/** Roughly the city limits; outside it the City has no lots to look up. */
export function inCalgary(lat: number | null, lng: number | null): boolean {
  return lat != null && lng != null && lat > 50.84 && lat < 51.22 && lng > -114.32 && lng < -113.85;
}

async function soql(dataset: string, where: string, select: string): Promise<any[]> {
  const url = new URL(`${BASE}/${dataset}.json`);
  url.searchParams.set("$where", where);
  url.searchParams.set("$select", select);
  url.searchParams.set("$limit", "500");
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "RiversRealEstate/1.0" }, signal: AbortSignal.timeout(20_000) });
    if (r.ok) return (await r.json()) as any[];
    if (attempt < 2 && (r.status === 429 || r.status >= 500)) {
      await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
      continue;
    }
    throw new Error(`data.calgary.ca ${dataset} answered ${r.status}`);
  }
}

const box = (lat: number, lng: number, m: number) => {
  const dLat = m / 110_540;
  const dLng = m / (Math.cos((lat * Math.PI) / 180) * 111_320);
  const [w, e, s, n] = [lng - dLng, lng + dLng, lat - dLat, lat + dLat];
  return `POLYGON ((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`;
};

const rings = (geom: any): LngLat[][] =>
  geom?.type === "MultiPolygon" ? geom.coordinates.map((poly: LngLat[][]) => poly[0]) : geom?.type === "Polygon" ? [geom.coordinates[0]] : [];
const lines = (geom: any): LngLat[][] => (geom?.type === "MultiLineString" ? geom.coordinates : geom?.type === "LineString" ? [geom.coordinates] : []);

export interface LotCheck extends Partial<LotFindings> {
  status: "ok" | "no_parcel" | "outside" | "error";
  parcelAddress?: string | null;
  error?: string;
}

/** Look one home up. Network only; saving is checkHome's job. */
export async function lookUpLot(lat: number | null, lng: number | null, debug?: (shapes: { lot: LngLat[]; streets: Street[]; parks: Park[] }) => void): Promise<LotCheck> {
  if (!inCalgary(lat, lng)) return { status: "outside" };
  const point = `POINT (${lng} ${lat})`;
  let parcels = await soql(PARCELS, `intersects(multipolygon, '${point}')`, "address,multipolygon");
  // Geocodes sometimes land on the sidewalk: take the nearest lot within 15 m.
  if (parcels.length === 0) parcels = await soql(PARCELS, `intersects(multipolygon, '${box(lat!, lng!, 15)}')`, "address,multipolygon");
  const withShape = parcels.filter((p) => rings(p.multipolygon).length);
  if (withShape.length === 0) return { status: "no_parcel" };
  const P = projector([lng!, lat!]);
  const here = P([lng!, lat!]);
  const nearest = withShape
    .map((p) => ({ p, d: Math.min(...rings(p.multipolygon).map((r) => (inRing(here, r.map(P)) ? 0 : Math.min(...edges(r.map(P), true).map(([a, b]) => segDist(here, a, b)))))) }))
    .sort((a, b) => a.d - b.d)[0].p;
  const lot = rings(nearest.multipolygon).sort((a, b) => b.length - a.length)[0];
  const [streetRows, parkRows] = await Promise.all([
    soql(STREETS, `intersects(line, '${box(lat!, lng!, 250)}')`, "full_name,ctp_class,line"),
    soql(PARKS, `intersects(the_geom, '${box(lat!, lng!, 120)}')`, "site_name,planning_category,the_geom"),
  ]);
  const streets: Street[] = streetRows.map((r) => ({ name: r.full_name ?? null, cls: r.ctp_class ?? null, lines: lines(r.line) }));
  const parks: Park[] = parkRows.map((r) => ({ name: r.site_name ?? null, category: r.planning_category ?? null, rings: rings(r.the_geom) }));
  debug?.({ lot, streets, parks });
  const findings = assessLot(lot, streets, parks);
  return { status: "ok", parcelAddress: nearest.address ?? null, ...findings };
}

const b = (v: boolean | undefined) => (v == null ? null : v ? 1 : 0);

export function saveCheck(id: string, c: LotCheck): void {
  sqlite
    .prepare(
      `INSERT INTO lot_checks (id, status, parcel_address, backs_green, green_name, busy_road, busy_name, corner_lot, cul_de_sac, front_street, error, checked_at)
       VALUES (@id, @status, @parcelAddress, @backsGreen, @greenName, @busyRoad, @busyName, @cornerLot, @culDeSac, @frontStreet, @error, @checkedAt)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, parcel_address = excluded.parcel_address,
         backs_green = excluded.backs_green, green_name = excluded.green_name, busy_road = excluded.busy_road,
         busy_name = excluded.busy_name, corner_lot = excluded.corner_lot, cul_de_sac = excluded.cul_de_sac,
         front_street = excluded.front_street, error = excluded.error, checked_at = excluded.checked_at`,
    )
    .run({
      id,
      status: c.status,
      parcelAddress: c.parcelAddress ?? null,
      backsGreen: b(c.backsGreen),
      greenName: c.greenName ?? null,
      busyRoad: b(c.busyRoad),
      busyName: c.busyName ?? null,
      cornerLot: b(c.cornerLot),
      culDeSac: b(c.culDeSac),
      frontStreet: c.frontStreet ?? null,
      error: c.error ?? null,
      checkedAt: new Date().toISOString(),
    });
}

// ---- The queue ---------------------------------------------------------------

export interface CheckProgress {
  running: boolean;
  total: number;
  done: number;
  failed: number;
  lastError: string | null;
}

const progress: CheckProgress = { running: false, total: 0, done: 0, failed: 0, lastError: null };
const queue: Array<{ id: string; lat: number | null; lng: number | null }> = [];
const queued = new Set<string>();
const CONCURRENCY = 3;

export function checkProgress(): CheckProgress {
  return { ...progress };
}

/** Ids not yet checked (an error is retried; everything else is kept). */
export function uncheckedIds(ids: string[]): string[] {
  if (ids.length === 0) return [];
  const have = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = sqlite
      .prepare(`SELECT id FROM lot_checks WHERE status != 'error' AND id IN (${chunk.map(() => "?").join(",")})`)
      .all(...chunk) as Array<{ id: string }>;
    for (const r of rows) have.add(r.id);
  }
  return ids.filter((id) => !have.has(id));
}

/** Add homes to the queue and start working through it. Returns how many were added. */
export function enqueueChecks(homes: Array<{ id: string; lat: number | null; lng: number | null }>, lookUp = lookUpLot): number {
  const fresh = new Set(uncheckedIds(homes.map((h) => h.id)));
  let added = 0;
  for (const h of homes) {
    if (!fresh.has(h.id) || queued.has(h.id)) continue;
    queue.push(h);
    queued.add(h.id);
    added++;
  }
  if (added) {
    if (!progress.running) Object.assign(progress, { total: 0, done: 0, failed: 0, lastError: null });
    progress.total += added;
    if (!progress.running) void run(lookUp);
  }
  return added;
}

async function run(lookUp: typeof lookUpLot): Promise<void> {
  progress.running = true;
  const worker = async () => {
    for (let h = queue.shift(); h; h = queue.shift()) {
      try {
        saveCheck(h.id, await lookUp(h.lat, h.lng, undefined));
      } catch (e: any) {
        progress.failed++;
        progress.lastError = e?.message ?? String(e);
        saveCheck(h.id, { status: "error", error: progress.lastError ?? undefined });
      } finally {
        queued.delete(h.id);
        progress.done++;
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  progress.running = false;
}

/** Resolves when the queue is empty (tests). */
export async function drained(): Promise<void> {
  while (progress.running) await new Promise((r) => setTimeout(r, 10));
}
