import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { analyse, sweetSpot, stallsOf, ols, MIN_SALES } = await import("../server/report-insights");

// A made-up market with known answers: $450/sq ft up to 2,800 sq ft and $100
// after, $40K per garage stall, $60K for a walkout, a little noise.
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
function market(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const sqft = 1800 + Math.round(rand() * 2200);
    const stalls = 2 + (i % 3);
    const walkout = i % 2 === 0;
    const price = 250_000 + 450 * Math.min(sqft, 2800) + 100 * Math.max(0, sqft - 2800) + 40_000 * stalls + (walkout ? 60_000 : 0) + (rand() - 0.5) * 30_000;
    return {
      id: `S${i}`,
      price,
      listPrice: price / (walkout ? 0.99 : 0.97),
      dom: walkout ? 12 : 25,
      sqft,
      beds: 4,
      baths: 3,
      year: 2010 + (i % 8),
      lot: 5000 + (i % 5) * 300,
      stalls,
      walkout,
      finishedBasement: null,
      backsGreen: null,
      cornerLot: null,
      culDeSac: null,
      busyRoad: null,
      monthsAgo: i % 12,
    };
  });
}

test("feature values and the size sweet spot come back out of the sales", () => {
  const r = analyse(market(80));
  const by = new Map(r.insights.map((i) => [i.key, i]));
  const garage = by.get("garage")!;
  assert.ok(Math.abs(garage.value! - 40_000) < 8_000, `garage ${garage.value}`);
  assert.match(garage.title, /Third garage stall/);
  const walk = by.get("walkout")!;
  assert.ok(Math.abs(walk.value! - 60_000) < 12_000, `walkout ${walk.value}`);
  assert.match(walk.text, /99\.0% of asking against 97\.0%/);
  assert.match(walk.text, /median 12 days against 25/);
  const size = by.get("sqft")!;
  assert.equal(size.title, "Square-footage sweet spot");
  assert.ok(Math.abs(size.value! - 2800) <= 200, `sweet spot ${size.value}`);
  assert.equal(walk.strength, "strong");
});

test("too few sales says so instead of guessing", () => {
  const r = analyse(market(MIN_SALES - 1));
  assert.equal(r.insights.length, 0);
  assert.match(r.note!, /too few/);
});

test("a straight line has no sweet spot", () => {
  const sales = market(60).map((s) => ({ ...s, price: 100_000 + 400 * s.sqft! }));
  assert.equal(sweetSpot(sales), null);
});

test("garage stalls come from the count or the parking words", () => {
  assert.equal(stallsOf({ garageSpaces: 3, parking: null }), 3);
  assert.equal(stallsOf({ garageSpaces: null, parking: "Triple Garage Attached" }), 3);
  assert.equal(stallsOf({ garageSpaces: null, parking: "Quad or More Attached" }), 4);
  assert.equal(stallsOf({ garageSpaces: null, parking: "Double Carport" }), 0);
  assert.equal(stallsOf({ garageSpaces: null, parking: null }), null);
});

test("least squares recovers a known line", () => {
  const X = Array.from({ length: 20 }, (_, i) => [1, i]);
  const r = ols(X, X.map(([, x]) => 3 + 2 * x))!;
  assert.ok(Math.abs(r.beta[0] - 3) < 1e-3 && Math.abs(r.beta[1] - 2) < 1e-3);
});
