import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { intelligence } from "../server/intelligence-data";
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
