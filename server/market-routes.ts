// Admin API for the monthly market report.
//
// Behind requireAuth throughout. The rendered graphic is not secret — it goes
// to several hundred clients — but the half-finished draft with gaps in it is,
// and so is the ability to change the figures.

import type { Express, Request, Response, NextFunction } from "express";
import { storage } from "./storage";
import {
  CITYWIDE,
  PROPERTY_TYPES,
  buildReport,
  isValidPeriod,
  periodLabel,
  previousMonth,
  renderInfographic,
  sameMonthLastYear,
} from "./market-report";
import { findSubjects, generateCma, subjectSchema } from "./cma";
import { insightsFor } from "./report-insights";
import { CLASS_LABEL, PROPERTY_CLASSES, listScopes, matchSummary, matchedHomes, series, type ClassFilter } from "./market-stats";
import { FEATURES, GARAGE_LABEL, describeFilters, withoutMap } from "./report-filters";
import { checkProgress, enqueueChecks } from "./lot-checks";
import { findPlaces } from "./report-places";
import { askReadiness, interpretCriteria } from "./report-ask";
import { buildReportData, defaultReportPeriod } from "./market-report-render";
import { renderPageToPng } from "./render-host";
import {
  SCOPE_KINDS,
  addPreset,
  autofillMarketFigures,
  generateAllPresets,
  generateReport,
  getBatchProgress,
  listPresets,
  parseReportRequest,
  scopeFor,
  toStored,
  type ScopeKind,
} from "./market-report-store";

type Middleware = (req: Request, res: Response, next: NextFunction) => void;

/** Current month as YYYY-MM in Mountain time, which is the market being reported on. */
function currentPeriod(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Edmonton",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")!.value;
  const m = parts.find((p) => p.type === "month")!.value;
  return `${y}-${m}`;
}

/** Accepts a number, a numeric string, "$766,300", or blank for "leave alone". */
function num(v: unknown): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

