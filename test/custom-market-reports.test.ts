// Custom market reports: narrowing a community report to homes within a
// radius, built in a range of years, in a size band, with a triple garage or a
// walkout — and reading a plain-words description into those filters.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "custom-reports-"));
process.env.DB_PATH = path.join(dir, "test.db");

const { storage, sqlite } = await import("../server/storage");
const { comparableBounds, monthStats, matchSummary, matchedHomes, currentPeriod, shiftPeriod, annualMedians } = await import("../server/market-stats");
const { parseFilters, filtersKey, describeFilters, distanceKm, filterSql, matchScore, withoutPlace } = await import("../server/report-filters");
const { parseReportRequest, storedName, displayName, addPreset, listPresets } = await import("../server/market-report-store");
const { normalizeHistoryRow } = await import("../server/rets-history-sync");
const { findPlaces } = await import("../server/report-places");
const { draftFromReading } = await import("../server/report-ask");
const { buildReportData } = await import("../server/market-report-render");

// A point in Aspen Woods, and homes at known distances from it.
const CENTRE = { lat: 51.0436, lng: -114.2106 };
const lastMonth = shiftPeriod(currentPeriod(), -1);
const closeDay = `${lastMonth}-15`;
let n = 0;
function sale(o: Record<string, any>) {
  n++;
  return {
    id: `T${String(n).padStart(6, "0")}`,
    status: "S",
    listPrice: o.price,
    closePrice: o.price,
    closeDate: closeDay,
    listDate: `${shiftPeriod(lastMonth, -1)}-01`,
    offMarketDate: closeDay,
    daysOnMarket: 20,
    propertyType: "Residential",
    propertySubType: "Detached",
    city: o.city ?? "Calgary",
    subdivision: o.subdivision ?? "Aspen Woods",
    fullAddress: o.address ?? `${n} Aspen Ridge Way SW`,
    lat: o.lat ?? CENTRE.lat,
    lng: o.lng ?? CENTRE.lng,
    sqft: o.sqft ?? 2600,
    yearBuilt: o.year ?? 2008,
    garageSpaces: o.garage ?? null,
    parkingFeatures: o.parking ?? null,
    basement: o.basement ?? null,
    basementDevelopment: o.dev ?? null,
    beds: o.beds ?? null,
    baths: o.baths ?? null,
    lotSqft: o.lotSqft ?? null,
    syncedAt: new Date().toISOString(),
  } as any;
}

// ~1 km north of the centre is 0.009° of latitude.
const rows = [
  sale({ price: 1_500_000, garage: 3, basement: "Finished,Full,Walk-Out To Grade" }), // at the centre
  sale({ price: 1_400_000, lat: CENTRE.lat + 0.009, parking: "Triple Garage Attached", basement: "Full,Walk-Out To Grade", dev: "Finished" }), // 1 km
  sale({ price: 1_100_000, lat: CENTRE.lat + 0.027, garage: 2, parking: "Double Garage Attached", basement: "Full", dev: "Unfinished" }), // 3 km
  sale({ price: 900_000, lat: CENTRE.lat + 0.009, year: 1995, sqft: 1900, garage: 2 }), // 1 km, older and smaller
  sale({ price: 1_250_000, lat: CENTRE.lat + 0.004, year: 2012, sqft: 3100 }), // no feature data at all
];
storage.upsertMlsHistory(rows);

const radius = (km: number) => ({ lat: CENTRE.lat, lng: CENTRE.lng, km, label: "Aspen Woods" });

test("distance is great-circle kilometres", () => {
  const d = distanceKm(CENTRE.lat, CENTRE.lng, CENTRE.lat + 0.009, CENTRE.lng);
  assert.ok(Math.abs(d - 1.0) < 0.02, `expected ~1 km, got ${d}`);
});

test("a radius keeps only sales inside the circle", () => {
  const two = monthStats({ kind: "radius", name: "r", filters: { radius: radius(2) } }, "detached", lastMonth);
  assert.equal(two.sales, 4); // the 3 km sale is out
  const five = monthStats({ kind: "radius", name: "r", filters: { radius: radius(5) } }, "detached", lastMonth);
  assert.equal(five.sales, 5);
  // A radius scope with no circle matches nothing rather than everything.
  assert.equal(monthStats({ kind: "radius", name: "r" }, "detached", lastMonth).sales, 0);
});

