import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "instant-alerts-"));
process.env.DB_PATH = path.join(dir, "test.db");
process.env.RESEND_API_KEY = "re_test";
process.env.RESEND_FROM_EMAIL = "alerts@example.test";
process.env.SPENCER_NOTIFY_EMAIL = "";
process.env.PUBLIC_ORIGIN = "https://riversrealestate.ca";

// A fake Resend: records every email and says yes.
const emails: Array<{ to: string; subject: string; html: string }> = [];
globalThis.fetch = (async (url: any, init: any) => {
  if (String(url).includes("api.resend.com")) {
    const b = JSON.parse(init.body);
    emails.push({ to: b.to[0], subject: b.subject, html: b.html });
    return new Response(JSON.stringify({ id: `em_${emails.length}` }), { status: 200 });
  }
  return new Response("{}", { status: 404 });
}) as any;

const { storage, sqlite } = await import("../server/storage");
const { runInstantAlerts, runLeadAlertCycle } = await import("../server/lead-alert-cron");

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

function listing(id: string, opts: { price?: number; hood?: string; createdAt?: string } = {}) {
  const at = opts.createdAt ?? new Date().toISOString();
  return storage.upsertMlsListing({
    id,
    mlsNumber: id,
    status: "Active",
    listPrice: opts.price ?? 900_000,
    fullAddress: `${id} Test Street SW`,
    neighbourhood: opts.hood ?? "Aspen Woods",
    syncedAt: at,
    createdAt: at,
  } as any);
}

function alert(over: any = {}) {
  const a = storage.createSavedSearch({
    userId: 1,
    emailRecipient: "buyer@example.test",
    name: "Aspen Woods homes",
    filters: { neighbourhood: "Aspen Woods" },
    frequency: "instant",
    ...over,
  });
  // Created an hour ago, so listings from before then are history.
  sqlite.prepare(`UPDATE saved_searches SET created_at = ? WHERE id = ?`).run(over.createdAt ?? ago(60), a.id);
  return storage.getSavedSearchById(a.id)!;
}

beforeEach(() => {
  emails.length = 0;
  sqlite.exec(`DELETE FROM saved_searches; DELETE FROM mls_listings; DELETE FROM mls_price_history;`);
});

test("a re-sync keeps the date a listing first appeared", () => {
  const first = listing("L1", { createdAt: ago(600) });
  const again = listing("L1"); // the sync stamps every row with "now"
  assert.equal(again.createdAt, first.createdAt);
  assert.ok(again.syncedAt > first.syncedAt);
});

test("an instant alert emails new matches, then nothing until something changes", async () => {
  listing("OLD", { createdAt: ago(600) }); // before the alert existed
  listing("ELSEWHERE", { hood: "Bowness" }); // doesn't match
  const a = alert();
  listing("NEW1");

  const r1 = await runInstantAlerts();
  assert.deepEqual(r1, { scanned: 1, sent: 1, skipped: 0, errors: 0 });
  assert.equal(emails.length, 1);
  assert.equal(emails[0].to, "buyer@example.test");
  assert.equal(emails[0].subject, "1 new listing for Aspen Woods homes");
  assert.match(emails[0].html, /NEW1 Test Street/);
  assert.doesNotMatch(emails[0].html, /OLD Test Street|ELSEWHERE/);
  assert.match(emails[0].html, /since my last email/);
  const afterFirst = storage.getSavedSearchById(a.id)!;
  assert.ok(afterFirst.lastSentAt);
  assert.equal(afterFirst.lastMatchCount, 1);

  // The next sync re-upserts the same listings: nothing new, no email, and
  // the watermark stays put.
  listing("NEW1");
  listing("OLD");
  const r2 = await runInstantAlerts();
  assert.deepEqual(r2, { scanned: 1, sent: 0, skipped: 1, errors: 0 });
  assert.equal(emails.length, 1);
  assert.equal(storage.getSavedSearchById(a.id)!.lastSentAt, afterFirst.lastSentAt);

  // A price cut on an old listing and a brand-new listing go out together,
  // and NEW1 isn't sent again.
  listing("OLD", { price: 850_000 });
  listing("NEW2");
  const r3 = await runInstantAlerts();
  assert.equal(r3.sent, 1);
  assert.equal(emails.length, 2);
  assert.match(emails[1].html, /NEW2 Test Street/);
  assert.match(emails[1].html, /OLD Test Street/);
  assert.doesNotMatch(emails[1].html, /NEW1 Test Street/);
  assert.equal(storage.getSavedSearchById(a.id)!.lastMatchCount, 2);
});

