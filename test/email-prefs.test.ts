import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "email-prefs-"));
process.env.DB_PATH = path.join(dir, "test.db");

const express = (await import("express")).default;
const contacts = await import("../server/contacts");
await import("../server/tracking");
const { storage } = await import("../server/storage");
const prefs = await import("../server/email-prefs");
const alerts = await import("../server/contact-alerts");
const { processAlert, buildAlertPreview } = await import("../server/lead-alert-cron");
const { reminderEligible } = await import("../server/showing-reminders");
const { registerEmailPrefRoutes } = await import("../server/email-pref-routes");
const { sendEmail } = await import("../server/email");

test("one token per address, whatever its case", () => {
  const t = prefs.prefsToken("Ann@Example.com");
  assert.equal(prefs.prefsToken(" ann@example.com "), t);
  assert.equal(prefs.emailForToken(t), "ann@example.com");
  assert.equal(prefs.emailForToken("nope"), null);
  assert.match(prefs.unsubscribeUrl("ann@example.com", "property_alerts"), new RegExp(`/email/unsubscribe\\?t=${t}&c=property_alerts$`));
  assert.match(prefs.preferencesUrl("ann@example.com"), new RegExp(`/email/preferences\\?t=${t}$`));
});

test("unsubscribing from one kind leaves the others on", () => {
  prefs.setSubscribed("ann@example.com", "property_alerts", false, "test");
  assert.equal(prefs.isUnsubscribed("ANN@example.com", "property_alerts"), true);
  assert.equal(prefs.isUnsubscribed("ann@example.com", "market_reports"), false);
  assert.equal(prefs.isUnsubscribed("ann@example.com", "appointment_reminders"), false);
  const p = prefs.preferencesFor("ann@example.com");
  assert.equal(p.find((x) => x.key === "property_alerts")!.subscribed, false);
  assert.ok(p.find((x) => x.key === "property_alerts")!.unsubscribedAt);
  assert.equal(p.find((x) => x.key === "market_reports")!.subscribed, true);

  prefs.setSubscribed("ann@example.com", "property_alerts", true, "test");
  assert.equal(prefs.isUnsubscribed("ann@example.com", "property_alerts"), false);
});

test("the newsletter's own list is the record for the newsletter", () => {
  // Not on the list: not "unsubscribed", just not on it.
  assert.equal(prefs.isUnsubscribed("new@example.com", "newsletter"), false);
  assert.equal(prefs.preferencesFor("new@example.com").find((p) => p.key === "newsletter")!.notOnList, true);

  storage.upsertNewsletterSubscribers([{ email: "news@example.com", source: "test" }]);
  prefs.setSubscribed("news@example.com", "newsletter", false, "Unsubscribe link");
  assert.equal(storage.getNewsletterSubscriberByEmail("news@example.com")!.status, "unsubscribed");
  assert.equal(prefs.isUnsubscribed("news@example.com", "newsletter"), true);
  // ...and only the newsletter.
  assert.equal(prefs.isUnsubscribed("news@example.com", "property_alerts"), false);

  prefs.setSubscribed("news@example.com", "newsletter", true, "Preferences page");
  assert.equal(storage.getNewsletterSubscriberByEmail("news@example.com")!.status, "subscribed");

  // A bounced address stays off.
  const s = storage.getNewsletterSubscriberByEmail("news@example.com")!;
  storage.setNewsletterSubscriberStatus(s.id, "bounced", "test");
  assert.equal(prefs.setSubscribed("news@example.com", "newsletter", true, "Preferences page"), false);
  assert.ok(prefs.preferencesFor("news@example.com").find((p) => p.key === "newsletter")!.blocked);
});

test("property alerts: footer links, one-click headers, and nothing sends once unsubscribed", async () => {
  const fubId = contacts.createNativeContact({ name: "Bo Diaz", email: "bo@example.com", stage: "Lead" }).fubId;
  const r = alerts.createContactAlert(fubId, 1, { name: "Bridgeland condos" });
  assert.ok(r.ok);
  if (!r.ok) return;

  const html = buildAlertPreview(r.alert.id)!.html;
  assert.match(html, /email\/unsubscribe\?t=[0-9a-f]+&amp;c=property_alerts|email\/unsubscribe\?t=[0-9a-f]+&c=property_alerts/);
  assert.match(html, /Unsubscribe from property alerts/);
  assert.match(html, /email\/preferences\?t=/);
  assert.doesNotMatch(html, /Reply to unsubscribe/);

  assert.deepEqual(Object.keys(prefs.listUnsubscribeHeaders("bo@example.com", "property_alerts")), ["List-Unsubscribe", "List-Unsubscribe-Post"]);

  prefs.setSubscribed("bo@example.com", "property_alerts", false, "test");
  assert.equal(alerts.listContactAlerts(fubId)[0].unsubscribed, true);
  // Checked before anything is sent, so no network: not even "Send now" goes.
  process.env.RESEND_API_KEY = "test-key";
  try {
    const res = await processAlert(storage.getSavedSearchById(r.alert.id), { force: true });
    assert.equal(res.status, "skipped");
    assert.match(res.error ?? "", /unsubscribed from property alerts/);
  } finally {
    delete process.env.RESEND_API_KEY;
  }
});

