import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contact-alerts-"));
process.env.DB_PATH = path.join(dir, "test.db");

const contacts = await import("../server/contacts");
await import("../server/tracking");
const { sqlite, storage } = await import("../server/storage");
const alerts = await import("../server/contact-alerts");
const { buildAlertPreview } = await import("../server/lead-alert-cron");

const USER = 1;
const sam = contacts.createNativeContact({ name: "Sam Lee", email: "sam@example.com", stage: "Lead" }).fubId;
const noEmail = contacts.createNativeContact({ name: "Pat Phone", phone: "(403) 555-0199", stage: "Lead" }).fubId;

test("an alert set up on a contact emails the contact's current address", () => {
  const r = alerts.createContactAlert(sam, USER, {
    name: "Aspen Woods · 4+ bed",
    frequency: "weekly",
    filters: { subdivisions: "Aspen Woods", minPrice: 900000, beds: "4", baths: "any", bogus: "dropped", q: "" },
  });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.alert.source, "contact");
  assert.equal(r.alert.frequency, "weekly");
  assert.equal(r.alert.sendsTo, "sam@example.com");
  // Only filters the search understands are kept; "any" and blanks are dropped.
  assert.deepEqual(r.alert.filters, { subdivisions: "Aspen Woods", minPrice: 900000, beds: "4" });

  const row = storage.getSavedSearchById(r.alert.id)!;
  assert.equal((row as any).contactFubId, sam);
  assert.equal(row.emailAlerts, true);
  assert.equal(row.emailRecipient, null);

  // The email follows the contact: change it on the contact, the alert goes there.
  sqlite.prepare(`UPDATE crm_contacts SET email = 'sam.lee@example.com' WHERE fub_id = ?`).run(sam);
  assert.deepEqual(alerts.alertRecipient(row as any), { email: "sam.lee@example.com", name: "Sam" });
  const preview = buildAlertPreview(r.alert.id)!;
  assert.equal(preview.recipient, "sam.lee@example.com");
  assert.match(preview.html, /Hi Sam/);
  sqlite.prepare(`UPDATE crm_contacts SET email = 'sam@example.com' WHERE fub_id = ?`).run(sam);
});

test("an override address wins; the greeting still uses the contact's first name", () => {
  const r = alerts.createContactAlert(sam, USER, { name: "For their spouse", emailRecipient: "partner@example.com" });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.alert.sendsTo, "partner@example.com");
  assert.deepEqual(alerts.alertRecipient({ emailRecipient: "partner@example.com", contactFubId: sam }), {
    email: "partner@example.com",
    name: "Sam",
  });
});

test("a contact with no email needs an address typed for the alert", () => {
  const refused = alerts.createContactAlert(noEmail, USER, { name: "Condos" });
  assert.equal(refused.ok, false);
  assert.equal(!refused.ok && refused.status, 400);
  assert.match(!refused.ok ? refused.message : "", /no email address/);

  const ok = alerts.createContactAlert(noEmail, USER, { name: "Condos", emailRecipient: "pat@example.com" });
  assert.ok(ok.ok);
});

test("bad input is refused", () => {
  assert.equal(alerts.createContactAlert("nobody", USER, { name: "X" }).ok, false);
  assert.equal(alerts.createContactAlert(sam, USER, { name: "  " }).ok, false);
  // Instant is for listing alerts; a snapshot every hourly sync would be spam.
  assert.equal(alerts.createContactAlert(sam, USER, { name: "X", alertType: "snapshot", frequency: "instant" }).ok, false);
  assert.equal(alerts.createContactAlert(sam, USER, { name: "X", alertType: "spam" }).ok, false);
  assert.equal(alerts.createContactAlert(sam, USER, { name: "X", emailRecipient: "not-an-email" }).ok, false);
});

test("a contact's list also shows alerts from their website lead and their portal", () => {
  const lead = storage.createLead({ name: "Sam Lee", email: "Sam@Example.com", message: "Hi", source: "Website", status: "new" } as any);
  storage.createSavedSearch({ userId: USER, leadId: lead.id, name: "From the lead", filters: {} });
  sqlite.prepare(`INSERT INTO account_users (lead_id, email, created_at) VALUES (?, 'sam@example.com', ?)`).run(lead.id, new Date().toISOString());
  const portalId = (sqlite.prepare(`SELECT id FROM account_users WHERE email = 'sam@example.com'`).get() as { id: number }).id;
  const portal = storage.createSavedSearch({ userId: USER, leadId: lead.id, name: "Their own", filters: {} });
  sqlite.prepare(`UPDATE saved_searches SET account_user_id = ? WHERE id = ?`).run(portalId, portal.id);
  // Someone else's alert isn't listed.
  storage.createSavedSearch({ userId: USER, emailRecipient: "other@example.com", name: "Someone else", filters: {} });

  const list = alerts.listContactAlerts(sam);
  const byName = new Map(list.map((a) => [a.name, a]));
  assert.equal(byName.get("Aspen Woods · 4+ bed")?.source, "contact");
  assert.equal(byName.get("From the lead")?.source, "lead");
  assert.equal(byName.get("From the lead")?.sendsTo, "Sam@Example.com");
  assert.equal(byName.get("Their own")?.source, "portal");
  assert.equal(byName.has("Someone else"), false);
  // Pat's contact-linked alert isn't Sam's.
  assert.equal(byName.has("Condos"), false);
});