export function registerMarketRoutes(app: Express, deps: { requireAuth: Middleware }) {
  const { requireAuth } = deps;

  // ---- Computed statistics (from the feed) ----------------------------------
  // Registered ahead of /:period so "scopes" and "series" are not read as
  // month names.

  /** Cities and subdivisions that have sales in the history table. */
  app.get("/api/admin/market/scopes", requireAuth, (_req, res) => {
    res.json(listScopes());
  });

  /**
   * Monthly series for one scope and property class.
   *
   *   ?kind=subdivision&name=Springbank%20Hill&cls=detached&months=13
   *   ?kind=city&name=Calgary&cls=all&months=25
   */
  app.get("/api/admin/market/series", requireAuth, (req, res) => {
    const kind = String(req.query.kind ?? "city");
    const name = String(req.query.name ?? "").trim();
    const cls = String(req.query.cls ?? "all");
    const months = Math.max(1, Math.min(121, Number(req.query.months ?? 13) || 13));
    const city = req.query.city ? String(req.query.city).trim() : undefined;
    const end = req.query.end ? String(req.query.end) : undefined;

    if (!(SCOPE_KINDS as readonly string[]).includes(kind) || kind === "radius" || kind === "communities") return res.status(400).json({ message: "kind must be city, subdivision or district" });
    if (!name) return res.status(400).json({ message: "name is required" });
    if (cls !== "all" && !(PROPERTY_CLASSES as readonly string[]).includes(cls)) {
      return res.status(400).json({ message: `cls must be one of ${[...PROPERTY_CLASSES, "all"].join(", ")}` });
    }
    if (end && !isValidPeriod(end)) return res.status(400).json({ message: "end must be YYYY-MM" });

    const scope = { kind: kind as ScopeKind, name, city };
    res.json({
      scope,
      cls,
      label: CLASS_LABEL[cls as ClassFilter],
      months: series(scope, cls as ClassFilter, months, end),
    });
  });

  // ---- Community reports ------------------------------------------------------

  /** What the custom-filter panel offers: feature checkboxes and garage sizes. */
  app.get("/api/admin/market/reports/filter-options", requireAuth, (_req, res) => {
    res.json({
      features: FEATURES.map((f) => ({ key: f.key, label: f.label, source: f.source ?? "mls" })),
      garage: Object.entries(GARAGE_LABEL).map(([min, label]) => ({ min: Number(min), label })),
    });
  });

  /**
   * Plain words → a filled-in form. Nothing is generated: the draft goes
   * back to the page for Spencer to check and adjust.
   */
  app.post("/api/admin/market/reports/interpret", requireAuth, async (req, res) => {
    const ready = askReadiness();
    if (!ready.ok) return res.status(503).json({ message: ready.reason });
    const text = String(req.body?.text ?? "");
    if (!text.trim()) return res.status(400).json({ message: "Describe the homes first." });
    try {
      res.json({ draft: await interpretCriteria(text) });
    } catch (e: any) {
      res.status(502).json({ message: e?.message ?? "Couldn't read that description." });
    }
  });

  app.get("/api/admin/market/cma/subjects", requireAuth, (req, res) => {
    res.set("Cache-Control", "no-store").json(findSubjects(String(req.query.q ?? "")));
  });

  app.post("/api/admin/market/cma", requireAuth, (req, res) => {
    const parsed = parseReportRequest(req.body ?? {});
    if ("error" in parsed) return res.status(400).json({ message: parsed.error });
    const subject = subjectSchema.safeParse(req.body?.subject);
    if (!subject.success) return res.status(400).json({ message: "Check the address, above-grade area, beds, year and comparable size limits." });
    res.set("Cache-Control", "no-store").json(generateCma(scopeFor(parsed), parsed.cls, subject.data));
  });

  /** Addresses (and communities) with coordinates, for a radius report's centre. */
  app.get("/api/admin/market/places", requireAuth, (req, res) => {
    res.json({ places: findPlaces(String(req.query.q ?? "")) });
  });

  /**
   * How many sales a scope and its filters cover over the rolling twelve-month window, before anything is rendered — so a report isn't built
   * on three sales, and a feature filter on a scope whose details never
   * synced says so.
   */
  app.get("/api/admin/market/reports/match", requireAuth, (req, res) => {
    const parsed = parseReportRequest(req.query as Record<string, unknown>);
    if ("error" in parsed) return res.status(400).json({ message: parsed.error });
    res.json({
      ...matchSummary(scopeFor(parsed), parsed.cls),
      title: parsed.name,
      filterLine: describeFilters(parsed.filters).join(" · ") || null,
    });
  });

  /** The homes a report counts, to check one by one and leave out the wrong ones. */
  app.get("/api/admin/market/reports/homes", requireAuth, (req, res) => {
    const parsed = parseReportRequest(req.query as Record<string, unknown>);
    if ("error" in parsed) return res.status(400).json({ message: parsed.error });
    const close = req.query.close === "1" || req.query.close === "true";
    const mls = typeof req.query.mls === "string" ? req.query.mls.trim().toUpperCase() : undefined;
    if (mls !== undefined && !/^[A-Z0-9]{3,24}$/.test(mls)) {
      return res.status(400).json({ message: "Enter a valid MLS number." });
    }
    res.json(matchedHomes(scopeFor(parsed), parsed.cls, undefined, undefined, undefined, { close, mls }));
  });

  /**
   * Check the homes of a report on the City of Calgary map (lot-checks.ts):
   * every home that passes the other filters, so the map filters can then
   * pick from them. Runs in the background; GET reports progress.
   */
  app.post("/api/admin/market/reports/map-check", requireAuth, (req, res) => {
    const parsed = parseReportRequest(req.body ?? {});
    if ("error" in parsed) return res.status(400).json({ message: parsed.error });
    const loose = { ...scopeFor(parsed), filters: withoutMap(parsed.filters) };
    const { homes } = matchedHomes(loose, parsed.cls);
    const queued = enqueueChecks(homes.map((h) => ({ id: h.id, lat: h.lat, lng: h.lng })));
    res.json({ queued, homes: homes.length, progress: checkProgress() });
  });

  /** What the report's sales say about value: feature premiums, pace, the size sweet spot. Free: arithmetic only. */
  app.get("/api/admin/market/reports/insights", requireAuth, (req, res) => {
    const parsed = parseReportRequest(req.query as Record<string, unknown>);
    if ("error" in parsed) return res.status(400).json({ message: parsed.error });
    const months = req.query.months === "24" ? 24 : 12;
    res.json({ months, ...insightsFor(scopeFor(parsed), parsed.cls, months) });
  });

  app.get("/api/admin/market/reports/map-check", requireAuth, (_req, res) => {
    res.json(checkProgress());
  });

  /** The monthly set. */
  app.get("/api/admin/market/reports/presets", requireAuth, (_req, res) => {
    res.json({ presets: listPresets() });
  });

  app.post("/api/admin/market/reports/presets", requireAuth, (req, res) => {
    const parsed = parseReportRequest(req.body ?? {});
    if ("error" in parsed) return res.status(400).json({ message: parsed.error });
    addPreset(parsed);
    res.json({ ok: true, presets: listPresets() });
  });

  app.delete("/api/admin/market/reports/presets/:id", requireAuth, (req, res) => {
    const id = Number((req.params as any).id);
    if (!id) return res.status(400).json({ message: "invalid id" });
    storage.deleteReportPreset(id);
    res.json({ ok: true, presets: listPresets() });
  });

  /** Generated reports, newest period first, optionally for one period. */
  app.get("/api/admin/market/reports", requireAuth, (req, res) => {
    const period = req.query.period ? String(req.query.period) : undefined;
    if (period && !isValidPeriod(period)) return res.status(400).json({ message: "period must be YYYY-MM" });
    res.json({
      reports: storage.listMarketReports(period).map(toStored),
      defaultPeriod: defaultReportPeriod(),
      batch: getBatchProgress(),
    });
  });

  /**
   * One page as PNG, rendered on the fly and not kept — the admin preview.
   * Served as an image so the page can show it with an authenticated fetch.
   */
  app.get("/api/admin/market/reports/preview", requireAuth, async (req, res) => {
    const parsed = parseReportRequest(req.query as Record<string, unknown>);
    if ("error" in parsed) return res.status(400).json({ message: parsed.error });
    const page = Number(req.query.page) === 3 ? 3 : Number(req.query.page) === 2 ? 2 : 1;
    try {
      const data = buildReportData(scopeFor(parsed), parsed.cls, parsed.period ?? defaultReportPeriod());
      res.type("png").send(await renderPageToPng(data, page, 1.5));
    } catch (e: any) {
      res.status(500).json({ message: e?.message ?? "Render failed" });
    }
  });

  /** Render, save, and record one report. */
  app.post("/api/admin/market/reports/generate", requireAuth, async (req, res) => {
    const parsed = parseReportRequest(req.body ?? {});
    if ("error" in parsed) return res.status(400).json({ message: parsed.error });
    try {
      res.json({ ok: true, report: await generateReport(parsed) });
    } catch (e: any) {
      res.status(500).json({ message: e?.message ?? "Generate failed" });
    }
  });

  /** Every preset for a period, in the background; poll GET /reports for progress. */
  app.post("/api/admin/market/reports/generate-all", requireAuth, (req, res) => {
    const period = req.body?.period ? String(req.body.period) : defaultReportPeriod();
    if (!isValidPeriod(period)) return res.status(400).json({ message: "period must be YYYY-MM" });
    if (getBatchProgress().running) return res.status(409).json({ message: "A batch is already running." });
    if (storage.listReportPresets().length === 0) return res.status(400).json({ message: "The monthly set is empty." });
    generateAllPresets(period, false).catch((e) => console.error("[market-reports] batch failed:", e));
    res.json({ ok: true, message: "Generating" });
  });

  /**
   * Fill a period's citywide figures (and its two comparison months) from the
   * sold history. Figures the data can't produce are left untouched.
   */
  app.post("/api/admin/market/:period/autofill", requireAuth, (req, res) => {
    const period = String((req.params as any).period ?? "");
    if (!isValidPeriod(period)) return res.status(400).json({ message: "Period must be YYYY-MM" });
    const r = autofillMarketFigures(period);
    res.json({ ok: true, ...r, report: buildReport(period) });
  });

  /** The assembled report for a period, with its comparison months. */
  app.get("/api/admin/market/:period", requireAuth, (req, res) => {
    const period = String((req.params as any).period ?? "");
    if (!isValidPeriod(period)) return res.status(400).json({ message: "Period must be YYYY-MM" });

    const report = buildReport(period);
    // The raw stored figures too, so the form can be populated for all three
    // months without a second round trip — entering last year's numbers is
    // part of setting this up, not an edge case.
    const periods = [period, previousMonth(period), sameMonthLastYear(period)];
    res.json({
      report,
      commentary: storage.getMarketCommentaryFull(period) ?? { headline: null, body: null },
      figures: storage.listMarketStats(periods),
      periods: {
        present: { key: period, label: periodLabel(period) },
        lastMonth: { key: previousMonth(period), label: periodLabel(previousMonth(period)) },
        lastYear: { key: sameMonthLastYear(period), label: periodLabel(sameMonthLastYear(period)) },
      },
      propertyTypes: PROPERTY_TYPES,
      citywideKey: CITYWIDE,
    });
  });

  /** Which periods have figures, plus a sensible default to open on. */
  app.get("/api/admin/market", requireAuth, (_req, res) => {
    res.json({ periods: storage.listMarketPeriods(), current: currentPeriod() });
  });

  /**
   * Save figures for one period.
   *
   * Merging, not replacing — see upsertMarketStats. A field omitted entirely is
   * left as it was; a field sent as null or "" is cleared.
   */
  app.put("/api/admin/market/:period", requireAuth, (req, res) => {
    const period = String((req.params as any).period ?? "");
    if (!isValidPeriod(period)) return res.status(400).json({ message: "Period must be YYYY-MM" });

    const entries = Array.isArray(req.body?.figures) ? req.body.figures : [];
    const valid = [...PROPERTY_TYPES, CITYWIDE] as string[];
    const clean: Array<Record<string, any>> = [];
    for (const e of entries) {
      const t = String(e?.propertyType ?? "");
      if (!valid.includes(t)) {
        return res.status(400).json({ message: `Unknown property type: ${t}` });
      }
      clean.push({
        propertyType: t,
        benchmarkPrice: num(e.benchmarkPrice),
        sales: num(e.sales),
        activeListings: num(e.activeListings),
        avgDom: num(e.avgDom),
      });
    }
    // A cleared field has to be written explicitly, because the upsert coalesces.
    for (const e of clean) {
      for (const [field, column] of [
        ["benchmarkPrice", "benchmarkPrice"],
        ["sales", "sales"],
        ["activeListings", "activeListings"],
        ["avgDom", "avgDom"],
      ] as const) {
        if (e[field] === null) {
          try {
            storage.clearMarketStat(period, e.propertyType, column);
          } catch {
            /* nothing stored for that type yet — nothing to clear */
          }
        }
      }
    }
    storage.upsertMarketStats(period, clean as any);

    if (req.body?.commentary !== undefined || req.body?.headline !== undefined) {
      storage.setMarketCommentary(
        period,
        req.body?.headline != null ? String(req.body.headline).slice(0, 300) : null,
        req.body?.commentary != null ? String(req.body.commentary).slice(0, 6000) : null,
      );
    }
    res.json({ ok: true, report: buildReport(period) });
  });

  /**
   * The graphic on its own.
   *
   * `format=html` returns a full standalone document for the admin preview
   * iframe; the default returns the fragment that gets embedded in the
   * newsletter, so the preview shows exactly what will be sent.
   */
  app.get("/api/admin/market/:period/infographic", requireAuth, (req, res) => {
    const period = String((req.params as any).period ?? "");
    if (!isValidPeriod(period)) return res.status(400).json({ message: "Period must be YYYY-MM" });

    const fragment = renderInfographic(buildReport(period));
    if (req.query.format === "html") {
      res.type("html").send(
        `<!doctype html><html><head><meta charset="utf-8">` +
          `<meta name="viewport" content="width=device-width,initial-scale=1">` +
          `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@400;600&family=Montserrat:wght@400;600;700&display=swap">` +
          `</head><body style="margin:0;padding:16px;background-color:#F4F4F4;">${fragment}</body></html>`,
      );
      return;
    }
    res.json({ html: fragment });
  });
}
