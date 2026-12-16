import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-vis-demand-"));
process.env.DB_PATH = path.join(dir, "test.db");
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_AUTH_TOKEN;
delete process.env.DATAFORSEO_LOGIN;
delete process.env.DATAFORSEO_PASSWORD;

const vis = await import("../server/ai-visibility");
const d = await import("../server/ai-vis-demand");
const { sqlite } = await import("../server/storage");

test("keywords are lowercase words within Google Ads' limits", () => {
  assert.equal(d.normKeyword("  Best LUXURY Realtor, Calgary's! "), "best luxury realtor calgarys");
  assert.equal(d.normKeyword("$2M+ homes"), "2m homes");
  assert.equal(d.normKeyword(Array(15).fill("word").join(" ")).split(" ").length, 10);
});

test("fallback keyword drops filler words", () => {
  assert.equal(d.fallbackKeyword("Who is the best luxury realtor in Calgary?"), "best luxury realtor calgary");
  assert.equal(d.fallbackKeyword("What is the Calgary luxury real estate market like right now?"), "calgary luxury real estate market");
});

test("Search Console queries match on topic words, ignoring place words and plurals", () => {
  assert.ok(d.queryMatches("luxury realtor calgary", "luxury realtors"));
  assert.ok(d.queryMatches("luxury realtor calgary", "calgary luxury real estate agent"));
  assert.ok(!d.queryMatches("luxury realtor calgary", "calgary realtor"));
  // Three or more topic words: one may be missing.
  assert.ok(d.queryMatches("best luxury realtor calgary", "luxury realtor yyc"));
  assert.ok(!d.queryMatches("calgary", "calgary homes"), "a place-only keyword matches nothing");
});

test("Search Console demand sums matching queries and rates them", () => {
  const totals = d.gscQueryTotals(
    new Map([
      ["/a", [{ query: "luxury realtor calgary", impressions: 400, clicks: 10 }, { query: "condo for rent", impressions: 900, clicks: 1 }]],
      ["/b", [{ query: "luxury realtor calgary", impressions: 50, clicks: 2 }, { query: "calgary luxury realtors", impressions: 80, clicks: 3 }]],
    ]),
  );
  const g = d.gscDemand("luxury realtor calgary", totals);
  assert.equal(g.impressions, 530);
  assert.equal(g.clicks, 15);
  assert.equal(g.level, "high");
  assert.deepEqual(g.queries.map((q) => q.query), ["luxury realtor calgary", "calgary luxury realtors"]);
  assert.equal(d.gscDemand("acreage for sale", totals).level, "none");
  assert.equal(d.gscLevel(49), "low");
  assert.equal(d.gscLevel(50), "medium");
});

test("only new or stale keywords are looked up", () => {
  const now = Date.parse("2026-12-16T00:00:00Z");
  const cache = new Map([
    ["fresh", { keyword: "fresh", volume: 10, cpc: null, competition: null, monthly: [], fetchedAt: "2026-12-01T00:00:00Z" }],
    ["stale", { keyword: "stale", volume: 10, cpc: null, competition: null, monthly: [], fetchedAt: "2026-10-01T00:00:00Z" }],
  ]);
  assert.deepEqual(d.keywordsToLookUp(["fresh", "stale", "new", "new", ""], cache, now), ["stale", "new"]);
});

test("DataForSEO response: every keyword asked gets a row, missing ones with no volume", () => {
  const data = {
    status_code: 20000,
    tasks: [
      {
        status_code: 20000,
        result: [
          {
            keyword: "luxury realtor calgary",
            search_volume: 90,
            cpc: 3.2,
            competition: "MEDIUM",
            monthly_searches: [{ year: 2026, month: 11, search_volume: 110 }],
          },
          { keyword: "acreage realtor calgary", search_volume: null },
        ],
      },
    ],
  };
  const v = d.parseVolumeResponse(data, ["luxury realtor calgary", "acreage realtor calgary", "missing one"], "2026-12-16T00:00:00Z");
  assert.equal(v[0].volume, 90);
  assert.equal(v[0].cpc, 3.2);
  assert.deepEqual(v[0].monthly, [{ year: 2026, month: 11, volume: 110 }]);
  assert.equal(v[1].volume, null);
  assert.equal(v[2].volume, null);
  assert.throws(() => d.parseVolumeResponse({ status_code: 40100, status_message: "Not authorized" }, [], ""), /Not authorized/);
});

test("refresh picks keywords without Claude and skips the paid lookup without DataForSEO", async () => {
  vis.listPrompts(); // seeds the default questions
  const r = await d.refreshDemand();
  assert.ok(r.keywordsPicked > 0);
  assert.equal(r.looked, 0);
  assert.equal(r.cost, 0);
  const rep = d.demandReport(null);
  assert.equal(rep.volumeConfigured, false);
  assert.equal(rep.gscAvailable, false);
  assert.ok(rep.items.every((i) => i.keywordPicked && i.keyword && i.google === null && i.gsc === null));
});

test("refresh looks up only uncached keywords, once, and caches them", async () => {
  process.env.DATAFORSEO_LOGIN = "x";
  process.env.DATAFORSEO_PASSWORD = "y";
  const calls: string[][] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: any, init: any) => {
    const kws: string[] = JSON.parse(init.body)[0].keywords;
    calls.push(kws);
    return new Response(
      JSON.stringify({
        status_code: 20000,
        tasks: [{ status_code: 20000, result: kws.map((k, i) => ({ keyword: k, search_volume: (i + 1) * 10 })) }],
      }),
    );
  }) as any;
  try {
    const first = await d.refreshDemand();
    assert.equal(calls.length, 1);
    assert.ok(first.looked > 0);
    const again = await d.refreshDemand();
    assert.equal(again.looked, 0, "cached keywords cost nothing");
    assert.equal(calls.length, 1);

    const p = vis.listPrompts()[0];
    assert.equal(d.setKeyword(p.id, "Calgary Luxury Homes!"), "calgary luxury homes");
    await d.refreshDemand();
    assert.deepEqual(calls[1], ["calgary luxury homes"], "an edited keyword is looked up on its own");

    const rep = d.demandReport([{ query: "luxury homes calgary", impressions: 120, clicks: 4 }]);
    const item = rep.items.find((i) => i.promptId === p.id)!;
    assert.equal(item.google?.volume, 10);
    assert.equal(item.gsc?.impressions, 120);
    assert.equal(item.gsc?.level, "medium");
    assert.equal(rep.pending, 0);

    // Rewording the question clears its keyword so a new one is picked.
    vis.updatePrompt(p.id, { text: `${p.text} (reworded)` });
    const row = sqlite.prepare("SELECT keyword FROM ai_vis_prompts WHERE id = ?").get(p.id) as any;
    assert.equal(row.keyword, null);
  } finally {
    globalThis.fetch = realFetch;
  }
});
