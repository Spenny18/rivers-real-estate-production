import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "inbox-visits-"));
Object.assign(process.env, {
  DB_PATH: join(dir, "visits.db"),
  GOOGLE_OAUTH_CLIENT_ID: "test",
  GOOGLE_OAUTH_CLIENT_SECRET: "test",
  TWILIO_ACCOUNT_SID: "ACtest",
  TWILIO_AUTH_TOKEN: "test",
  TWILIO_FROM_NUMBER: "+14035550111",
  RESEND_API_KEY: "test",
  RESEND_FROM_EMAIL: "agent@example.test",
  SPENCER_NOTIFY_EMAIL: "",
  PUBLIC_ORIGIN: "https://example.test",
});
const original = globalThis.fetch;
let sequence = 0;
globalThis.fetch = async (url, opts) => {
  if (String(url).includes("twilio.com"))
    return Response.json({ sid: "SMvisit" });
  if (String(url).includes("resend.com"))
    return Response.json({ id: "em" + ++sequence });
  if (String(url).includes("googleapis.com"))
    return opts?.method === "DELETE"
      ? new Response(null, { status: 204 })
      : Response.json({ id: "event1" });
  throw Error("Unexpected network request");
};
const { storage, sqlite } = await import("../server/storage");
const { createNativeContact } = await import("../server/contacts");
const { syncShowing, resendInvite } = await import("../server/showings");
const { sendShowingReminder } = await import("../server/showing-reminders");
const { recordDeliveryStatus } = await import("../server/sms");
const { logEmail } = await import("../server/email-log");
const email = "visitor@example.test";
const owner = createNativeContact({
  name: "Visitor",
  email,
  stage: "Lead",
}).fubId;
const details = {
  listingId: "A1234567",
  scheduledFor: "2031-03-10T17:00:00.000Z",
  clientName: "Visitor",
  clientEmail: email,
  clientPhone: "+14035550122",
  status: "confirmed",
};
const old = storage.createTour({
  ...details,
  contactFubId: owner,
  notifyClient: false,
});
sqlite
  .prepare(
    "UPDATE tours SET invited_at=?,invite_channel='google', reminder_sent_at=? WHERE id=?",
  )
  .run("2026-01-01T11:00:00Z", "2026-01-02T11:00:00Z", old.id);
const log = {
  kind: "showing",
  subject: "Showing at example",
  to: email,
  channel: "resend" as const,
  status: "sent" as const,
  html: "<p>Invitation</p>",
};
logEmail(log);
logEmail({ ...log, isCopy: true });
const { threadFor, listConversations } = await import("../server/inbox");
const { installVisitHistory } = await import("../server/inbox-visits");
const thread = () => threadFor(owner).filter((r) => r.id.startsWith("visit:"));
after(() => {
  globalThis.fetch = original;
  sqlite.close();
  rmSync(dir, { recursive: true, force: true });
});

test("existing booking, Google invitation, text and stored email backfill once without unread badges", () => {
  installVisitHistory();
  assert.equal(thread().length, 4);
  assert.equal(thread().filter((r) => r.meta.logId).length, 1);
  assert.equal(listConversations()[0].unread, false);
  assert.equal(listConversations({ filter: "email" })[0].contactFubId, owner);
});
test("listing appointment reschedules preserve old and new times, invitations, updates and cancellations", async () => {
  const start = thread().length;
  const tour = storage.createTour({
    ...details,
    listingId: "google:abc",
    appointmentAddress: "123 Test Street",
    contactFubId: owner,
  });
  await syncShowing(1, tour.id);
  const next = "2031-03-12T17:00:00.000Z";
  storage.updateTour(tour.id, { scheduledFor: next, durationMinutes: 90 });
  await syncShowing(1, tour.id, { changedTime: true });
  storage.updateTourStatus(tour.id, "cancelled");
  await syncShowing(1, tour.id);
  const events = thread().slice(start);
  assert.equal(events.length, 6);
  assert.equal(events[0].subject, "Listing appointment · booked");
  assert.equal(events[1].meta.hasBody, true);
  assert.equal(events[2].meta.previous, details.scheduledFor);
  assert.equal(events[2].meta.starts, next);
  assert.equal(events[2].meta.minutes, 90);
  assert.match(events[3].subject!, /update · sent/);
  assert.match(events[4].subject!, /cancelled/);
  assert.match(events[5].subject!, /cancellation · sent/);
});
test("Twilio reminders replace their CRM mirror and reflect delivery callbacks", async () => {
  const tour = storage.createTour({ ...details, contactFubId: owner });
  assert.equal((await sendShowingReminder(tour)).ok, true);
  const texts = () =>
    threadFor(owner).filter(
      (r) => r.kind === "text" && r.body?.includes("a reminder"),
    );
  assert.equal(texts().length, 1);
  assert.match(texts()[0].subject!, /queued/);
  recordDeliveryStatus("SMvisit", "delivered");
  assert.match(texts()[0].subject!, /delivered/);
  assert.equal(listConversations({ filter: "text" })[0].unread, false);
});
test("Google calendar tracks client notifications, including resend, but not silent calendar syncs", async () => {
  storage.upsertUserIntegration({
    userId: 1,
    provider: "google",
    scope: "calendar.events",
    accessToken: "test",
    expiresAt: "2099-01-01T00:00:00Z",
  });
  const start = thread().length;
  const tour = storage.createTour(details);
  await syncShowing(1, tour.id);
  await syncShowing(1, tour.id);
  await resendInvite(1, tour.id);
  storage.updateTour(tour.id, { durationMinutes: 45 });
  await syncShowing(1, tour.id, { changedTime: true });
  storage.updateTourStatus(tour.id, "cancelled");
  await syncShowing(1, tour.id);
  assert.deepEqual(
    thread()
      .slice(start)
      .filter((r) => r.kind === "email")
      .map((r) => r.subject),
    [
      "Showing · Google Calendar invitation sent",
      "Showing · Google Calendar invitation resent",
      "Showing · Google Calendar time update sent",
      "Showing · Google Calendar cancellation sent",
    ],
  );
});
test("disconnected calendar and blocked texts are not reported as sent", async () => {
  const tour = storage.createTour({
    ...details,
    contactFubId: owner,
    clientPhone: "invalid",
  });
  storage.updateTour(tour.id, {
    inviteChannel: "google",
    googleEventId: "prior",
  });
  const result = await syncShowing(99, tour.id, { changedTime: true });
  assert.equal(result.client, "failed");
  assert.equal((await sendShowingReminder(tour)).ok, false);
  const notices = thread().slice(-2);
  assert.deepEqual(
    notices.map((r) => r.subject),
    [
      "Showing · Google Calendar time update not sent",
      "Showing · Text reminder not sent",
    ],
  );
  assert.ok(notices.every((r) => r.direction === null));
});

test("duplicate addresses are not guessed and direct CRM links take priority", () => {
  const other = createNativeContact({
    name: "Other",
    email: "other@example.test",
    stage: "Lead",
  }).fubId;
  sqlite
    .prepare("UPDATE crm_contacts SET email=? WHERE fub_id=?")
    .run(email, other);
  const count = thread().length;
  storage.createTour(details);
  assert.equal(thread().length, count);
  assert.equal(threadFor(other).length, 0);
  storage.createTour({ ...details, contactFubId: other });
  assert.equal(threadFor(other).length, 1);
});
