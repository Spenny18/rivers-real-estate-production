// Search demand for the AI Visibility questions (/admin/ai-visibility).
//
// AI assistants publish no question volumes, so demand is read from Google:
//   1. Search Console: impressions/clicks over the last 90 days for the site's
//      own queries that match the question's keyword. Free, but only covers
//      searches where the site already appears.
//   2. Google search volume: average monthly searches for the keyword from
//      Google Ads data via DataForSEO's Keywords Data API (the same
//      DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD as the Google AI engines).
//      One live task covers up to 1,000 keywords for about US$0.09, and each
//      keyword's volume is cached for 30 days, so a lookup only pays for
//      keywords that are new or stale. AI_VIS_VOLUME_LOCATION (default
//      "Calgary,Alberta,Canada") sets the area.
//
// Each question has one keyword: the short Google search a person would type
// for the same need. Claude picks it (AI_VIS_EXTRACT_MODEL, low effort) and
// Spencer can edit it; without ANTHROPIC_API_KEY a word-stripping fallback is
// used.

import Anthropic from "@anthropic-ai/sdk";
import { sqlite } from "./storage";
// Creates ai_vis_prompts (and its keyword column) before anything here reads it.
import "./ai-visibility";

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS ai_vis_keyword_volume (
    keyword TEXT NOT NULL,
    location TEXT NOT NULL,
    volume INTEGER,                  -- null: Google has no figure (too few searches)
    cpc REAL,
    competition TEXT,
    monthly TEXT NOT NULL DEFAULT '[]',
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (keyword, location)
  );
