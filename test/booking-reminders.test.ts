// Booked meetings (the /book scheduler): calendar invite by email when it's
// booked, then one text reminder before it — the same flow showings have.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "booking-reminders-"));
process.env.DB_PATH = path.join(dir, "test.db");

const { storage } = await import("../server/storage");
const { zonedTimeToUtc } = await import("../server/booking");
const prefs = await import("../server/email-prefs");
const { bookingReminderEligible, buildBookingReminderText, reminderTick } = await import("../server/showing-reminders");
const { calendarAttachment } = await import("../server/booking-routes");
const { buildBookingConfirmationHtml } = await import("../server/email");

const TZ = "America/Edmonton";
const at = (day: number, minute: number) => zonedTimeToUtc(2027, 3, day, minute, TZ);

const phoneCall = storage.createBookingEventType({
  slug: "intro-call",
  name: "Intro Call",
  durationMinutes: 30,
  locationType: "phone",
  timezone: TZ,
});

let n = 0;
function book(start: Date, extra: Record<string, unknown> = {}) {
  n++;
  return storage.createBooking({
    uid: `uid-${n}`,
    eventTypeId: phoneCall.id,
    name: "Sam Lee",
    email: `sam${n}@example.com`,
    phone: "403-555-0100",
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 30 * 60_000).toISOString(),
    timezone: TZ,
    status: "confirmed",
    ...extra,
  } as any);
}

test("a booking's reminder is due at 8 a.m. the day of, not before", () => {
  const b = book(at(10, 14 * 60));
  assert.deepEqual(bookingReminderEligible(b, at(10, 7 * 60 + 55), phoneCall), { due: false, reason: "not yet" });
  assert.deepEqual(bookingReminderEligible(b, at(10, 8 * 60 + 5), phoneCall), { due: true });
  assert.equal(bookingReminderEligible(b, at(10, 13 * 60 + 45), phoneCall).reason, "too close to the meeting");
});

test("an early meeting is reminded at 6 p.m. the evening before", () => {
  const b = book(at(11, 8 * 60 + 30));
  assert.equal(bookingReminderEligible(b, at(10, 17 * 60 + 55), phoneCall).reason, "not yet");
  assert.deepEqual(bookingReminderEligible(b, at(10, 18 * 60 + 5), phoneCall), { due: true });
  assert.match(buildBookingReminderText(b, phoneCall, at(10, 18 * 60 + 5)), /tomorrow \(.+\) at 8:30/);
});

test("no reminder without a phone, when notify was off, cancelled, or turned off in preferences", () => {
  const now = at(12, 8 * 60 + 5);
  assert.equal(bookingReminderEligible(book(at(12, 15 * 60), { phone: null }), now, phoneCall).reason, "no phone");
  assert.equal(bookingReminderEligible(book(at(12, 15 * 60), { notifyInvitee: false }), now, phoneCall).reason, "notifications off");
  assert.equal(bookingReminderEligible(book(at(12, 15 * 60), { status: "cancelled" }), now, phoneCall).reason, "status cancelled");
  const b = book(at(12, 15 * 60));
  assert.equal(bookingReminderEligible(b, now, phoneCall).due, true);
  prefs.setSubscribed(b.email, "appointment_reminders", false, "test");
  assert.equal(bookingReminderEligible(b, now, phoneCall).reason, "reminders turned off");
});

test("the text says what, when, how they'll meet, and where to change it", () => {
  const b = book(at(15, 14 * 60));
  const text = buildBookingReminderText(b, phoneCall, at(15, 8 * 60 + 5));
  assert.match(text, /^Hi Sam, a reminder of your intro call with .+ today at 2:00/);
  assert.match(text, /I'll call you at this number\./);
  assert.match(text, new RegExp(`/book/manage/${b.uid}`));
});

test("the reminder job texts each due booking once", async () => {
  const b = book(at(20, 11 * 60));
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  const env = { ...process.env };
  process.env.TWILIO_ACCOUNT_SID = "AC_test";
  process.env.TWILIO_AUTH_TOKEN = "test-token";
  process.env.TWILIO_FROM_NUMBER = "+14035550199";
  globalThis.fetch = (async (_url: any, init: any) => {
    sent.push(new URLSearchParams(String(init.body)).get("Body") ?? "");
    return new Response(JSON.stringify({ sid: `SM${sent.length}` }), { status: 201 });
  }) as typeof fetch;
  try {
    const now = at(20, 8 * 60 + 5);
    assert.equal(await reminderTick(now), 1);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /intro call/);
    assert.ok(storage.getBookingByUid(b.uid)!.reminderSentAt);
    assert.equal(await reminderTick(now), 0);
    assert.equal(sent.length, 1);
  } finally {
    globalThis.fetch = realFetch;
    process.env = env;
  }
});

test("the confirmation carries a calendar invite unless Google already sent one", () => {
  const b = book(at(22, 10 * 60));
  const invite = calendarAttachment(b, phoneCall, "invite")!;
  assert.equal(invite.length, 1);
  const ics = Buffer.from(invite[0].content, "base64").toString("utf8");
  assert.match(ics, /METHOD:REQUEST/);
  assert.match(ics, new RegExp(`UID:${b.uid}@`));
  assert.match(ics, /SEQUENCE:0/);

  const cancel = Buffer.from(calendarAttachment(b, phoneCall, "cancel")![0].content, "base64").toString("utf8");
  assert.match(cancel, /METHOD:CANCEL/);
  assert.match(cancel, /STATUS:CANCELLED/);
  assert.ok(Number(/SEQUENCE:(\d+)/.exec(cancel)![1]) > 1);

  assert.equal(calendarAttachment({ ...b, googleEventId: "g123" }, phoneCall, "invite"), undefined);
});

test("the confirmation email mentions the text reminder only when one will go", () => {
  const base = {
    eventName: "Intro Call",
    whenLabel: "Wednesday",
    durationMinutes: 30,
    locationLabel: "Phone call",
    inviteeName: "Sam Lee",
    inviteeEmail: "sam@example.com",
    manageUrl: "https://example.com/book/manage/x",
    origin: "https://example.com",
    preferencesUrl: "https://example.com/email/preferences?t=abc",
  };
  const withText = buildBookingConfirmationHtml({ ...base, remindByText: true });
  assert.match(withText, /text you a reminder/);
  assert.match(withText, /email\/preferences\?t=abc/);
  const without = buildBookingConfirmationHtml({ ...base, remindByText: false });
  assert.doesNotMatch(without, /text you a reminder/);
  assert.match(without, /calendar invitation/);
});
