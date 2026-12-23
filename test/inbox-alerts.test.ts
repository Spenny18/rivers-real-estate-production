import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "inbox-alerts-"));
process.env.DB_PATH = join(dir, "inbox.db");
const { sqlite, storage } = await import("../server/storage");
const { logEmail, emailLogBody } = await import("../server/email-log");
const { createNativeContact } = await import("../server/contacts");
const email = "client@example.test";
const id = createNativeContact({ name: "Client", email, stage: "Lead" }).fubId;
const search = storage.createSavedSearch({
  userId: 1,
  contactFubId: id,
  name: "Calgary homes",
  frequency: "instant",
  filters: { beds: "4" },
});
const message = {
  kind: "lead_alert",
  channel: "resend" as const,
  to: email,
  status: "sent" as const,
  subject: "2 new listings for Calgary homes",
};
logEmail({
  ...message,
  providerId: "sent1",
  html: '<p>My homes</p><img src="https://example.test/t/o/track1.gif">',
});
logEmail({ ...message, providerId: "sent1" });
logEmail({ ...message, isCopy: true });
logEmail({ ...message, kind: "other" });
logEmail({
  ...message,
  subject: "A property I picked for you",
  contactFubId: id,
  to: "override@example.test",
  html: "My personal message",
});
const { threadFor, listConversations } = await import("../server/inbox");
const { installAlertHistory } = await import("../server/inbox-alerts");
after(() => {
  sqlite.close();
  rmSync(dir, { recursive: true, force: true });
});

test("historical alerts and personalized selections appear once without copies or unread badges", () => {
  installAlertHistory();
  const rows = threadFor(id);
  assert.equal(rows.length, 3);
  const created = rows.find((r) => r.kind === "alert")!;
  assert.equal(created.at, search.createdAt);
  assert.equal(created.meta.historical, true);
  const selection = rows.find(
    (r) => r.subject === "One-time selection · sent",
  )!;
  assert.equal(selection.meta.recipient, "override@example.test");
  assert.equal(
    emailLogBody(String(selection.meta.logId))?.body,
    "My personal message",
  );
  assert.equal(listConversations({ filter: "email" })[0].contactFubId, id);
  assert.equal(listConversations()[0].unread, false);
  assert.equal(listConversations({ filter: "unread" }).length, 0);
});

test("alert lifecycle events survive deletion and ignore scheduler bookkeeping", () => {
  storage.updateSavedSearch(search.id, {
    lastSentAt: new Date().toISOString(),
    lastMatchCount: 3,
  });
  storage.updateSavedSearch(search.id, { emailAlerts: false });
  storage.updateSavedSearch(search.id, { emailAlerts: true });
  storage.updateSavedSearch(search.id, {
    frequency: "weekly",
    filters: { beds: "3" },
  });
  storage.deleteSavedSearch(search.id);
  const next = storage.createSavedSearch({
    userId: 1,
    contactFubId: id,
    name: "Next",
  });
  const events = threadFor(id).filter((r) => r.kind === "alert");
  assert.deepEqual(
    events.map((r) => r.subject),
    ["created", "paused", "resumed", "updated", "deleted", "created"].map(
      (a) => "Property alert " + a,
    ),
  );
  assert.equal(events[3].meta.frequency, "weekly");
  assert.equal(events[5].body, next.name);
  assert.equal(listConversations()[0].unread, false);
});

test("engagement and original content reference the email log without loading a tracking pixel", () => {
  sqlite
    .prepare(
      "INSERT INTO tracked_emails(id,email,channel,kind,sent_at,open_count,click_count) VALUES ('track1',?,'resend','lead_alert',?,2,1)",
    )
    .run(email, new Date().toISOString());
  sqlite
    .prepare(
      "INSERT INTO web_events(email,kind,path,tracked_email_id,occurred_at) VALUES (?,'email_click','https://example.test/mls/ABC','track1',?)",
    )
    .run(email, new Date().toISOString());
  const item = threadFor(id).find((r) => r.meta.opens === 2)!;
  assert.equal(item.meta.clicks, 1);
  assert.match(String(item.meta.clicked), /mls\/ABC/);
  assert.equal(emailLogBody(String(item.meta.logId))?.body, "<p>My homes</p>");
});

test("ambiguous addresses stay unassigned and failed attempts never appear as sent", () => {
  const other = createNativeContact({
    name: "Second",
    email: "second@example.test",
    stage: "Lead",
  }).fubId;
  sqlite
    .prepare("UPDATE crm_contacts SET email=? WHERE fub_id=?")
    .run(email, other);
  const count = threadFor(id).length;
  logEmail(message);
  assert.equal(threadFor(id).length, count);
  assert.equal(threadFor(other).length, 0);
  logEmail({ ...message, contactFubId: other, status: "failed" });
  assert.equal(threadFor(other)[0].subject, "Property alert · failed");
  assert.equal(threadFor(other)[0].direction, null);
});
