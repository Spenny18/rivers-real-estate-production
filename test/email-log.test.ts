// The Email log (server/email-log.ts): every outbound email recorded at the
// point it's sent, read back with filters, and shown without tracking.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "email-log-"));
process.env.DB_PATH = path.join(dir, "test.db");
process.env.PUBLIC_ORIGIN = "https://site.test";

const { storage, sqlite } = await import("../server/storage");
const { sendEmail } = await import("../server/email");
const { recordOpen, createTrackedEmail, instrumentHtml } = await import("../server/tracking");
const log = await import("../server/email-log");

const AGENT = ["agent", "site.test"].join("@");
const CLIENT = ["client", "example.com"].join("@");

storage.upsertCrmContacts([{ fubId: "c1", name: "Casey Client", email: CLIENT, tags: "[]", raw: "{}", syncedAt: new Date().toISOString() }]);

function reset() {
  sqlite.exec(`DELETE FROM email_log; DELETE FROM newsletter_sends;`);
}

function mockResend(status = 200) {
  const calls: any[] = [];
  const prev = globalThis.fetch;
  globalThis.fetch = (async (_url: any, init: any) => {
    calls.push(JSON.parse(init.body));
    if (status !== 200) return new Response("bad address", { status });
    return new Response(JSON.stringify({ id: `re_${calls.length}` }), { status: 200 });
  }) as any;
  return { calls, restore: () => (globalThis.fetch = prev) };
}

test("a send that can't go out is logged as not sent", async () => {
  reset();
  delete process.env.RESEND_API_KEY;
  const r = await sendEmail({ to: CLIENT, subject: "Hello", html: "<p>Hi</p>", kind: "portal" });
  assert.equal(r.ok, false);
  const { rows } = log.listEmailLog();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "not_sent");
  assert.equal(rows[0].kind, "portal");
  assert.match(rows[0].error ?? "", /RESEND_API_KEY/);
});

test("sent and failed sends are logged; Spencer's copy is hidden unless asked for", async () => {
  reset();
  process.env.RESEND_API_KEY = "k";
  process.env.RESEND_FROM_EMAIL = AGENT;
  process.env.SPENCER_NOTIFY_EMAIL = AGENT;
  const m = mockResend();
  try {
    await sendEmail({ to: CLIENT, subject: "New listings", html: "<html><body><p>Look</p><a href=\"https://x.test/l\">x</a></body></html>", track: { kind: "lead_alert", contactFubId: "c1" } });
  } finally {
    m.restore();
  }
  assert.equal(m.calls.length, 2, "client email and Spencer's copy");

  const visible = log.listEmailLog();
  assert.equal(visible.total, 1);
  const row = visible.rows[0];
  assert.equal(row.status, "sent");
  assert.equal(row.kind, "lead_alert");
  assert.equal(row.kindLabel, "Property alert");
  assert.deepEqual(row.contact, { fubId: "c1", name: "Casey Client" });
  assert.equal(row.opens, 0, "tracked, not yet opened");

  const all = log.listEmailLog({ copies: true });
  assert.equal(all.total, 2);
  const copy = all.rows.find((r) => r.isCopy)!;
  assert.equal(copy.to, AGENT);
  assert.equal(copy.opens, null, "the copy doesn't claim the client's opens");

  const bad = mockResend(422);
  try {
    const r = await sendEmail({ to: "nobody@bad.test", subject: "Oops", text: "x", kind: "booking", cc: "" });
    assert.equal(r.ok, false);
  } finally {
    bad.restore();
  }
  const failed = log.listEmailLog({ status: "failed" });
  assert.equal(failed.total, 1);
  assert.match(failed.rows[0].error ?? "", /422/);
});

test("opens show on the row, and the viewer strips the pixel and tracked links", async () => {
  reset();
  const id = createTrackedEmail(CLIENT, "Your report", { kind: "community_report", channel: "resend", contactFubId: "c1" });
  const html = instrumentHtml(`<html><body><a href="https://dest.test/page?a=1&amp;b=2">Read</a></body></html>`, id);
  log.logEmail({ channel: "resend", kind: "community_report", to: CLIENT, subject: "Your report", status: "sent", html });
  recordOpen(id, "Mozilla/5.0");

  const { rows } = log.listEmailLog();
  assert.equal(rows[0].opens, 1);
  assert.ok(rows[0].firstOpenedAt);

  const body = log.emailLogBody(rows[0].id)!;
  assert.equal(body.type, "html");
  assert.doesNotMatch(body.body, /\/t\/o\//);
  assert.doesNotMatch(body.body, /\/t\/c\//);
  assert.match(body.body, /https:\/\/dest\.test\/page/);
});

test("filters: kind, contact, search, date; newsletter sends are included", () => {
  reset();
  log.logEmail({ channel: "gmail", kind: "crm", to: CLIENT, subject: "Quick question", status: "sent", text: "Hi Casey" });
  log.logEmail({ channel: "resend", kind: "notification", to: AGENT, subject: "New booking", status: "sent", html: "<p>x</p>" });
  const old = log.logEmail({ channel: "resend", kind: "esign", to: "other@example.org", subject: "Please sign", status: "sent" })!;
  sqlite.prepare(`UPDATE email_log SET sent_at = ? WHERE id = ?`).run(new Date(Date.now() - 40 * 86_400_000).toISOString(), old);

  const issueId = storage.createNewsletterIssue({ period: "2026-11", subject: "Calgary Market Update", preheader: "p", contentJson: "{}" });
  storage.recordNewsletterSends([{ issueId, subscriberId: 1, email: CLIENT, status: "sent", resendId: "re_n" }]);

  assert.equal(log.listEmailLog().total, 4);
  assert.equal(log.listEmailLog({ kind: "newsletter" }).rows[0].subject, "Calgary Market Update");
  assert.equal(log.listEmailLog({ contact: "c1" }).total, 2, "the email you wrote and the newsletter");
  assert.equal(log.listEmailLog({ q: "casey" }).total, 2, "search matches the contact's name");
  assert.equal(log.listEmailLog({ q: "booking" }).total, 1);
  assert.equal(log.listEmailLog({ days: 30 }).total, 3);

  const text = log.emailLogBody(log.listEmailLog({ kind: "crm" }).rows[0].id)!;
  assert.deepEqual(text, { type: "text", body: "Hi Casey" });
  const nl = log.listEmailLog({ kind: "newsletter" }).rows[0];
  assert.equal(log.emailLogBody(nl.id, () => "<p>issue</p>")?.body, "<p>issue</p>");
});

test("old bodies are pruned, the rows stay", () => {
  reset();
  const id = log.logEmail({ channel: "resend", kind: "other", to: CLIENT, subject: "Old", status: "sent", html: "<p>old</p>" })!;
  sqlite.prepare(`UPDATE email_log SET sent_at = ? WHERE id = ?`).run(new Date(Date.now() - 400 * 86_400_000).toISOString(), id);
  assert.equal(log.pruneEmailBodies(), 1);
  const { rows } = log.listEmailLog();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].hasBody, false);
  assert.equal(log.emailLogBody(rows[0].id), null);
});
