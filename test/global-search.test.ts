import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "global-search-"));
process.env.DB_PATH = path.join(dir, "test.db");

const { storage, sqlite } = await import("../server/storage");
const { globalSearch, queryTokens } = await import("../server/global-search");
const { addTask } = await import("../server/notes-tasks");

const now = new Date().toISOString();
storage.upsertCrmContacts([
  { fubId: "9001", name: "Ralph Mendoza", email: "ralph.m@example.com", phone: "403 555 0101", stage: "Lead", tags: "[]", raw: "{}", syncedAt: now, lastActivityAt: "2026-12-01T00:00:00Z" },
  { fubId: "9002", name: "Emerald Ralphson", email: "em@example.com", phone: "(587) 222-3333", tags: "[]", raw: "{}", syncedAt: now, lastActivityAt: "2026-12-10T00:00:00Z" },
  { fubId: "9003", name: "Someone Else", email: "else@example.com", phone: "403 111 2222", tags: "[]", raw: "{}", syncedAt: now },
]);
storage.upsertCrmDeals([
  { fubId: "d1", name: "Mendoza purchase", value: 850000, stageName: "Offer", contactFubId: "9001", raw: "{}", syncedAt: now },
]);
addTask({ title: "Call Ralph about the Aspen showing", contactId: "9001", dueAt: "2026-12-20T17:00:00Z" });
sqlite
  .prepare(`INSERT INTO deals (title, address, kind, status, crm_contact_fub_id, created_at, updated_at) VALUES (?, ?, 'purchase', 'active', ?, ?, ?)`)
  .run("123 Quirkwood Way SW", "123 Quirkwood Way SW", "9001", now, now);
sqlite
  .prepare(`INSERT INTO mls_listings (id, mls_number, list_price, full_address, subdivision, status, synced_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  .run("A2199999", "A2199999", 975000, "88 Quirkwood Drive SW, Calgary", "Aspen Woods", "Active", now, now);
sqlite
  .prepare(`INSERT INTO blog_posts (slug, title, excerpt, body, hero_image, published_at, status) VALUES (?, ?, ?, ?, ?, ?, 'draft')`)
  .run("quirkwood-guide", "Living in Quirkwood: a buyer's guide", "x", "x", "/x.jpg", now);

const types = (q: string) => globalSearch(q).map((g) => g.type);
const hits = (q: string, type: string) => globalSearch(q).find((g) => g.type === type)?.hits ?? [];

test("finds contacts by any part of their name, best name match first", () => {
  const found = hits("ralph", "contact");
  assert.deepEqual(found.map((h) => h.id), ["9001", "9002"]);
  assert.equal(found[0].href, "/admin/crm?contact=9001");
  assert.match(found[0].subtitle ?? "", /ralph\.m@example\.com/);
});

test("every word has to match, in any field", () => {
  assert.deepEqual(hits("ralph mendoza", "contact").map((h) => h.id), ["9001"]);
  assert.deepEqual(hits("mendoza example", "contact").map((h) => h.id), ["9001"]);
  assert.deepEqual(hits("ralph nobody", "contact"), []);
});

test("phone numbers match however they're typed", () => {
  for (const q of ["5872223333", "587-222-3333", "(587) 222"]) {
    assert.deepEqual(hits(q, "contact").map((h) => h.id), ["9002"], q);
  }
});

test("searches tasks, transactions, the pipeline, MLS and posts", () => {
  assert.equal(hits("aspen showing", "task")[0]?.href, "/admin/crm?contact=9001");
  assert.equal(hits("quirkwood way", "deal")[0]?.href, "/admin/deals/1");
  assert.equal(hits("mendoza", "pipeline")[0]?.subtitle, "Offer · $850,000 · Ralph Mendoza");
  const mls = hits("quirkwood drive", "mls")[0];
  assert.equal(mls?.href, "/mls/A2199999");
  assert.equal(mls?.external, true);
  assert.equal(hits("A2199999", "mls").length, 1);
  assert.equal(hits("aspen woods", "mls").length, 1);
  assert.equal(hits("quirkwood", "post")[0]?.href, "/admin/blog?post=quirkwood-guide");
  assert.deepEqual(types("quirkwood"), ["deal", "mls", "post"]);
});

test("short or empty queries return nothing; wildcards are literal", () => {
  assert.deepEqual(globalSearch(""), []);
  assert.deepEqual(globalSearch("r"), []);
  assert.deepEqual(globalSearch("%%"), []);
  assert.deepEqual(queryTokens("50% off_"), ["50\\%", "off\\_"]);
});