test("year built and square footage narrow a community", () => {
  const scope = { kind: "subdivision" as const, name: "Aspen Woods", filters: { yearMin: 2005, yearMax: 2015, sqftMin: 2500 } };
  const m = monthStats(scope, "detached", lastMonth);
  assert.equal(m.sales, 4); // the 1995, 1,900 sq ft sale is out
  assert.equal(m.medianSoldPrice, 1_325_000);
});

test("a triple garage counts from the stall count or the parking description", () => {
  const scope = { kind: "subdivision" as const, name: "Aspen Woods", filters: { garageMin: 3 } };
  assert.equal(monthStats(scope, "detached", lastMonth).sales, 2);
  const dbl = { kind: "subdivision" as const, name: "Aspen Woods", filters: { garageMin: 2 } };
  assert.equal(monthStats(dbl, "detached", lastMonth).sales, 4);
});

test("'No Garage' and a double carport don't count as garages", () => {
  storage.upsertMlsHistory([
    sale({ price: 700_000, subdivision: "Carport Park", city: "Airdrie", lat: 51.29, lng: -114.01, parking: "No Garage,Parking Pad" }),
    sale({ price: 710_000, subdivision: "Carport Park", city: "Airdrie", lat: 51.29, lng: -114.01, parking: "Double Carport" }),
    sale({ price: 720_000, subdivision: "Carport Park", city: "Airdrie", lat: 51.29, lng: -114.01, parking: "Double Garage Attached" }),
    sale({ price: 730_000, subdivision: "Carport Park", city: "Airdrie", lat: 51.29, lng: -114.01, parking: "Quad or More Attached" }),
  ]);
  const at = (min: number) => monthStats({ kind: "subdivision", name: "Carport Park", filters: { garageMin: min } }, "detached", lastMonth).sales;
  assert.equal(at(1), 2);
  assert.equal(at(2), 2);
  assert.equal(at(4), 1);
});

test("walkout and finished basement match the feed's values, not 'Unfinished'", () => {
  const walkout = monthStats({ kind: "subdivision", name: "Aspen Woods", filters: { features: ["walkout"] } }, "detached", lastMonth);
  assert.equal(walkout.sales, 2);
  const finished = monthStats({ kind: "subdivision", name: "Aspen Woods", filters: { features: ["finished_basement"] } }, "detached", lastMonth);
  assert.equal(finished.sales, 2);
  const both = monthStats({ kind: "subdivision", name: "Aspen Woods", filters: { garageMin: 3, features: ["walkout", "finished_basement"] } }, "detached", lastMonth);
  assert.equal(both.sales, 2);
});

test("filters also narrow active inventory in mls_listings", () => {
  storage.upsertMlsListing({
    id: "ACTIVE1", mlsNumber: "ACTIVE1", status: "Active", listPrice: 1_600_000, fullAddress: "9 Aspen Summit Heath SW",
    city: "Calgary", subdivision: "Aspen Woods", propertySubType: "Detached", lat: CENTRE.lat, lng: CENTRE.lng,
    yearBuilt: 2010, sqft: 2800, garageSpaces: 3, basement: "Walk-Out To Grade", listDate: `${lastMonth}-02`,
    syncedAt: new Date().toISOString(), createdAt: new Date().toISOString(),
  } as any);
  const s = matchSummary({ kind: "radius", name: "r", filters: { radius: radius(2), features: ["walkout"] } }, "detached");
  assert.equal(s.active, 1);
  const none = matchSummary({ kind: "radius", name: "r", filters: { radius: radius(2), features: ["bungalow"] } }, "detached");
  assert.equal(none.active, 0);
});

test("the match summary says how much of the area has feature details", () => {
  const s = matchSummary({ kind: "radius", name: "r", filters: { radius: radius(2), features: ["walkout"] } }, "detached");
  assert.equal(s.sales, 2);
  assert.equal(s.medianSoldPrice, 1_450_000);
  // Four sales inside 2 km; only two say anything about their basement.
  assert.deepEqual(s.featureData, { known: 2, total: 4 });
  const plain = matchSummary({ kind: "subdivision", name: "Aspen Woods", filters: { yearMin: 2000 } }, "detached");
  assert.equal(plain.featureData, null);
});

