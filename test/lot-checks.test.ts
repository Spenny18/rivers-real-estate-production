// Map checks for custom reports: what a lot touches, read from shapes the
// way the City of Calgary publishes them, and the filters that use it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lot-checks-"));
process.env.DB_PATH = path.join(dir, "test.db");

const { storage } = await import("../server/storage");
const { assessLot, enqueueChecks, drained, inCalgary, saveCheck } = await import("../server/lot-checks");
const { matchSummary, matchedHomes, monthStats, currentPeriod, shiftPeriod } = await import("../server/market-stats");
const { usesMap, withoutMap } = await import("../server/report-filters");

// Shapes are drawn in metres east/north of a point in Calgary.
const O = { lat: 51.05, lng: -114.1 };
const ll = (x: number, y: number): [number, number] => [O.lng + x / (Math.cos((O.lat * Math.PI) / 180) * 111_320), O.lat + y / 110_540];
const rect = (x0: number, y0: number, x1: number, y1: number) => [ll(x0, y0), ll(x1, y0), ll(x1, y1), ll(x0, y1), ll(x0, y0)];
const street = (name: string, cls: string, ...pts: Array<[number, number]>) => ({ name, cls, lines: [pts.map(([x, y]) => ll(x, y))] });
const park = (name: string, x0: number, y0: number, x1: number, y1: number, category = "NEIGHBOURHOOD PARK") => ({ name, category, rings: [rect(x0, y0, x1, y1)] });

// A 15 × 35 m lot, its front on y = 0, running north.
const LOT = rect(0, 0, 15, 35);
const FRONT = street("MAPLE CR SW", "Residential Street", [-200, -9], [200, -9]);

test("a lot with only its own street touches nothing special", () => {
  const f = assessLot(LOT, [FRONT, street("OTHER RD SW", "Residential Street", [-200, 120], [200, 120])], []);
  assert.deepEqual(
    { green: f.backsGreen, busy: f.busyRoad, corner: f.cornerLot, cul: f.culDeSac, front: f.frontStreet },
    { green: false, busy: false, corner: false, cul: false, front: "MAPLE CR SW" },
  );
});

test("a park touching the back of the lot is green space; one across the street is not", () => {
  assert.equal(assessLot(LOT, [FRONT], [park("Maple Park", -50, 36, 80, 90)]).backsGreen, true);
  assert.equal(assessLot(LOT, [FRONT], [park("Maple Park", -50, -60, 80, -20)]).backsGreen, false);
  // A works yard in the parks list is not green space.
  assert.equal(assessLot(LOT, [FRONT], [park("Depot", -50, 36, 80, 90, "PARKS DEPOT")]).backsGreen, false);
});

test("an arterial behind the lot makes it a busy-road home", () => {
  const f = assessLot(LOT, [FRONT, street("85 ST SW", "Arterial Street", [-200, 60], [200, 60])], []);
  assert.equal(f.busyRoad, true);
  assert.equal(f.busyName, "85 ST SW");
  assert.equal(f.frontStreet, "MAPLE CR SW");
  // A lane behind is not a street the lot is on.
  assert.equal(assessLot(LOT, [FRONT, street("", "Lanes (Alleys)", [-200, 38], [200, 38])], []).busyRoad, false);
});

test("a corner lot has a second street along its side; a street ending across the road doesn't count", () => {
  const side = street("ASH ST SW", "Residential Street", [24, -9], [24, 200]);
  assert.equal(assessLot(LOT, [FRONT, side], []).cornerLot, true);
  // ASH ST comes down from the south and stops at MAPLE CR, opposite the lot.
  const across = street("ASH ST SW", "Residential Street", [7, -9], [7, -200]);
  assert.equal(assessLot(LOT, [FRONT, across], []).cornerLot, false);
  // A parallel street at the back is a double frontage, not a corner.
  assert.equal(assessLot(LOT, [FRONT, street("BIRCH AV SW", "Residential Street", [-200, 44], [200, 44])], []).cornerLot, false);
});