test("a price increase isn't a match", async () => {
  listing("UP", { createdAt: ago(600) });
  alert();
  listing("UP", { price: 950_000 });
  const r = await runInstantAlerts();
  assert.equal(r.skipped, 1);
  assert.equal(emails.length, 0);
});

test("only active instant alerts with email on run after a sync", async () => {
  alert({ name: "paused", active: false });
  alert({ name: "no email", emailAlerts: false });
  alert({ name: "daily", frequency: "daily" });
  alert({ name: "live" });
  listing("NEW1");
  const r = await runInstantAlerts();
  assert.equal(r.scanned, 1);
  assert.equal(emails.length, 1);
  assert.match(emails[0].subject, /for live$/);
});

test("the hourly cadence cron still leaves instant alerts to the sync", async () => {
  alert();
  listing("NEW1");
  assert.equal(storage.dueSavedSearches().length, 0);
  const r = await runLeadAlertCycle();
  assert.equal(r.scanned, 0);
  assert.equal(emails.length, 0);
});

test("a daily digest counts only listings first seen in the last day, not every re-synced one", async () => {
  listing("OLD", { createdAt: ago(3 * 24 * 60) });
  listing("OLD"); // re-synced just now: synced_at is fresh, created_at isn't
  listing("FRESH", { createdAt: ago(60) });
  const snap = storage.marketSnapshot({ filters: { neighbourhood: "Aspen Woods" }, daysBack: 1 });
  assert.equal(snap.newListings, 1);
  assert.deepEqual(snap.samples.newListings.map((l: any) => l.id), ["FRESH"]);
});

test("a market snapshot set to instant goes out daily, not after every sync", async () => {
  const snap = alert({ name: "stats", alertType: "snapshot" });
  listing("NEW1");
  assert.equal((await runInstantAlerts()).scanned, 0);
  assert.deepEqual(storage.dueSavedSearches().map((s) => s.id), [snap.id]);
});

test("the one-time fix resets created_at from the MLS list date", async () => {
  listing("A");
  listing("B");
  listing("C");
  sqlite.prepare(`UPDATE mls_listings SET list_date = '2026-01-15' WHERE id = 'A'`).run();
  sqlite.prepare(`UPDATE mls_listings SET list_date = NULL, status_changed_at = '2026-02-01T10:00:00.000Z' WHERE id = 'B'`).run();
  sqlite.prepare(`UPDATE mls_listings SET list_date = NULL, status_changed_at = NULL WHERE id = 'C'`).run();
  const { resetMlsCreatedAtFromListDate } = await import("../server/storage");
  assert.equal(resetMlsCreatedAtFromListDate(), 3);
  const at = (id: string) => (sqlite.prepare(`SELECT created_at AS c FROM mls_listings WHERE id = ?`).get(id) as { c: string }).c;
  assert.equal(at("A"), "2026-01-15T12:00:00.000Z");
  assert.equal(at("B"), "2026-02-01T10:00:00.000Z");
  assert.equal(at("C"), "2000-01-01T00:00:00.000Z");
  // None of them is new to an instant alert any more.
  alert();
  assert.equal((await runInstantAlerts()).sent, 0);
});

test("draft preview pages active matches, shows the manual email window and never saves or sends", async () => {
  const { previewDraft } = await import("../server/lead-alert-cron");
  for (let i = 0; i < 14; i++) listing("D" + i, {price:620000, createdAt: ago(i * 240)});
  listing("Above", {price:620001});
  listing("Other", {price:500000, hood:"Bowness"});
  sqlite.exec("UPDATE mls_listings SET city='Calgary', beds=4, property_sub_type='Detached', subdivision=neighbourhood");
  const input = {filters:{maxPrice:620000, beds:"4", cities:"Calgary", subdivisions:"Aspen Woods",
    propertySubTypes:"Detached,Semi Detached (Half Duplex)"}, frequency:"instant"};
  const changes = () => sqlite.prepare("select total_changes() as n").get();
  const before = changes();
  const first = previewDraft(input)!;
  assert.equal(first.activePreview.total,14);
  assert.equal(first.activePreview.items.length,12);
  assert.equal(first.newListings,6);
  assert.equal(first.daysBack,1);
  const second = previewDraft({...input, page:1})!;
  assert.equal(second.activePreview.items.length,2);
  assert.equal(new Set([...first.activePreview.items,...second.activePreview.items].map(l=>l.id)).size,14);
  assert.equal(previewDraft({...input, frequency:"weekly",alertType:"snapshot"})!.newListings,14);
  assert.equal(previewDraft({...input, filters:{...input.filters,q:"D13"}})!.activePreview.total,1);
  assert.equal(previewDraft({...input, filters:{...input.filters,beds:"5"}})!.activePreview.total,0);
  assert.equal(previewDraft({...input,page:-1}),null);
  assert.deepEqual(changes(),before);
  assert.equal(emails.length,0);
});

