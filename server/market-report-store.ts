// Generating community reports, keeping them, and doing it every month.
//
// A report is (scope, property class, period). Generating one renders both
// pages, writes the PDF and the two PNGs under the uploads root — so they are
// served at /uploads/reports/... like any other media, and a link to a PDF can
// go straight into an email — and records the row in market_reports.
//
// The "monthly set" is the list of reports Spencer sends every month (the
// presets table). On the second of each month, once the previous month is
// complete and the history sync has had a day to catch late closings, the
// cron generates every preset for that month that doesn't exist yet.

import path from "node:path";
import { storage } from "./storage";
import { ensureUploadsDir } from "./uploads";
import { PROPERTY_CLASSES, isValidPeriod, monthStats, shiftPeriod, type ClassFilter, type Scope } from "./market-stats";
import { CITYWIDE, periodLabel } from "./market-report";
import { buildReportData, defaultReportPeriod } from "./market-report-render";
import { renderReportToFiles } from "./render-host";
import { ensureNeighbourhoodReports } from "./neighbourhood-reports";
import { communitiesTitle, filtersKey, parseFilters, radiusTitle, type ReportFilters } from "./report-filters";

export type ScopeKind = Scope["kind"];
export const SCOPE_KINDS: readonly ScopeKind[] = ["city", "subdivision", "district", "radius", "communities"];

export interface ReportRequest {
  kind: ScopeKind;
  name: string;
  city?: string | null;
  cls: ClassFilter;
  period?: string;
  /** Custom filters (report-filters.ts); absent for a standard report. */
  filters?: ReportFilters | null;
}

export function parseReportRequest(q: Record<string, unknown>): ReportRequest | { error: string } {
  const kind = String(q.kind ?? "subdivision");
  let name = String(q.name ?? "").trim();
  const cls = String(q.cls ?? "all");
  let city = q.city ? String(q.city).trim() : null;
  const period = q.period ? String(q.period) : undefined;
  if (!(SCOPE_KINDS as readonly string[]).includes(kind)) return { error: "kind must be city, subdivision, district, radius or communities" };
  const filters = parseFilters(q.filters);
  if (filters && "error" in filters) return { error: filters.error };
  if (kind === "radius") {
    if (!filters?.radius) return { error: "pick a centre point and a radius" };
    // The title is the circle, so the same circle always files under the same name.
    name = radiusTitle(filters.radius);
    city = city || "Calgary";
  }
  if (kind === "communities") {
    if (!filters?.communities?.length) return { error: "pick at least one community" };
    // A name of the user's own ("Upper West Side") or the communities themselves.
    if (!name || name.toLowerCase() === "communities") name = communitiesTitle(filters.communities);
    name = name.slice(0, 80);
  }
  if (!name) return { error: "name is required" };
  if (kind !== "radius" && filters?.radius) return { error: "a radius report needs kind=radius" };
  if (kind !== "communities" && filters?.communities?.length) return { error: "a several-community report needs kind=communities" };
  if (cls !== "all" && !(PROPERTY_CLASSES as readonly string[]).includes(cls)) return { error: "unknown property class" };
  if (period && !isValidPeriod(period)) return { error: "period must be YYYY-MM" };
  return { kind: kind as ScopeKind, name, city, cls: cls as ClassFilter, period, filters: filters ?? null };
}

export function scopeFor(req: ReportRequest): Scope {
  return { kind: req.kind, name: req.name, city: req.city ?? undefined, filters: req.filters ?? undefined };
}

/**
 * The name a report or preset is filed under. market_reports and the presets
 * table are UNIQUE on (…, kind, name, city, cls), and SQLite can't change a
 * table constraint in place, so differently-filtered reports on the same
 * community are kept apart by a filters key on the stored name
 * ("Aspen Woods#1a2b3c4d"). toStored and listPresets strip it again.
 */
export function storedName(req: { name: string; filters?: ReportFilters | null }): string {
  const key = filtersKey(req.filters);
  return key ? `${req.name}#${key}` : req.name;
}