test("a cul-de-sac: the street in front has one way in and ends by the lot", () => {
  // MAPLE PL runs east from MAPLE RD and stops just past the lot.
  const place = street("MAPLE PL SW", "Residential Street", [-120, -9], [30, -9]);
  const road = street("MAPLE RD SW", "Residential Street", [-120, -200], [-120, 200]);
  assert.equal(assessLot(LOT, [place, road], []).culDeSac, true);
  // Joined at both ends it is a through street.
  const other = street("OAK RD SW", "Residential Street", [30, -200], [30, 200]);
  assert.equal(assessLot(LOT, [place, road, other], []).culDeSac, false);
  // A long dead-end street: only the lots near its closed end count.
  const long = street("MAPLE PL SW", "Residential Street", [-20, -9], [200, -9]);
  const entry = street("MAPLE RD SW", "Residential Street", [200, -200], [200, 200]);
  assert.equal(assessLot(LOT, [long, entry], []).culDeSac, true);
  const farLot = rect(120, 0, 135, 35);
  assert.equal(assessLot(farLot, [long, entry], []).culDeSac, false);
});

test("Calgary's bounds", () => {
  assert.equal(inCalgary(51.05, -114.07), true);
  assert.equal(inCalgary(51.29, -114.01), false); // Airdrie
  assert.equal(inCalgary(null, null), false);
});

// ---- Filters and the queue ------------------------------------------------------

const lastMonth = shiftPeriod(currentPeriod(), -1);
const day = `${lastMonth}-10`;
const homes = ["M1", "M2", "M3", "M4"].map((id, i) => ({
  id,
  status: "S",
  listPrice: 900_000 + i * 10_000,
  closePrice: 900_000 + i * 10_000,
  closeDate: day,
  listDate: `${shiftPeriod(lastMonth, -1)}-01`,
  offMarketDate: day,
  propertyType: "Residential",
  propertySubType: "Detached",
  city: i === 3 ? "Airdrie" : "Calgary",
  subdivision: "Maple Hill",
  fullAddress: `${i + 1} Maple Cr SW`,
  lat: i === 3 ? 51.29 : 51.05,
  lng: i === 3 ? -114.01 : -114.1,
  syncedAt: new Date().toISOString(),
}));
storage.upsertMlsHistory(homes as any);

test("homes are checked once, in the background; homes outside Calgary are marked", async () => {
  const seen: string[] = [];
  const fake = async (lat: number | null, lng: number | null) => {
    seen.push(`${lat},${lng}`);
    if (!inCalgary(lat, lng)) return { status: "outside" as const };
    const n = seen.filter((p) => !p.startsWith("51.29")).length;
    return { status: "ok" as const, backsGreen: n === 1, busyRoad: n === 2, cornerLot: false, culDeSac: n === 3, greenName: n === 1 ? "Maple Park" : null };
  };
  const scope = { kind: "subdivision" as const, name: "Maple Hill", filters: { features: ["map_backs_green"] } };
  // Before any check, map filters match nothing, and the summary says why.
  const before = matchSummary(scope, "detached");
  assert.equal(before.sales, 0);
  assert.deepEqual(before.mapData, { checked: 0, outside: 0, total: 4 });

  const loose = { ...scope, filters: withoutMap(scope.filters) };
  assert.equal(usesMap(scope.filters), true);
  const added = enqueueChecks(matchedHomes(loose, "detached").homes.map((h) => ({ id: h.id, lat: h.lat, lng: h.lng })), fake);
  assert.equal(added, 4);
  await drained();
  // Nothing is checked twice.
  assert.equal(enqueueChecks(homes.map((h) => ({ id: h.id, lat: h.lat, lng: h.lng })), fake), 0);
  assert.equal(seen.length, 4);

  const after = matchSummary(scope, "detached");
  assert.equal(after.sales, 1);
  assert.deepEqual(after.mapData, { checked: 3, outside: 1, total: 4 });
  const notBusy = monthStats({ kind: "subdivision", name: "Maple Hill", filters: { features: ["map_not_busy"] } }, "detached", lastMonth);
  assert.equal(notBusy.sales, 2);

  const listed = matchedHomes({ kind: "subdivision", name: "Maple Hill" }, "detached").homes;
  const green = listed.filter((h) => h.map?.backsGreen);
  assert.equal(green.length, 1);
  assert.equal(green[0].map?.greenName, "Maple Park");
  assert.equal(listed.find((h) => h.city === "Airdrie")?.map?.status, "outside");
});

test("a failed check is tried again next time", async () => {
  saveCheck("M1", { status: "error", error: "timeout" });
  let calls = 0;
  const added = enqueueChecks([{ id: "M1", lat: 51.05, lng: -114.1 }], async () => {
    calls++;
    return { status: "ok", backsGreen: true, busyRoad: false, cornerLot: false, culDeSac: false };
  });
  assert.equal(added, 1);
  await drained();
  assert.equal(calls, 1);
});