test("one-time email contains only reviewed active properties and never changes saved searches", async () => {
  const { createNativeContact } = await import("../server/contacts");
  const { sendSelectedHomes, previewSelectedHomes } = await import("../server/selected-homes");
  const { setSubscribed } = await import("../server/email-prefs");
  const recipient = "selected@example.test";
  const contact = createNativeContact({name:"Test Client", email:recipient, stage:"Lead"}).fubId;
  const homes = ["PICK1","PICK2"].map(id => {
    const {listPrice, fullAddress, mlsNumber} = listing(id);
    return {id,listPrice,fullAddress,mlsNumber};
  });
  listing("NOTCHOSEN");
  const input = {recipient, override:false, homes, requestId:crypto.randomUUID()};
  const saved = () => sqlite.prepare("select * from saved_searches").all();
  const before = saved();
  assert.equal((await sendSelectedHomes(contact, {...input,homes:[]})).status,400);
  assert.equal((await sendSelectedHomes(contact, {...input,homes:[homes[0],homes[0]]})).status,400);
  assert.equal((await sendSelectedHomes(contact, {...input,recipient:"changed@example.test"})).status,409);
  assert.equal((await sendSelectedHomes(contact, {...input,homes:[homes[0],{...homes[1],listPrice:100}]})).status,409);
  assert.equal(emails.length,0);
  assert.equal((await sendSelectedHomes(contact,input)).status,409);
  const custom = {...input, message:"Hi Sam,\n\nI liked these <homes> & views.\n<script>test</script>"};
  const preview = previewSelectedHomes(contact, custom);
  assert.ok(preview.html && preview.previewId);
  assert.match(preview.html,/Hi Sam,<br><br>I liked these &lt;homes&gt; &amp; views/);
  assert.doesNotMatch(preview.html,/<script>|I picked these properties/);
  assert.equal(previewSelectedHomes(contact,{...custom,message:"a".repeat(3001)}).status,400);
  assert.equal((await sendSelectedHomes(contact,{...input,previewId:preview.previewId})).status,409);
  assert.equal((await sendSelectedHomes(contact,{...custom,homes:[homes[0]],previewId:preview.previewId})).status,409);
  assert.equal(emails.length,0);
  assert.deepEqual(saved(),before);
  assert.equal((await sendSelectedHomes(contact,{...custom,previewId:preview.previewId})).status,200);
  assert.equal(emails[0].subject,preview.subject);
  assert.equal(emails[0].html,preview.html);
  assert.equal(emails.length,1);
  assert.equal(emails[0].to,recipient);
  assert.match(emails[0].html,/PICK1 Test Street/);
  assert.match(emails[0].html,/PICK2 Test Street/);
  assert.doesNotMatch(emails[0].html,/NOTCHOSEN|saved search/);
  setSubscribed(recipient,"property_alerts",false,"test");
  assert.equal((await sendSelectedHomes(contact,input)).status,409);
  const alternate = {...input,override:true,recipient:"alternate@example.test",requestId:crypto.randomUUID()};
  const standard = previewSelectedHomes(contact,alternate);
  assert.ok(standard.html);
  assert.match(standard.html,/I picked these properties/);
  assert.equal((await sendSelectedHomes(contact,{...alternate,previewId:standard.previewId})).status,200);
  assert.equal(emails[1].html,standard.html);
  assert.equal(emails[1].to,alternate.recipient);
  sqlite.exec("UPDATE mls_listings SET status='Removed' WHERE id='PICK2'");
  assert.equal((await sendSelectedHomes(contact,alternate)).status,409);
  assert.equal(emails.length,2);
  assert.deepEqual(saved(),before);
});