test("appointment reminders: turned off, the showing reminder isn't due", () => {
  const start = new Date(Date.now() + 3 * 3600_000).toISOString();
  const tour: any = {
    status: "confirmed",
    notifyClient: true,
    reminderSentAt: null,
    clientName: "Cy",
    clientEmail: "cy@example.com",
    clientPhone: "4035550100",
    scheduledFor: start,
    createdAt: new Date(Date.now() - 3 * 86400_000).toISOString(),
  };
  const morningOf = new Date(Date.parse(start) - 60 * 60_000);
  assert.equal(reminderEligible(tour, morningOf).reason, undefined);
  prefs.setSubscribed("cy@example.com", "appointment_reminders", false, "test");
  assert.deepEqual(reminderEligible(tour, morningOf), { due: false, reason: "reminders turned off" });
});

// ---- The pages ------------------------------------------------------------------------

async function server() {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());
  const pass = (_req: any, _res: any, next: any) => next();
  registerEmailPrefRoutes(app, { requireAuth: pass, rateLimit: () => pass });
  const s = app.listen(0);
  await new Promise((r) => s.once("listening", r));
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, close: () => s.close() };
}

test("the unsubscribe link asks first, then stops that one kind", async () => {
  const { base, close } = await server();
  try {
    const t = prefs.prefsToken("dee@example.com");
    const url = `${base}/email/unsubscribe?t=${t}&c=market_reports`;

    // Opening the link (or a mail scanner opening it) changes nothing.
    const get = await fetch(url);
    assert.equal(get.status, 200);
    assert.match(await get.text(), /community market reports/);
    assert.equal(prefs.isUnsubscribed("dee@example.com", "market_reports"), false);

    // A mail app's one-click unsubscribe.
    const post = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    assert.equal(post.status, 200);
    assert.equal(prefs.isUnsubscribed("dee@example.com", "market_reports"), true);
    assert.equal(prefs.isUnsubscribed("dee@example.com", "property_alerts"), false);

    assert.equal((await fetch(`${base}/email/unsubscribe?t=bogus&c=market_reports`)).status, 404);
    assert.equal((await fetch(`${base}/email/unsubscribe?t=${t}&c=everything`)).status, 404);
  } finally {
    close();
  }
});

test("the preferences page saves each kind on or off", async () => {
  const { base, close } = await server();
  try {
    const t = prefs.prefsToken("eve@example.com");
    const page = await (await fetch(`${base}/email/preferences?t=${t}`)).text();
    for (const c of prefs.EMAIL_CATEGORIES) assert.match(page, new RegExp(`name="${c.key}"`));

    // Ticked: market reports and appointment reminders. Unticked: property alerts.
    // Not on the newsletter, and leaving it unticked doesn't record anything.
    const res = await fetch(`${base}/email/preferences?t=${t}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "market_reports=on&appointment_reminders=on",
    });
    assert.match(await res.text(), /Saved/);
    assert.equal(prefs.isUnsubscribed("eve@example.com", "property_alerts"), true);
    assert.equal(prefs.isUnsubscribed("eve@example.com", "market_reports"), false);
    assert.equal(storage.getNewsletterSubscriberByEmail("eve@example.com"), undefined);

    // Ticking the newsletter signs them up.
    await fetch(`${base}/email/preferences?t=${t}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "market_reports=on&appointment_reminders=on&newsletter=on&property_alerts=on",
    });
    assert.equal(storage.getNewsletterSubscriberByEmail("eve@example.com")!.status, "subscribed");
    assert.equal(prefs.isUnsubscribed("eve@example.com", "property_alerts"), false);
  } finally {
    close();
  }
});

test("Spencer's admin switch, and it won't re-add a bounced newsletter address", async () => {
  const { base, close } = await server();
  try {
    const put = (body: object) =>
      fetch(`${base}/api/admin/email-prefs`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const ok = await put({ email: "fay@example.com", category: "property_alerts", subscribed: false });
    assert.equal(ok.status, 200);
    assert.equal(prefs.isUnsubscribed("fay@example.com", "property_alerts"), true);
    assert.equal((await put({ email: "fay@example.com", category: "spam", subscribed: false })).status, 400);
    assert.equal((await put({ email: "news@example.com", category: "newsletter", subscribed: true })).status, 409);
  } finally {
    close();
  }
});

test("an unsubscribe header never rides on Spencer's CC copy", async () => {
  const sent: any[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: any, init: any) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: `m${sent.length}` }), { status: 200 });
  }) as any;
  process.env.RESEND_API_KEY = "test-key";
  process.env.RESEND_FROM_EMAIL = "agent@example.com";
  try {
    const r = await sendEmail({
      to: "client@example.com",
      cc: "copy@example.com",
      subject: "s",
      html: "<p>x</p>",
      headers: prefs.listUnsubscribeHeaders("client@example.com", "property_alerts"),
    });
    assert.ok(r.ok);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0].to, ["client@example.com"]);
    assert.equal(sent[0].cc, undefined);
    assert.ok(sent[0].headers["List-Unsubscribe"]);
    assert.deepEqual(sent[1].to, ["copy@example.com"]);
    assert.equal(sent[1].headers, undefined);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;
  }
});
