// An expired listing whose home is listed again under a new MLS number must
// lead to the current listing, not show its old price as if it were live.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mls-relisting-"));
process.env.DB_PATH = path.join(dir, "test.db");

const { storage, sqlite } = await import("../server/storage");

function listing(id: string, status: string, price: number, createdAt: string, address = "25 Posthill Drive SW") {
  return storage.upsertMlsListing({
    id,
    mlsNumber: id,
    status,
    listPrice: price,
    fullAddress: address,
    city: "Calgary",
    subdivision: "Springbank Hill",
    syncedAt: createdAt,
    createdAt,
  } as any);
}

const old = listing("A2281353", "Removed", 3_349_900, "2026-01-10T00:00:00.000Z");
const middle = listing("A2330312", "Removed", 3_250_000, "2026-07-17T00:00:00.000Z");
const current = listing("A2350069", "Active", 2_995_000, "2026-10-03T00:00:00.000Z");
const elsewhere = listing("A9000001", "Removed", 1_000_000, "2026-03-01T00:00:00.000Z", "99 Nowhere Road SW");

test("an off-market listing finds the home's current listing", () => {
  assert.equal(storage.getMlsRelisting(old)?.id, current.id);
  assert.equal(storage.getMlsRelisting(middle)?.id, current.id);
  // Address match ignores case and stray spaces.
  sqlite.prepare(`UPDATE mls_listings SET full_address = ' 25 POSTHILL DRIVE SW' WHERE id = ?`).run(old.id);
  assert.equal(storage.getMlsRelisting(storage.getMlsListingById(old.id)!)?.id, current.id);
});

test("no relisting for the active listing itself, or a home not on the market", () => {
  assert.equal(storage.getMlsRelisting(current), undefined);
  assert.equal(storage.getMlsRelisting(elsewhere), undefined);
});

test("a listing with only a placeholder address never matches another", () => {
  const blankOld = listing("A9000002", "Removed", 500_000, "2026-02-01T00:00:00.000Z", "Calgary, AB");
  listing("A9000003", "Active", 600_000, "2026-09-01T00:00:00.000Z", "Calgary, AB");
  assert.equal(storage.getMlsRelisting(blankOld), undefined);
});

test("the clean address URL belongs to the current listing", () => {
  storage.invalidateMlsSlugCaches();
  const slug = storage.getMlsSeoSlug(current);
  assert.equal(slug, "25-posthill-drive-sw-springbank-hill-calgary");
  assert.match(storage.getMlsSeoSlug(storage.getMlsListingById(old.id)!), /-a2281353$/);
});

test("the off-market reason comes from the history when it has one", () => {
  storage.upsertMlsHistory([
    { id: middle.id, status: "X", listPrice: 3_250_000, offMarketDate: "2026-10-01", statusChangedAt: "2026-10-01T09:00:00", syncedAt: new Date().toISOString() } as any,
  ]);
  assert.deepEqual(storage.getMlsOffMarket(middle.id), { status: "Expired", date: "2026-10-01" });
  assert.equal(storage.getMlsOffMarket(old.id), undefined);
});
