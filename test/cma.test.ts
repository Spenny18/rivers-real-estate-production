import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rivers-cma-"));
process.env.DB_PATH = path.join(tmp, "cma.db");
const { sqlite } = await import("../server/storage");
const { generateCma, findSubjects, fitSoldPrices } = await import("../server/cma");
const now = new Date("2026-12-25T02:45:00Z");
const subject = {
  address: "431 Patterson Boulevard Southwest",
  city: "Calgary",
  community: "Patterson",
  sqft: 3438.49,
  year: 2025,
  beds: 4,
};
const scope = {
  kind: "subdivision" as const,
  name: "Patterson",
  filters: { yearMin: 2020, bedsMin: 4, features: ["two_storey"] },
};
function add(
  id: string,
  address: string,
  end: string,
  price: number | null,
  area = 3400,
  status = "S",
  start = "2026-06-02",
) {
  sqlite
    .prepare(
      `INSERT INTO mls_history
    (id, full_address, city, subdivision, status, list_date, close_date, close_price, list_price, off_market_date,
    property_type,property_sub_type,year_built,beds,sqft,architectural_style,synced_at)
    VALUES (?,?, 'Calgary','Patterson',?,?,?, ?,2200000,?,'Residential','Detached',2025,4,?,'2 Storey',?)`,
    )
    .run(id, address, status, start, status === "S" ? end : null, price, end, area, now.toISOString());
}
add("A431", "431 Patterson Boulevard SW", "2026-12-10", 2100000);
add("A407", "407 Patterson Boulevard SW", "2026-11-17", 1930000, 3677);
add("A406", "406 Patterson Boulevard SW", "2026-06-25", 2040000);
add("A405", "405 Patterson Boulevard SW", "2026-06-24", 2300000);
add("A403", "403 Patterson Boulevard SW", "2026-12-24", 2380000);
add("A402", "402 Patterson Boulevard SW", "2026-08-10", 1900000, 0);
add("A401", "401 Patterson Boulevard SW", "2026-11-10", 1200000, 1800);
add("A427", "427 Patterson Boulevard SW", "2026-11-05", null, 4053, "X");
add("A400", "407 PATTERSON BOULEVARD SW", "2026-08-01", null, 3677, "T");
add("A399", "399 Patterson Boulevard SW", "2026-12-25", 2000000);
test("CMA looks up historical subjects by address or MLS independently of comparison filters", () => {
  assert.equal(findSubjects(subject.address)[0].id, "A431");
  assert.equal(findSubjects("a431")[0].sold, 2100000);
});
test("CMA extends the chart while preserving six-month statistics and excluding the subject", () => {
  const d = generateCma(scope, "detached", subject, now);
  assert.equal(d.end, "2026-12-24");
  assert.equal(d.six, "2026-06-25");
  assert.deepEqual(d.comps.map((x) => x.id).sort(), ["A403", "A405", "A406", "A407"]);
  assert.equal(d.estimate, Math.round(((2040000 + 2300000) / 6800) * subject.sqft));
  assert.equal(d.oldestSale, "2026-06-24");
  assert.equal(d.olderCount, 1);
  assert.equal(d.months.length, 24);
  assert.equal(
    d.months.reduce((n, m) => n + m.count, 0),
    6,
  );
  assert.deepEqual(d.windows[1].similar, { sold: 3, offered: 4 });
  assert.deepEqual(d.windows[3].all, { sold: 1, offered: 1 });
});
test("CMA honours manual choices, withholds a thin estimate, and never adds expired listings to the graph", () => {
  const d = generateCma(
    {
      ...scope,
      filters: { ...scope.filters, excludeIds: ["A403", "A406", "A405"], includeIds: ["A401", "A427"] },
    },
    "detached",
    subject,
    now,
  );
  assert.deepEqual(
    d.comps.map((c) => c.id),
    ["A401", "A407"],
  );
  assert.equal(d.estimate, null);
  const empty = generateCma(scope, "row", subject, now);
  assert.equal(empty.comps.length, 0);
  assert.equal(empty.windows[0].all.offered, 0);
});

test("a custom comparison band narrows the chart without changing the broader market", () => {
  const result = generateCma(scope, "detached", { ...subject, sizeBand: [3000, 3500] }, now);
  assert.equal(result.windows[1].all.sold, 5);
  assert.equal(result.windows[1].similar.sold, 2);
  assert.deepEqual(result.comps.map((c) => c.id).sort(), ["A403", "A405", "A406"]);
});

test("sold-only least squares is independent of the subject and price scenario", () => {
  const sales = [
    { sqft: 3677.25, sale: 1930000 },
    { sqft: 3282, sale: 2338000 },
    { sqft: 3258.43, sale: 1866000 },
  ];
  const line = fitSoldPrices(sales, 3438.49)!;
  assert.equal(Math.round(line.subject.price), 2032564);
  assert.equal(line.outside, false);
  assert.ok(line.left.price > line.right.price);
  const ascending = fitSoldPrices(
    [
      { sqft: 1200, sale: 550000 },
      { sqft: 1000, sale: 500000 },
    ],
    1100,
  )!;
  assert.equal(ascending.subject.price, 525000);
  assert.equal(ascending.slope, 250);
  const beyond = fitSoldPrices(sales, 3900)!;
  assert.deepEqual(beyond.left, line.left);
  assert.deepEqual(beyond.right, line.right);
  assert.equal(beyond.outside, true);
  assert.equal(fitSoldPrices([sales[0]], 3000), null);
  assert.equal(fitSoldPrices([sales[0], sales[0]], 3000), null);
  assert.equal(
    fitSoldPrices(
      [
        { sqft: 1000, sale: 400000 },
        { sqft: 1400, sale: 400000 },
      ],
      1200,
    )?.subject.price,
    400000,
  );
});

test("CMA adds distinct sales beyond two years only when needed, stopping at six", () => {
  sqlite.exec("SAVEPOINT more_sales");
  try {
    add("repeat", "407 PATTERSON BLVD SW", "2025-01-22", 1900000, 3677, "S", "2025-01-01");
    add("five", "501 Patterson Boulevard SW", "2025-01-11", 2100000, 3350, "S", "2025-01-01");
    add("six", "502 Patterson Boulevard SW", "2024-12-02", 2200000, 3300, "S", "2024-11-01");
    add("extra", "503 Patterson Boulevard SW", "2024-11-01", 2300000, 3450, "S", "2024-10-01");
    const d = generateCma(scope, "detached", subject, now);
    assert.equal(d.comps.length, 6);
    assert.deepEqual(
      d.comps.slice(-2).map((c) => c.id),
      ["five", "six"],
    );
    assert.equal(d.oldestSale, "2024-12-02");
    assert.equal(d.olderCount, 3);
    assert.equal(
      d.months.reduce((sum, m) => sum + m.count, 0),
      8,
    );
    for (let i = 1; i <= 6; i++) add("new" + i, i + " Street SW", "2026-12-01", 2000000, 3200 + i);
    const recent = generateCma(scope, "detached", subject, now);
    assert.equal(recent.comps.length, 6);
    assert.equal(recent.olderCount, 0);
    assert.equal(recent.oldestSale, recent.six);
  } finally {
    sqlite.exec("ROLLBACK TO more_sales; RELEASE more_sales");
  }
});