test("paused alerts don't fire; active contact alerts do", () => {
  const due = storage.dueSavedSearches().map((s) => s.name);
  assert.ok(due.includes("Aspen Woods · 4+ bed"));
  const a = alerts.listContactAlerts(sam).find((x) => x.name === "Aspen Woods · 4+ bed")!;
  storage.updateSavedSearch(a.id, { emailAlerts: false });
  assert.ok(!storage.dueSavedSearches().some((s) => s.id === a.id));
  assert.equal(alerts.listContactAlerts(sam).find((x) => x.id === a.id)?.emailAlerts, false);
});

test("labels for contact-linked searches", () => {
  const labels = alerts.contactLabels([sam, "missing", ""]);
  assert.deepEqual(labels.get(sam), { name: "Sam Lee", email: "sam@example.com" });
  assert.equal(labels.has("missing"), false);
});

// ---- Suggestions from what they've viewed ----------------------------------------------

function view(email: string, daysAgo: number, listing: { price?: number; beds?: number; neighbourhood?: string }) {
  sqlite
    .prepare(`INSERT INTO web_events (email, kind, path, title, props, occurred_at) VALUES (?, 'listing_view', '/mls/x', 'x', ?, ?)`)
    .run(email, JSON.stringify({ listing }), new Date(Date.now() - daysAgo * 86400_000).toISOString());
}
function mls(id: string, subdivision: string) {
  sqlite
    .prepare(
      `INSERT INTO mls_listings (id, mls_number, list_price, full_address, city, province, subdivision, status, synced_at, created_at)
       VALUES (?, ?, 1000000, '1 Test St', 'Calgary', 'AB', ?, 'Active', ?, ?)`,
    )
    .run(id, id, subdivision, new Date().toISOString(), new Date().toISOString());
}

test("a new alert starts from the communities, prices and beds they've been viewing", () => {
  mls("S1", "Aspen Woods");
  mls("S2", "Springbank Hill");
  view("viewer@example.com", 2, { price: 1_050_000, beds: 4, neighbourhood: "aspen woods" });
  view("viewer@example.com", 3, { price: 1_200_000, beds: 5, neighbourhood: "Aspen Woods" });
  view("viewer@example.com", 5, { price: 980_000, beds: 4, neighbourhood: "Springbank Hill" });
  // Not in the MLS feed: left out of the communities.
  view("viewer@example.com", 6, { price: 1_100_000, beds: 4, neighbourhood: "Made Up Place" });
  // Too long ago to count.
  view("viewer@example.com", 400, { price: 5_000_000, beds: 7, neighbourhood: "Mount Royal" });

  const s = alerts.suggestAlert(" Viewer@Example.com ")!;
  assert.ok(s);
  assert.equal(s.basedOn, 4);
  assert.equal(s.filters.subdivisions, "Aspen Woods,Springbank Hill");
  assert.equal(s.name, "Aspen Woods & Springbank Hill");
  // 980K × 0.9 → 875K; 1.2M × 1.1 → 1.325M (to the nearest 25K, outward).
  assert.equal(s.filters.minPrice, 875_000);
  assert.equal(s.filters.maxPrice, 1_325_000);
  assert.equal(s.filters.beds, "4");
});

test("no views, no suggestion", () => {
  assert.equal(alerts.suggestAlert("quiet@example.com"), null);
  assert.equal(alerts.suggestAlert(null), null);
});

test("a contact's listing alert can be instant", () => {
  const r = alerts.createContactAlert(sam, USER, { name: "Instant one", frequency: "instant" });
  assert.equal(r.ok, true);
  const row = storage.getSavedSearchById((r as any).alert.id)!;
  assert.equal(row.frequency, "instant");
  assert.ok(storage.instantSavedSearches().some((s) => s.id === row.id));
});

test("dashboard buyer searches start paused even without a contact email", () => {
  const r = alerts.createContactAlert(noEmail, USER, {
    name: "Dashboard buyer search",
    filters: { cities: "Calgary", maxPrice: 800000 },
  }, true);
  assert(r.ok);
  assert.equal(r.alert.active, false);
  assert.equal(r.alert.emailAlerts, false);
  assert.equal(r.alert.filters.maxPrice, 800000);
});
