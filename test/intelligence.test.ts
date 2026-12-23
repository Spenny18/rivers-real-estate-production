import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { intelligence, market } from "../server/intelligence-data";
const dir = mkdtempSync(join(tmpdir(), "lhc-insights-"));
process.env.DB_PATH = join(dir, "test.db");
const { sqlite } = await import("../server/storage");
after(() => {
  sqlite.close();
  rmSync(dir, { recursive: true, force: true });
});
test("Only the latest logged communication sets inbound priority; no writes", () => {
  const now = Date.now();
  const stamp = (n: number) => new Date(now - n).toISOString();
  sqlite
    .prepare(
      "insert into crm_contacts(fub_id,name,stage,synced_at) values('app-1','Test','Lead',?)",
    )
    .run(stamp(0));
  const add = sqlite.prepare(
    "insert into crm_activities(uid,kind,contact_fub_id,direction,occurred_at,synced_at) values(?,'text','app-1',?,?,?)",
  );
  add.run("one", "inbound", stamp(5000), stamp(0));
  assert.equal(intelligence(sqlite).queue[0].contact, "app-1");
  add.run("two", "outbound", stamp(1000), stamp(0));
  const before = sqlite.prepare("select total_changes() n").get();
  assert.equal(intelligence(sqlite).queue.length, 0);
  assert.deepEqual(sqlite.prepare("select total_changes() n").get(), before);
});
test("Missing or unsupported criteria cannot become a broad buyer match", () => {
  const add = sqlite.prepare(
    "insert into saved_searches(user_id,name,filters,created_at) values(1,'Test',?,?)",
  );
  for (const v of ["{", '{"unknown":1}', "{}"])
    add.run(v, new Date().toISOString());
  assert(intelligence(sqlite).searches.every((s) => "unsupported" in s));
});

test("Saved searches use their linked contact, not the creating admin", () => {
  sqlite.prepare("insert into saved_searches(user_id,contact_fub_id,name,filters,created_at) values(1,'app-1','Search',?,?)").run(JSON.stringify({cities:"Calgary"}),new Date().toISOString());
  const s = intelligence(sqlite).searches.at(-1);
  assert.equal(s?.name,"Test");
  assert(s && "rows" in s);
});

test("restricted reader accepts fixed views and rejects other operations", async () => {
  const { spawnSync } = await import("node:child_process");
  const { gunzipSync } = await import("node:zlib");
  const read = (payload: unknown) => spawnSync(process.execPath, [
    "--import", "tsx", "server/dashboard-reader.ts",
    Buffer.from(JSON.stringify(payload)).toString("base64url"),
  ], { encoding: "utf8" });
  const summary = read({view: "crm", input: {view: "summary"}});
  assert.equal(summary.status, 0, summary.stderr);
  const report = JSON.parse(gunzipSync(Buffer.from(summary.stdout.trim(), "base64")).toString());
  assert.equal(report.readOnly, true);
  assert.equal(typeof report.data.contacts, "number");
  for (const payload of [
    {view: "write"},
    {view: "crm", input: {view: "contacts", sql: "SELECT 1"}},
    {view: "mls", input: {mls: "invalid!"}},
  ]) {
    const denied = read(payload);
    assert.equal(denied.status, 1);
    assert.equal(denied.stdout, "");
  }
});

const emptyExtras = { mobile: 0, multiFamily: 0, land: 0, commercial: 0, rental: 0, agriculture: 0 };
test("Calgary sales split by subtype and include exactly 28 local calendar days", () => {
  const today = intelligence(sqlite).today;
  const add = sqlite.prepare(`INSERT INTO mls_history
    (id,city,status,property_type,property_sub_type,close_date,synced_at)
    VALUES (?, ?, ?, 'Residential', ?, date(?, ?), ?)`);
  function sale(id: string, type: string | null, days = 0, city = "Calgary", status = "S") {
    add.run(id, city, status, type, today, `-${days} days`, today);
  }
  sale("a", "Apartment");
  sale("b", "Row/Townhouse");
  sale("c", "Semi Detached (Half Duplex)");
  sale("d", "Detached");
  sale("e", "Land");
  sale("f", null);
  sale("g", "Townhouse", 27);
  sale("h", "Row", 28);
  sale("i", "Detached", 0, "Airdrie");
  sale("j", "Detached", 0, "Calgary", "X");
  const days = intelligence(sqlite).series;
  assert.equal(days.length, 2);
  assert.equal(days[0].row, 1);
  assert.deepEqual(days[1], {
    day: today, n: 4, apartment: 1, row: 1, semi_detached: 1, detached: 1, ...emptyExtras, unclassified: 2,
  });
  for (const d of days) {
    assert.equal(d.n, d.apartment + d.row + d.semi_detached + d.detached);
  }
});