test("the city comparison line uses the same filters, without the circle", () => {
  const data = buildReportData({ kind: "radius", name: "Within 2 km of Aspen Woods", city: "Calgary", filters: { radius: radius(2), garageMin: 3 } }, "detached", lastMonth);
  const year = Number(lastMonth.slice(0, 4));
  const cityYear = data.cityYears.find((y) => y.year === year)!;
  assert.equal(cityYear.sales, 2); // both triple-garage sales in the city, not all five
  assert.equal(data.filterLine, "Triple garage or larger");
  assert.ok(annualMedians({ kind: "city", name: "Calgary" }, "detached", 1).length === 1);
});

test("filters are validated, and the same filters always hash the same", () => {
  assert.equal(parseFilters(null), null);
  assert.equal(parseFilters({}), null);
  assert.deepEqual(parseFilters({ radius: { lat: 51, lng: -114, km: 0 } }), { error: "radius must be between 0.1 and 50 km" });
  assert.deepEqual(parseFilters({ yearMin: 2015, yearMax: 2005 }), { error: "Built from is after built to" });
  assert.deepEqual(parseFilters({ features: ["hot_tub"] }), { error: "unknown feature: hot_tub" });
  const a = parseFilters({ features: ["walkout", "bungalow"], garageMin: "3", sqftMin: "2,500" }) as any;
  const b = parseFilters(JSON.stringify({ sqftMin: 2500, garageMin: 3, features: ["bungalow", "walkout"] })) as any;
  assert.deepEqual(a, b);
  assert.equal(filtersKey(a), filtersKey(b));
  assert.notEqual(filtersKey(a), filtersKey({ ...a, garageMin: 2 }));
  assert.equal(filtersKey(null), "");
});

test("filters read as a line a client can understand", () => {
  assert.deepEqual(describeFilters({ yearMin: 2005, yearMax: 2015, sqftMin: 2500, garageMin: 3, features: ["walkout"] }), [
    "Built 2005–2015",
    "2,500+ sq ft",
    "Triple garage or larger",
    "Walkout basement",
  ]);
  assert.deepEqual(describeFilters({ radius: radius(1.5), yearMax: 1980 }, { includeRadius: true }), ["Within 1.5 km of Aspen Woods", "Built 1980 or earlier"]);
  assert.equal(filterSql(null).sql, "");
});