`);

export const VOLUME_TTL_DAYS = 30;
export const VOLUME_TASK_COST = 0.09;

export function volumeLocation(): string {
  return process.env.AI_VIS_VOLUME_LOCATION?.trim() || "Calgary,Alberta,Canada";
}

export function volumeConfigured(): boolean {
  return Boolean(process.env.DATAFORSEO_LOGIN && process.env.DATAFORSEO_PASSWORD);
}

// ---------------------------------------------------------------------------
// Keywords
// ---------------------------------------------------------------------------

/** Lowercase words only, at most 10 words / 80 characters (Google Ads' limits). */
export function normKeyword(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9$ ]+/g, " ")
    .replace(/\$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .slice(0, 10)
    .join(" ")
    .slice(0, 80)
    .trim();
}

const FILLER = new Set(
  (
    "a an the is are was were be do does did i im me my we our you your it its this that these those " +
    "who what which when where why how should would could can will to of in on at for from with about " +
    "right now currently like there any some much many get go"
  ).split(" "),
);

/** Fallback keyword when Claude isn't available: the question minus filler words. */
export function fallbackKeyword(question: string): string {
  return normKeyword(
    normKeyword(question)
      .split(" ")
      .filter((w) => !FILLER.has(w))
      .slice(0, 6)
      .join(" "),
  );
}

const KEYWORD_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["keywords"],
  properties: {
    keywords: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "keyword"],
        properties: { id: { type: "integer" }, keyword: { type: "string" } },
      },
    },
  },
} as const;

/** Claude's keyword for each question, by prompt id. Falls back per question. */
export async function pickKeywords(prompts: { id: number; text: string }[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!prompts.length) return out;
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) {
    try {
      const model = process.env.AI_VIS_EXTRACT_MODEL?.trim() || "claude-opus-5-5";
      const msg: any = await new Anthropic().beta.messages.create({
        model,
        max_tokens: 4000,
        ...(model === "claude-opus-5-5"
          ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
          : {}),
        output_config: { effort: "low", format: { type: "json_schema", schema: KEYWORD_SCHEMA as any } },
        system:
          "For each question someone might ask an AI assistant, give the Google search a person in Calgary would most commonly type " +
          "for the same need: 2 to 5 lowercase words, no punctuation, singular where natural, and include \"calgary\" when the need is local " +
          '(e.g. "Who is the best luxury realtor in Calgary?" → "luxury realtor calgary"; ' +
          '"How long do luxury homes take to sell in Calgary?" → "calgary luxury home days on market"). ' +
          "Prefer the common head term over a rare exact phrasing, because the keyword is used to look up monthly search volume.",
        messages: [{ role: "user", content: prompts.map((p) => `${p.id}: ${p.text}`).join("\n") }],
      } as any);
      const text = (msg.content as any[]).filter((b) => b.type === "text").map((b) => b.text).join("");
      for (const k of JSON.parse(text)?.keywords ?? []) {
        const kw = normKeyword(String(k?.keyword ?? ""));
        if (kw && prompts.some((p) => p.id === k.id)) out.set(k.id, kw);
      }
    } catch (err: any) {
      console.error("[ai-vis-demand] keyword pick failed:", err?.message ?? err);
    }
  }
  for (const p of prompts) if (!out.has(p.id)) out.set(p.id, fallbackKeyword(p.text));
  return out;
}

export function setKeyword(promptId: number, keyword: string): string {
  const kw = normKeyword(keyword);
  sqlite.prepare("UPDATE ai_vis_prompts SET keyword = ? WHERE id = ?").run(kw || null, promptId);
  return kw;
}

function promptRows(): { id: number; text: string; keyword: string | null }[] {
  return sqlite.prepare("SELECT id, text, keyword FROM ai_vis_prompts ORDER BY id").all() as any[];
}

/** Give every question without a keyword one. */
export async function fillMissingKeywords(): Promise<number> {
  const missing = promptRows().filter((p) => !p.keyword);
  if (!missing.length) return 0;
  const picked = await pickKeywords(missing);
  for (const p of missing) {
    // Don't overwrite one Spencer set while Claude was thinking.
    sqlite.prepare("UPDATE ai_vis_prompts SET keyword = ? WHERE id = ? AND keyword IS NULL").run(picked.get(p.id) || null, p.id);
  }
  return missing.length;
}

// ---------------------------------------------------------------------------
// Search Console demand
// ---------------------------------------------------------------------------

export interface GscQueryTotal {
  query: string;
  impressions: number;
  clicks: number;
}

/** Sum the per-page Search Console rows into per-query totals. */
export function gscQueryTotals(byPath: Map<string, { query: string; impressions: number; clicks: number }[]> | undefined): GscQueryTotal[] {
  const m = new Map<string, GscQueryTotal>();
  for (const rows of Array.from(byPath?.values() ?? [])) {
    for (const r of rows) {
      const q = m.get(r.query) ?? { query: r.query, impressions: 0, clicks: 0 };
      q.impressions += r.impressions;
      q.clicks += r.clicks;
      m.set(r.query, q);
    }
  }
  return Array.from(m.values());
}

/** Words that say where, not what: a query without them is still about the same thing. */
const PLACE = new Set(["calgary", "yyc", "ab", "alberta", "canada", "near", "me"]);
const SAME = new Map<string, string>([
  ["agent", "realtor"],
  ["realtors", "realtor"],
  ["homes", "home"],
  ["houses", "house"],
  ["condos", "condo"],
  ["neighbourhoods", "neighbourhood"],
  ["neighborhoods", "neighbourhood"],
  ["neighborhood", "neighbourhood"],
  ["communities", "community"],
  ["listings", "listing"],
  ["selling", "sell"],
  ["buying", "buy"],
]);

function topicWords(s: string): string[] {
  const out = new Set<string>();
  for (let w of normKeyword(s).split(" ")) {
    if (!w || FILLER.has(w) || PLACE.has(w)) continue;
    w = SAME.get(w) ?? (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
    w = SAME.get(w) ?? w;
    out.add(w);
  }
  return Array.from(out);
}

/**
 * A query matches when it has every topic word of the keyword, or all but
 * one when the keyword has three or more. Place words are ignored: the site's
 * own queries are Calgary searches either way.
 */
export function queryMatches(keyword: string, query: string): boolean {
  const kw = topicWords(keyword);
  if (!kw.length) return false;
  const q = new Set(topicWords(query));
  const hits = kw.filter((w) => q.has(w)).length;
  return hits >= (kw.length >= 3 ? kw.length - 1 : kw.length);
}

export type DemandLevel = "high" | "medium" | "low" | "none";

export function gscLevel(impressions: number): DemandLevel {
  if (impressions >= 500) return "high";
  if (impressions >= 50) return "medium";
  if (impressions > 0) return "low";
  return "none";
}

export interface GscDemand {
  impressions: number;
  clicks: number;
  level: DemandLevel;
  queries: GscQueryTotal[];
}

export function gscDemand(keyword: string, totals: GscQueryTotal[]): GscDemand {
  const matched = totals.filter((t) => queryMatches(keyword, t.query)).sort((a, b) => b.impressions - a.impressions);
  const impressions = matched.reduce((s, t) => s + t.impressions, 0);
  return {
    impressions,
    clicks: matched.reduce((s, t) => s + t.clicks, 0),
    level: gscLevel(impressions),
    queries: matched.slice(0, 5),
  };
}

// ---------------------------------------------------------------------------
// Google search volume (DataForSEO, cached)
// ---------------------------------------------------------------------------

export interface Volume {
  keyword: string;
  volume: number | null;
  cpc: number | null;
  competition: string | null;
  monthly: { year: number; month: number; volume: number | null }[];
  fetchedAt: string;
}

function rowToVolume(r: any): Volume {
  let monthly: Volume["monthly"] = [];
  try {
    monthly = JSON.parse(r.monthly);
  } catch {
    monthly = [];
  }
  return { keyword: r.keyword, volume: r.volume ?? null, cpc: r.cpc ?? null, competition: r.competition ?? null, monthly, fetchedAt: r.fetched_at };
}

export function cachedVolumes(location = volumeLocation()): Map<string, Volume> {
  const rows = sqlite.prepare("SELECT * FROM ai_vis_keyword_volume WHERE location = ?").all(location) as any[];
  return new Map(rows.map((r) => [r.keyword, rowToVolume(r)]));
}

/** Keywords with no cached volume, or one older than the TTL. */
export function keywordsToLookUp(keywords: string[], cache: Map<string, Volume>, now = Date.now()): string[] {
  const stale = now - VOLUME_TTL_DAYS * 86_400_000;
  return Array.from(new Set(keywords.filter(Boolean))).filter((k) => {
    const c = cache.get(k);
    return !c || Date.parse(c.fetchedAt) < stale;
  });
}

/** Parse a DataForSEO search_volume response into one Volume per keyword asked. */
export function parseVolumeResponse(data: any, asked: string[], fetchedAt: string): Volume[] {
  if (data?.status_code !== 20000) throw new Error(`DataForSEO: ${data?.status_message ?? "request failed"}`);
  const t = data?.tasks?.[0];
  if (t?.status_code !== 20000) throw new Error(`DataForSEO: ${t?.status_message ?? "task failed"}`);
  const byKw = new Map<string, any>();
  for (const r of t?.result ?? []) if (r?.keyword) byKw.set(normKeyword(String(r.keyword)), r);
  return asked.map((k) => {
    const r = byKw.get(k);
    return {
      keyword: k,
      volume: typeof r?.search_volume === "number" ? r.search_volume : null,
      cpc: typeof r?.cpc === "number" ? r.cpc : null,
      competition: typeof r?.competition === "string" ? r.competition : null,
      monthly: (Array.isArray(r?.monthly_searches) ? r.monthly_searches : [])
        .map((m: any) => ({ year: Number(m?.year), month: Number(m?.month), volume: typeof m?.search_volume === "number" ? m.search_volume : null }))
        .filter((m: any) => m.year && m.month),
      fetchedAt,
    };
  });
}

async function fetchVolumes(keywords: string[], location: string): Promise<Volume[]> {
  const base = (process.env.DATAFORSEO_BASE_URL || "https://api.dataforseo.com").replace(/\/+$/, "");
  const auth = Buffer.from(`${process.env.DATAFORSEO_LOGIN}:${process.env.DATAFORSEO_PASSWORD}`).toString("base64");
  const res = await fetch(`${base}/v3/keywords_data/google_ads/search_volume/live`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Basic ${auth}` },
    body: JSON.stringify([{ keywords, location_name: location, language_code: "en" }]),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`DataForSEO ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return parseVolumeResponse(await res.json(), keywords, new Date().toISOString());
}

let refreshing = false;
export function demandRefreshing(): boolean {
  return refreshing;
}

/**
 * Fill missing keywords, then look up Google volume for keywords that are new
 * or older than 30 days, in one DataForSEO task. Cached keywords cost nothing.
 */
export async function refreshDemand(): Promise<{ keywordsPicked: number; looked: number; cost: number }> {
  if (refreshing) throw new Error("Already looking up search demand");
  refreshing = true;
  try {
    const keywordsPicked = await fillMissingKeywords();
    if (!volumeConfigured()) return { keywordsPicked, looked: 0, cost: 0 };
    const location = volumeLocation();
    const todo = keywordsToLookUp(
      promptRows().map((p) => p.keyword ?? ""),
      cachedVolumes(location),
    ).slice(0, 1000);
    if (!todo.length) return { keywordsPicked, looked: 0, cost: 0 };
    const vols = await fetchVolumes(todo, location);
    const up = sqlite.prepare(
      `INSERT INTO ai_vis_keyword_volume (keyword, location, volume, cpc, competition, monthly, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(keyword, location) DO UPDATE SET volume = excluded.volume, cpc = excluded.cpc,
         competition = excluded.competition, monthly = excluded.monthly, fetched_at = excluded.fetched_at`,
    );
    for (const v of vols) up.run(v.keyword, location, v.volume, v.cpc, v.competition, JSON.stringify(v.monthly), v.fetchedAt);
    return { keywordsPicked, looked: todo.length, cost: VOLUME_TASK_COST };
  } finally {
    refreshing = false;
  }
}

// ---------------------------------------------------------------------------
// Per-question demand for the report
// ---------------------------------------------------------------------------

export interface PromptDemand {
  promptId: number;
  /** The saved keyword, or the word-stripped question until one is picked. */
  keyword: string;
  keywordPicked: boolean;
  google: Volume | null;
  gsc: GscDemand | null;
}

export function demandReport(gscTotals: GscQueryTotal[] | null) {
  const location = volumeLocation();
  const cache = cachedVolumes(location);
  const items: PromptDemand[] = promptRows().map((p) => {
    const keyword = p.keyword || fallbackKeyword(p.text);
    return {
      promptId: p.id,
      keyword,
      keywordPicked: Boolean(p.keyword),
      google: p.keyword ? cache.get(p.keyword) ?? null : null,
      gsc: gscTotals ? gscDemand(keyword, gscTotals) : null,
    };
  });
  const pending = keywordsToLookUp(promptRows().map((p) => p.keyword ?? ""), cache).length + promptRows().filter((p) => !p.keyword).length;
  return {
    volumeConfigured: volumeConfigured(),
    location,
    gscAvailable: gscTotals !== null,
    refreshing,
    /** Keywords a lookup would pay for (new, edited or older than 30 days). */
    pending,
    lookupCost: VOLUME_TASK_COST,
    items,
  };
}