test("inventory pairs active Calgary listings with the same class of sold homes over 30 days", () => {
  sqlite.transaction(() => {
    sqlite.exec("DELETE FROM mls_history; DELETE FROM mls_listings");
    const today = intelligence(sqlite).today;
    const list = sqlite.prepare(`INSERT INTO mls_listings
      (id,mls_number,full_address,list_price,city,status,property_type,property_sub_type,synced_at,created_at)
      VALUES (?, 'test', 'Fixture', 100000, ?, ?, 'Residential', ?, ?, ?)`);
    const sold = sqlite.prepare(`INSERT INTO mls_history
      (id,city,status,property_type,property_sub_type,close_date,synced_at)
      VALUES (?, ?, ?, 'Residential', ?, date(?, ?), ?)`);
    const types = ["Apartment", "Row/Townhouse", "Semi Detached (Half Duplex)", "Detached", null];
    types.forEach((type, i) => {
      list.run(String(i), "Calgary", "Active", type, today, today);
      sold.run(String(i), "Calgary", "S", type, today, "-29 days", today);
    });
    list.run("6", "Calgary", "Active", "Apartment", today, today);
    list.run("7", "Calgary", "Removed", "Townhouse", today, today);
    list.run("8", "Airdrie", "Active", "Detached", today, today);
    sold.run("6", "Calgary", "S", "Detached", today, "-30 days", today);
    sold.run("7", "Calgary", "S", "Detached", today, "+1 day", today);
    sold.run("8", "Airdrie", "S", "Detached", today, "0 days", today);
    sold.run("9", "Calgary", "X", "Apartment", today, "0 days", today);
    sold.run("10", "Calgary", "S", "Townhouse", today, "0 days", today);
    const { inventory, sales30 } = intelligence(sqlite);
    assert.deepEqual(sales30, { n: 5, apartment: 1, row: 2, semi_detached: 1, detached: 1, ...emptyExtras, unclassified: 1 });
    assert.deepEqual(inventory, { n: 5, apartment: 2, row: 1, semi_detached: 1, detached: 1, ...emptyExtras, unclassified: 1, fresh: 0, updated: today });
  })();
});

test("MLS property type takes priority over a residential-looking subtype across all windows", () => {
  sqlite.transaction(() => {
    sqlite.exec("DELETE FROM mls_history; DELETE FROM mls_listings");
    const today = intelligence(sqlite).today;
    const types = ["Residential", "Multi-Family", "Mobile", "Land", "Commercial", "Rental", "Agri-Business", "Unknown"];
    for (const type of types) {
      sqlite.prepare(`INSERT INTO mls_listings
        (id,mls_number,full_address,list_price,city,status,property_type,property_sub_type,list_date,synced_at,created_at)
        VALUES (?, ?, 'Fixture', 100000, 'Calgary', 'Active', ?, 'Apartment', ?, ?, ?)`)
        .run(type, type, type, today, today, today);
      sqlite.prepare(`INSERT INTO mls_history
        (id,city,status,property_type,property_sub_type,close_date,close_price,synced_at)
        VALUES (?, 'Calgary', 'S', ?, 'Apartment', ?, 100000, ?)`)
        .run(type, type, today, today);
    }
    const report = intelligence(sqlite);
    const counts = { n: 1, apartment: 1, row: 0, semi_detached: 0, detached: 0,
      mobile: 1, multiFamily: 1, land: 1, commercial: 1, rental: 1, agriculture: 1, unclassified: 1 };
    assert.deepEqual(report.inventory, { ...counts, fresh: 1, updated: today });
    assert.deepEqual(report.sales30, counts);
    assert.deepEqual(report.series, [{ ...counts, day: today }]);
    assert.deepEqual(report.recent.map(x => x.mls), ["Residential"]);
    assert.deepEqual(report.newest.map(x => x.mls), ["Residential"]);
  })();
});