test("a radius report is titled by its circle; differently filtered reports file apart", () => {
  const r = parseReportRequest({ kind: "radius", cls: "detached", filters: JSON.stringify({ radius: radius(2) }) }) as any;
  assert.equal(r.name, "Within 2 km of Aspen Woods");
  assert.equal(r.city, "Calgary");
  assert.deepEqual(parseReportRequest({ kind: "radius", cls: "detached" }), { error: "pick a centre point and a radius" });
  assert.ok("error" in (parseReportRequest({ kind: "subdivision", name: "Aspen Woods", filters: { radius: radius(2) } }) as any));

  const plain = parseReportRequest({ kind: "subdivision", name: "Aspen Woods", cls: "detached" }) as any;
  const triple = parseReportRequest({ kind: "subdivision", name: "Aspen Woods", cls: "detached", filters: { garageMin: 3 } }) as any;
  assert.equal(storedName(plain), "Aspen Woods");
  assert.match(storedName(triple), /^Aspen Woods#[0-9a-f]{8}$/);
  assert.equal(displayName(storedName(triple)), "Aspen Woods");

  addPreset(plain);
  addPreset(triple);
  const presets = listPresets();
  assert.equal(presets.length, 2);
  assert.ok(presets.every((p) => p.name === "Aspen Woods"));
  assert.deepEqual(presets.find((p) => p.filters)?.filters, { garageMin: 3 });
});

test("the history sync keeps garage, basement and lot features", () => {
  const row = normalizeHistoryRow({
    ListingId: "A1234567", StandardStatus: "Sold", ClosePrice: "1500000", CloseDate: "2026-11-02",
    GarageSpaces: "3", ParkingFeatures: "Triple Garage Attached", Basement: "Finished,Walk-Out To Grade",
    BasementDevelopment: "Finished", LotFeatures: "Backs on to Park/Green Space", ArchitecturalStyle: "2 Storey", Suite: "None",
  } as any)!;
  assert.equal(row.garageSpaces, 3);
  assert.equal(row.basement, "Finished,Walk-Out To Grade");
  assert.equal(row.lotFeatures, "Backs on to Park/Green Space");
  assert.equal(row.architecturalStyle, "2 Storey");
});

test("sales we watched while active get their features from the listing row", () => {
  storage.upsertMlsHistory([sale({ price: 1_000_000, address: "77 Aspen Glen Place SW" })]);
  const id = `T${String(n).padStart(6, "0")}`;
  storage.upsertMlsListing({
    id, mlsNumber: id, status: "Removed", listPrice: 1_000_000, fullAddress: "77 Aspen Glen Place SW", city: "Calgary",
    garageSpaces: 3, basement: "Walk-Out To Grade", lotFeatures: "Cul-De-Sac",
    syncedAt: new Date().toISOString(), createdAt: new Date().toISOString(),
  } as any);
  assert.ok(storage.fillHistoryFeaturesFromListings() >= 1);
  const got = sqlite.prepare(`SELECT garage_spaces AS g, basement AS b, lot_features AS l FROM mls_history WHERE id = ?`).get(id) as any;
  assert.deepEqual(got, { g: 3, b: "Walk-Out To Grade", l: "Cul-De-Sac" });
  // A later sync row without the features doesn't wipe them.
  storage.upsertMlsHistory([{ ...sale({ price: 1_000_000 }), id }]);
  assert.equal((sqlite.prepare(`SELECT basement AS b FROM mls_history WHERE id = ?`).get(id) as any).b, "Walk-Out To Grade");
});

test("centre points come from addresses and communities in the feed, never a placeholder address", () => {
  storage.upsertMlsHistory([sale({ price: 500_000, address: "Calgary, AB", lat: 51.2, lng: -114.2 })]);
  const places = findPlaces("Aspen");
  assert.equal(places[0].kind, "community");
  assert.equal(places[0].label, "Aspen Woods");
  assert.ok(places.some((p) => p.kind === "address"));
  assert.ok(!findPlaces("Calgary, AB").some((p) => p.label === "Calgary, AB"));
});

test("a plain-words reading becomes a draft of the form", () => {
  const d = draftFromReading({
    propertyClass: "detached",
    area: { type: "radius", place: "Aspen Woods", km: 2 },
    yearMin: 2005, yearMax: 2015, sqftMin: 2500, sqftMax: null, garageMin: 3,
    features: ["walkout"],
    unapplied: ["renovated kitchen"],
  });
  assert.equal(d.kind, "radius");
  assert.equal(d.cls, "detached");
  assert.equal(d.filters?.radius?.km, 2);
  assert.equal(d.filters?.radius?.label, "Aspen Woods");
  assert.deepEqual({ ...d.filters, radius: undefined }, { radius: undefined, yearMin: 2005, yearMax: 2015, sqftMin: 2500, garageMin: 3, features: ["walkout"] });
  assert.deepEqual(d.unapplied, ["renovated kitchen"]);

  const unknown = draftFromReading({
    propertyClass: null, area: { type: "radius", place: "Nowhere Estates", km: 1 },
    yearMin: null, yearMax: null, sqftMin: null, sqftMax: null, garageMin: null, features: [], unapplied: [],
  });
  assert.equal(unknown.kind, null);
  assert.match(unknown.unapplied[0], /Nowhere Estates/);

  const community = draftFromReading({
    propertyClass: "detached", area: { type: "community", place: "aspen woods", km: null },
    yearMin: 2015, yearMax: 2005, sqftMin: 2500, sqftMax: 3500, garageMin: 3, features: [], unapplied: [],
  });
  assert.equal(community.kind, "subdivision");
  assert.equal(community.name, "Aspen Woods");
  // The backwards years are dropped and reported; size and garage survive.
  assert.deepEqual(community.filters, { sqftMin: 2500, sqftMax: 3500, garageMin: 3 });
  assert.ok(community.unapplied.some((u) => /after/.test(u)));
});

// ---- Several communities, more filters, and the list of homes ----------------

const FAR = { lat: 51.12, lng: -114.3 };
test("several communities report together, and the AI's list of them is applied", () => {
  storage.upsertMlsHistory([
    sale({ price: 1_800_000, subdivision: "West Springs", city: "Okotoks", ...FAR, beds: 5, baths: 3.5, lotSqft: 6500 }),
    sale({ price: 1_200_000, subdivision: "West Springs", city: "Okotoks", ...FAR, beds: 3, baths: 2.5, lotSqft: 4200 }),
    sale({ price: 2_100_000, subdivision: "Springbank Hill", city: "Okotoks", ...FAR, beds: 4, baths: 3, lotSqft: 7000 }),
    sale({ price: 950_000, subdivision: "Cougar Ridge", city: "Okotoks", ...FAR, beds: 4, baths: 3, lotSqft: 5000 }),
  ]);
  const both = { kind: "communities" as const, name: "Upper West Side", city: "Okotoks", filters: { communities: ["West Springs", "SPRINGBANK HILL"] } };
  assert.equal(monthStats(both, "detached", lastMonth).sales, 3);
  const pricey = { ...both, filters: { ...both.filters, priceMin: 1_500_000, bedsMin: 4, bathsMin: 3, lotSqftMin: 6000 } };
  assert.equal(monthStats(pricey, "detached", lastMonth).sales, 2);
  // No list, no homes: a communities scope never falls back to the whole city.
  assert.equal(monthStats({ kind: "communities", name: "x", city: "Okotoks" }, "detached", lastMonth).sales, 0);

  const req = parseReportRequest({ kind: "communities", name: "", cls: "detached", filters: JSON.stringify({ communities: ["West Springs", "Springbank Hill"] }) });
  assert.ok(!("error" in req));
  if (!("error" in req)) assert.equal(req.name, "Springbank Hill & West Springs");
  assert.ok("error" in parseReportRequest({ kind: "subdivision", name: "West Springs", cls: "detached", filters: JSON.stringify({ communities: ["A", "B"] }) }));

  const d = draftFromReading({
    propertyClass: "detached",
    area: { type: "communities", place: null, places: ["West Springs", "Springbank Hill", "Nowhere Estates"], label: "Upper West Side", km: null },
    priceMin: null, priceMax: 2_000_000, bedsMin: 4, bathsMin: null, lotSqftMin: null, lotSqftMax: null,
    yearMin: 2020, yearMax: null, sqftMin: null, sqftMax: null, garageMin: 3, features: ["two_storey"], unapplied: [],
  });
  assert.equal(d.kind, "communities");
  assert.equal(d.name, "Upper West Side");
  assert.equal(d.city, "Okotoks");
  assert.deepEqual(d.filters?.communities, ["Springbank Hill", "West Springs"]);
  assert.equal(d.filters?.priceMax, 2_000_000);
  assert.equal(d.filters?.bedsMin, 4);
  assert.ok(d.unapplied.some((u) => /Nowhere Estates/.test(u)));
  assert.deepEqual(describeFilters(pricey.filters), ["Listed $1.5M+", "4+ beds", "3+ baths", "Lot 6,000+ sq ft"]);
});

test("the list of homes can be checked one by one, and a home left out stops counting", () => {
  const scope = { kind: "communities" as const, name: "Upper West Side", city: "Okotoks", filters: { communities: ["West Springs", "Springbank Hill"] } };
  const { homes } = matchedHomes(scope, "detached");
  assert.equal(homes.length, 3);
  assert.ok(homes.every((h) => h.status === "sold" && !h.excluded));
  const drop = homes.find((h) => h.soldPrice === 2_100_000)!;
  assert.equal(drop.community, "Springbank Hill");
  assert.equal(drop.lotSqft, 7000);

  const kept = { ...scope, filters: { ...scope.filters, excludeIds: [drop.id] } };
  assert.equal(monthStats(kept, "detached", lastMonth).sales, 2);
  // Still listed, marked, so it can be put back.
  const again = matchedHomes(kept, "detached").homes;
  assert.equal(again.length, 3);
  assert.equal(again.find((h) => h.id === drop.id)?.excluded, true);
  assert.deepEqual(describeFilters(kept.filters), []);
  assert.notEqual(filtersKey(kept.filters), filtersKey(scope.filters));
  assert.ok("error" in (parseFilters({ excludeIds: ["bad id; DROP"] }) as any));
});

test("lot size comes from square feet, or acres when that's all the feed gives", () => {
  const sq = normalizeHistoryRow({ ListingId: "L1", StandardStatus: "Closed", LotSizeSquareFeet: "5,500" } as any);
  const ac = normalizeHistoryRow({ ListingId: "L2", StandardStatus: "Closed", LotSizeAcres: "0.25" } as any);
  assert.equal(ac?.lotSqft, 10_890);
  assert.equal(sq?.lotSqft, 5500);
});

test("every home in the place gets a match score, and close matches can be added by hand", () => {
  const filters = { communities: ["West Springs", "Springbank Hill"], bedsMin: 4, lotSqftMin: 6000, priceMax: 2_000_000 };
  const scope = { kind: "communities" as const, name: "Upper West Side", city: "Okotoks", filters };
  const exact = matchedHomes(scope, "detached");
  assert.deepEqual(exact.criteria.map((c) => c.key), ["price", "beds", "lot"]);
  assert.equal(exact.homes.length, 1);
  assert.equal(exact.homes[0].soldPrice, 1_800_000);
  assert.equal(exact.homes[0].score, 100);
  assert.equal(exact.homes[0].grades, "yyy");

  const close = matchedHomes(scope, "detached", undefined, undefined, undefined, { close: true }).homes;
  assert.equal(close.length, 3);
  const byPrice = new Map(close.map((h) => [h.soldPrice, h]));
  // $2.1M is 5% over the $2M cap: a near miss on price only.
  assert.equal(byPrice.get(2_100_000)!.grades, "~yy");
  assert.equal(byPrice.get(2_100_000)!.score, 87);
  assert.equal(byPrice.get(2_100_000)!.fits, false);
  // 3 beds is one short (near); a 4,200 sq ft lot is well under 6,000.
  assert.equal(byPrice.get(1_200_000)!.grades, "y~n");
  assert.equal(byPrice.get(1_200_000)!.score, 53);
  // Exact matches first, then best score.
  assert.deepEqual(close.map((h) => h.score), [100, 87, 53]);
  // Cougar Ridge is outside the place, whatever it scores.
  assert.ok(!close.some((h) => h.community === "Cougar Ridge"));

  // Adding the $2.1M home by hand puts it in the report.
  const added = { ...scope, filters: { ...filters, includeIds: [byPrice.get(2_100_000)!.id] } };
  assert.equal(monthStats(scope, "detached", lastMonth).sales, 1);
  assert.equal(monthStats(added, "detached", lastMonth).sales, 2);
  const listed = matchedHomes(added, "detached").homes;
  assert.equal(listed.length, 2);
  assert.equal(listed.find((h) => h.soldPrice === 2_100_000)!.included, true);
  assert.notEqual(filtersKey(added.filters), filtersKey(filters));
  // The city comparison line ignores the hand-picked homes.
  assert.equal(withoutPlace(added.filters)?.includeIds, undefined);
  // Left out wins over added.
  const both = parseFilters({ includeIds: ["A1"], excludeIds: ["A1"] }) as any;
  assert.equal(both.includeIds, undefined);

  // Unknown data counts half: the listing doesn't say whether it's a walkout.
  const walk = matchedHomes({ ...scope, filters: { communities: filters.communities, features: ["walkout"] } }, "detached", undefined, undefined, undefined, { close: true });
  assert.ok(walk.homes.every((h) => h.grades === "?" && h.score === 50 && !h.fits));
  assert.equal(matchScore(""), 100);
  assert.equal(matchScore("yn"), 50);
});

test("a minimum match score counts every home that reaches it", () => {
  const base = { communities: ["West Springs", "Springbank Hill"], bedsMin: 4, lotSqftMin: 6000, priceMax: 2_000_000 };
  const scope = (minScore?: number) => ({ kind: "communities" as const, name: "Upper West Side", city: "Okotoks", filters: { ...base, minScore } });
  // Scores: $1.8M 100, $2.1M 87, $1.2M 53.
  assert.equal(monthStats(scope(), "detached", lastMonth).sales, 1);
  assert.equal(monthStats(scope(85), "detached", lastMonth).sales, 2);
  assert.equal(monthStats(scope(50), "detached", lastMonth).sales, 3);
  const homes = matchedHomes(scope(85), "detached", undefined, undefined, undefined, { close: true }).homes;
  assert.deepEqual(homes.map((h) => [h.score, h.fits]), [[100, true], [87, true], [53, false]]);
  assert.ok(describeFilters(scope(85).filters).includes("Homes matching 85%+ of these"));
  assert.notEqual(filtersKey(scope(85).filters), filtersKey(scope(80).filters));
  assert.equal((parseFilters({ minScore: 100, bedsMin: 3 }) as any).minScore, undefined);
  assert.ok("error" in (parseFilters({ minScore: 30 }) as any));
});

test("the homes list also shows pending and expired homes, which don't change the report figures", () => {
  const place = { subdivision: "Pendleton Park", city: "Okotoks", ...FAR };
  const soldOne = sale({ price: 1_000_000, sqft: 2000, ...place });
  const expiredOne = { ...sale({ price: 1_200_000, sqft: 2400, ...place }), status: "X", closePrice: null, closeDate: null, offMarketDate: closeDay };
  storage.upsertMlsHistory([soldOne, expiredOne]);
  const now = new Date().toISOString();
  const listing = (id: string, removedAt: string | null, listPrice: number) => {
    storage.upsertMlsListing({
      id, mlsNumber: id, status: "Active", listPrice, fullAddress: `${id} Pendleton Way`, city: "Okotoks", subdivision: "Pendleton Park",
      propertySubType: "Detached", sqft: 2500, lat: FAR.lat, lng: FAR.lng, syncedAt: now, createdAt: now,
    } as any);
    if (removedAt) sqlite.prepare(`UPDATE mls_listings SET status = 'Removed', removed_at = ? WHERE id = ?`).run(removedAt, id);
  };
  listing("PEND1", now, 1_250_000); // off the feed this week, nothing in history: pending
  listing("OLD1", new Date(Date.now() - 200 * 864e5).toISOString(), 1_300_000); // long gone: not pending
  listing("ACT1", null, 1_400_000);
  listing(expiredOne.id, now, 1_200_000); // off the feed, but history says expired

  const scope = { kind: "subdivision" as const, name: "Pendleton Park", city: "Okotoks" };
  const homes = matchedHomes(scope, "detached").homes;
  const byStatus = (st: string) => homes.filter((h) => h.status === st).map((h) => h.id);
  assert.deepEqual(byStatus("active"), ["ACT1"]);
  assert.deepEqual(byStatus("pending"), ["PEND1"]);
  assert.deepEqual(byStatus("sold"), [soldOne.id]);
  assert.deepEqual(byStatus("expired"), [expiredOne.id]);
  assert.equal(homes.find((h) => h.id === "PEND1")!.offMarketDate, now.slice(0, 10));
  assert.equal(homes.find((h) => h.id === expiredOne.id)!.offMarketDate, closeDay);
  // The report still counts one sale and one active listing.
  const s = matchSummary(scope, "detached");
  assert.equal(s.sales, 1);
  assert.equal(s.active, 1);
});

test("comparable dates roll through today in Calgary and preserve explicit report periods", () => {
  const now = new Date("2026-12-24T02:00:00Z");
  assert.deepEqual(comparableBounds(12, undefined, now), { start: "2025-12-24", end: "2026-12-23" });
  assert.deepEqual(comparableBounds(12, "2026-11", now), { start: "2025-12-01", end: "2026-11-30" });
});

test("a current-month termination appears in comparable homes and can be found and included by MLS", () => {
  const listing = {
    ...sale({ price: 2_500_000, subdivision: "Springbank Hill", year: 2026, sqft: 4008.94 }),
    id: "A2351097",
    status: "T",
    closeDate: null,
    closePrice: null,
    offMarketDate: comparableBounds(12).end,
  };
  storage.upsertMlsHistory([listing]);
  const scope = { kind: "subdivision" as const, name: "Springbank Hill", filters: { sqftMin: 3000 } };
  assert.equal(matchedHomes(scope, "detached").homes.find((h) => h.id === listing.id)?.status, "expired");
  const strict = { ...scope, filters: { sqftMin: 4500 } };
  assert.equal(matchedHomes(strict, "detached").homes.some((h) => h.id === listing.id), false);
  const lookup = matchedHomes(strict, "detached", undefined, undefined, undefined, { mls: listing.id });
  assert.deepEqual(lookup.homes.map((h) => [h.id, h.fits]), [[listing.id, false]]);
  const added = { ...strict, filters: { ...strict.filters, includeIds: [listing.id] } };
  assert.equal(matchedHomes(added, "detached").homes.find((h) => h.id === listing.id)?.included, true);
});