export function displayName(stored: string): string {
  return stored.replace(/#[0-9a-f]{8}$/, "");
}

function parseStoredFilters(json: unknown): ReportFilters | null {
  if (!json) return null;
  const f = parseFilters(String(json));
  return f && !("error" in f) ? f : null;
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export interface StoredReport {
  id: number;
  period: string;
  kind: string;
  name: string;
  city: string | null;
  cls: string;
  title: string;
  subtitle: string;
  pdfUrl: string;
  png1Url: string;
  png2Url: string;
  /** Null for reports generated before the price-band page existed. */
  png3Url: string | null;
  filters: ReportFilters | null;
  generatedAt: string;
}

export function toStored(row: Record<string, any>): StoredReport {
  // /uploads is served with a day of browser caching and a regenerated
  // report keeps its file names, so the version rides in the query string:
  // a fresh render is a fresh URL, and a link already sent still works.
  const v = `?v=${String(row.generatedAt ?? "").replace(/[^0-9]/g, "")}`;
  return {
    id: row.id,
    period: row.period,
    kind: row.kind,
    name: displayName(row.name),
    city: row.city ?? null,
    cls: row.cls,
    title: row.title,
    subtitle: row.subtitle,
    pdfUrl: `/uploads/${row.pdfPath}${v}`,
    png1Url: `/uploads/${row.png1Path}${v}`,
    png2Url: `/uploads/${row.png2Path}${v}`,
    png3Url: row.png3Path ? `/uploads/${row.png3Path}${v}` : null,
    filters: parseStoredFilters(row.filtersJson),
    generatedAt: row.generatedAt,
  };
}

/** Render one report and keep it. Overwrites an existing one for the same key. */
export async function generateReport(req: ReportRequest): Promise<StoredReport> {
  const period = req.period ?? defaultReportPeriod();
  const scope = scopeFor(req);
  const data = buildReportData(scope, req.cls, period);

  const dir = ensureUploadsDir(path.join("reports", period));
  const key = filtersKey(req.filters);
  const base = `${slug(req.name).slice(0, 60)}-${req.cls}${key ? `-${key}` : ""}`;
  const pdfPath = path.join("reports", period, `${base}.pdf`);
  const png1Path = path.join("reports", period, `${base}-1.png`);
  const png2Path = path.join("reports", period, `${base}-2.png`);
  const png3Path = path.join("reports", period, `${base}-3.png`);
  // Rendered in a worker process, written straight to the uploads root; the
  // row is only recorded once every file is on disk.
  await renderReportToFiles(data, {
    pdf: path.join(dir, `${base}.pdf`),
    png: [path.join(dir, `${base}-1.png`), path.join(dir, `${base}-2.png`), path.join(dir, `${base}-3.png`)],
  });

  const id = storage.upsertMarketReport({
    period,
    kind: req.kind,
    name: storedName(req),
    city: req.city ?? null,
    cls: req.cls,
    filtersJson: req.filters ? JSON.stringify(req.filters) : null,
    title: data.title,
    subtitle: data.subtitle,
    pdfPath,
    png1Path,
    png2Path,
    png3Path,
    statsJson: JSON.stringify(data),
  });
  return toStored(storage.getMarketReport(id)!);
}

// ---- The monthly set --------------------------------------------------------------

export interface Preset {
  id: number;
  kind: ScopeKind;
  name: string;
  city: string | null;
  cls: ClassFilter;
  filters: ReportFilters | null;
  createdAt: string;
}

export function listPresets(): Preset[] {
  return storage.listReportPresets().map((p) => ({
    id: p.id,
    kind: p.kind as ScopeKind,
    name: displayName(p.name),
    city: p.city,
    cls: p.cls as ClassFilter,
    filters: parseStoredFilters(p.filtersJson),
    createdAt: p.createdAt,
  }));
}

export function addPreset(req: ReportRequest): number {
  return storage.addReportPreset({
    kind: req.kind,
    name: storedName(req),
    city: req.city ?? null,
    cls: req.cls,
    filtersJson: req.filters ? JSON.stringify(req.filters) : null,
  });
}

// ---- Generate the monthly set -----------------------------------------------------

export interface BatchProgress {
  running: boolean;
  period: string | null;
  total: number;
  done: number;
  current: string | null;
  errors: string[];
  startedAt: string | null;
  finishedAt: string | null;
}

const batch: BatchProgress = {
  running: false,
  period: null,
  total: 0,
  done: 0,
  current: null,
  errors: [],
  startedAt: null,
  finishedAt: null,
};

export function getBatchProgress(): BatchProgress {
  return { ...batch, errors: [...batch.errors] };
}

/**
 * Every preset for a period. `onlyMissing` skips ones already generated for
 * that period, which is what the cron wants; the button regenerates all.
 */
export async function generateAllPresets(period: string, onlyMissing = false): Promise<BatchProgress> {
  if (batch.running) return getBatchProgress();
  const presets = listPresets();
  const existing = new Set(
    storage.listMarketReports(period).map((r) => `${r.kind}|${r.name}|${r.city ?? ""}|${r.cls}`),
  );
  const todo = onlyMissing ? presets.filter((p) => !existing.has(`${p.kind}|${storedName(p)}|${p.city ?? ""}|${p.cls}`)) : presets;

  Object.assign(batch, {
    running: true,
    period,
    total: todo.length,
    done: 0,
    current: null,
    errors: [],
    startedAt: new Date().toISOString(),
    finishedAt: null,
  });
  try {
    for (const p of todo) {
      batch.current = `${p.name} · ${p.cls}`;
      try {
        await generateReport({ kind: p.kind as ScopeKind, name: p.name, city: p.city, cls: p.cls as ClassFilter, period, filters: p.filters });
      } catch (e: any) {
        batch.errors.push(`${p.name} ${p.cls}: ${String(e?.message ?? e).slice(0, 200)}`);
      }
      batch.done++;
    }
  } finally {
    batch.running = false;
    batch.current = null;
    batch.finishedAt = new Date().toISOString();
  }
  if (todo.length > 0) console.log(`[market-reports] ${period}: generated ${todo.length - batch.errors.length}/${todo.length}`);
  return getBatchProgress();
}

// ---- The citywide figures behind the Market at a Glance graphic --------------------

/**
 * Fill the market_stats row set for a period — and its two comparison months —
 * from the sold history. Median sold price per property class goes in the
 * price slot; citywide sales, month-end inventory and average days on market
 * on the "all" row. Only figures the data actually produces are written, so a
 * month with no sold history yet is left as it was, and reported as skipped.
 */
export function autofillMarketFigures(period: string): { filled: number; skipped: string[] } {
  const calgary: Scope = { kind: "city", name: "Calgary" };
  const periods = [period, shiftPeriod(period, -1), shiftPeriod(period, -12)];
  let filled = 0;
  const skipped: string[] = [];
  for (const p of periods) {
    const entries: Array<{ propertyType: string; benchmarkPrice?: number | null; sales?: number | null; activeListings?: number | null; avgDom?: number | null }> = [];
    let any = false;
    for (const cls of PROPERTY_CLASSES) {
      const m = monthStats(calgary, cls, p);
      if (m.medianSoldPrice != null) {
        entries.push({ propertyType: cls, benchmarkPrice: m.medianSoldPrice });
        filled++;
        any = true;
      }
    }
    const all = monthStats(calgary, "all", p);
    if (all.sales > 0 || all.activeListings != null || all.avgDom != null) {
      entries.push({
        propertyType: CITYWIDE,
        sales: all.sales > 0 ? all.sales : undefined,
        activeListings: all.activeListings ?? undefined,
        avgDom: all.avgDom ?? undefined,
      });
      filled += (all.sales > 0 ? 1 : 0) + (all.activeListings != null ? 1 : 0) + (all.avgDom != null ? 1 : 0);
      any = true;
    }
    if (entries.length) storage.upsertMarketStats(p, entries);
    if (!any) skipped.push(periodLabel(p));
  }
  return { filled, skipped };
}

// ---- Monthly cron -----------------------------------------------------------------

let timer: NodeJS.Timeout | null = null;

function mountainDayOfMonth(now = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Edmonton", day: "numeric" }).format(now));
}

/**
 * From the 2nd of the month, make sure last month's set exists. Hourly check,
 * cheap when there is nothing to do; idempotent because it only fills gaps.
 */
let monthlyRunning = false;

export async function ensureMonthlyReports(now = new Date()): Promise<void> {
  if (mountainDayOfMonth(now) < 2) return;
  if (storage.mlsHistorySummary().sold === 0) return; // nothing to report from yet
  // A full neighbourhood fill can outlast the hourly tick; never overlap.
  if (monthlyRunning) return;
  monthlyRunning = true;
  try {
    const period = defaultReportPeriod(now);
    if (storage.listReportPresets().length > 0) {
      // The citywide figures first, so the Market at a Glance graphic is ready
      // for the newsletter without anyone typing them in.
      try {
        autofillMarketFigures(period);
      } catch (e) {
        console.error("[market-reports] autofill failed:", e);
      }
      await generateAllPresets(period, true);
    }
    // Then a report for every neighbourhood page that still lacks one, for
    // the page-1 teaser + "email me the full report" lead magnet.
    await ensureNeighbourhoodReports(period);
  } finally {
    monthlyRunning = false;
  }
}

export function startMarketReportCron() {
  if (timer) return;
  setTimeout(() => {
    ensureMonthlyReports().catch((e) => console.error("[market-reports] uncaught:", e));
  }, 5 * 60 * 1000); // after the first history sync has had a chance to run
  timer = setInterval(() => {
    ensureMonthlyReports().catch((e) => console.error("[market-reports] uncaught:", e));
  }, 60 * 60 * 1000);
  console.log("[market-reports] monthly set scheduled (from the 2nd, hourly check)");
}