test("Calgary district and community filters scope supply, sales and recent activity together", () => {
  sqlite.transaction(() => {
    sqlite.exec("DELETE FROM mls_history; DELETE FROM mls_listings");
    const today = market(sqlite).today;
    const active = sqlite.prepare(`INSERT INTO mls_listings
      (id,mls_number,full_address,list_price,previous_price,price_changed_at,city,status,property_type,
       property_sub_type,district,subdivision,list_date,synced_at,created_at)
      VALUES (?, ?, 'Fixture', 100000, 120000, ?, 'Calgary','Active','Residential',?,?,?,?,?,?)`);
    const sold = sqlite.prepare(`INSERT INTO mls_history
      (id,city,status,property_type,property_sub_type,district,subdivision,close_price,close_date,synced_at)
      VALUES (?, 'Calgary','S','Residential',?,?,?,100000,?,?)`);
    const cc = "CAL Zone CC";
    for (const [id, zone, name, type] of [
      ["a", cc, "Beltline", "Apartment"],
      ["b", cc, "Hillhurst", "Detached"],
      ["c", "CAL Zone N", "Carrington", "Row/Townhouse"],
      ["d", cc, "Beltline", "Apartment"],
    ]) {
      active.run(id,id,new Date().toISOString(),type,zone,name,today,today,today);
      if (id !== "d") sold.run(id,type,zone,name,today,today);
    }
    sold.run("e", "Semi Detached", cc, "Sold only", today, today);
    const district = market(sqlite, cc);
    assert.equal(district.inventory.n, 3);
    assert.equal(district.sales30.n, 3);
    assert.equal(district.sales30.semi_detached, 1);
    assert.equal(district.series[0].n, 3);
    assert.ok(district.areas.some(a => a.community === "Sold only"));
    const local = market(sqlite, cc, "Beltline");
    assert.equal(local.inventory.apartment, 2);
    assert.equal(local.sales30.apartment, 1);
    assert.equal(local.series[0].n, 1);
    assert.equal(local.recent.length, 1);
    assert.equal(local.cuts.length, 2);
    assert.equal(local.newest.length, 2);
    assert.equal(market(sqlite, "", "Sold only").inventory.n, 0);
    assert.equal(market(sqlite, "", "Sold only").sales30.n, 1);
    assert.equal(market(sqlite, cc, "Carrington").inventory.n, 0);
    assert.equal(market(sqlite, "", "' OR 1=1 --").sales30.n, 0);
    assert.equal(intelligence(sqlite).inventory.n, 4);
  })();
});

import { parsePriceRange } from "../shared/market-price";

test("market prices accept formatted CAD and reject malformed or reversed ranges", () => {
  assert.deepEqual(parsePriceRange("$500,000", "750000"), {min:500000, max:750000});
  assert.deepEqual(parsePriceRange("", "500000"), {min:undefined, max:500000});
  for (const bad of ["-1", "0.5", "1,23", "500k", "1e6", ["1"], "9007199254740992"]) {
    assert.equal(parsePriceRange(bad, ""), null);
  }
  assert.equal(parsePriceRange("500001", "500000"), null);
});

test("price bounds combine with location using asking prices for inventory and closing prices for sales", () => {
  sqlite.transaction(() => {
    sqlite.exec("DELETE FROM mls_history; DELETE FROM mls_listings");
    const today = market(sqlite).today;
    const zone = "CAL Zone CC";
    const list = sqlite.prepare(`INSERT INTO mls_listings
      (id,mls_number,full_address,list_price,city,status,property_type,property_sub_type,
       district,subdivision,list_date,synced_at,created_at)
      VALUES (?, ?, 'Fixture', ?, 'Calgary','Active','Residential',?,?,?,?,?,?)`);
    const sold = sqlite.prepare(`INSERT INTO mls_history
      (id,city,status,property_type,property_sub_type,district,subdivision,list_price,close_price,close_date,synced_at)
      VALUES (?, 'Calgary','S','Residential',?,?,?,?,?,?,?)`);
    for (const [id, type, area, ask, close] of [
      ["a","Apartment","Beltline",500000,499999],
      ["b","Apartment","Beltline",600000,500000],
      ["c","Detached","Beltline",600001,600000],
      ["d","Detached","Hillhurst",550000,550000],
      ["e","Detached","Beltline",499999,600001],
    ] as const) {
      list.run(id,id,ask,type,zone,area,today,today,today);
      sold.run(id,type,zone,area,ask,close,today,today);
    }
    const price = { min: 500000, max: 600000 };
    const r = market(sqlite, zone, "Beltline", price);
    assert.equal(r.inventory.n, 2);
    assert.equal(r.inventory.apartment, 2);
    assert.equal(r.inventory.detached, 0);
    assert.equal(r.sales30.apartment, 1);
    assert.equal(r.sales30.detached, 1);
    assert.equal(r.series[0].n, 2);
    assert.deepEqual(r.recent.map(x=>x.mls).sort(), ["b","c"]);
    assert.deepEqual(r.newest.map(x=>x.mls).sort(), ["a","b"]);
    assert.equal(market(sqlite, zone, "", price).inventory.n, 3);
    assert.equal(market(sqlite, "", "", {min:600000}).inventory.n, 2);
    assert.equal(market(sqlite, "", "", {max:500000}).sales30.n, 2);
    assert.equal(market(sqlite, "", "", {min:800000}).sales30.n, 0);
    assert.equal(market(sqlite).inventory.n, 5);
  })();
});
