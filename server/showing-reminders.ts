// Morning-of text reminders for showings and booked meetings (the /book
// scheduler: calls, video calls, in-person meetings), from the business line
// (server/sms.ts). The invite itself goes out by email when the appointment is
// made; this text is the only reminder after that.
//
// When it goes out (Calgary time):
//   - 8:00 a.m. on the day of the showing, or
//   - 6:00 p.m. the evening before, for a showing that starts before 9:00 a.m.
//     (an 8 a.m. text for an 8:30 showing is too late to be useful).
//
// Who gets one: a confirmed showing with notifyClient on and a client phone
// number, or a confirmed booking with a phone number (and not one the agent
// booked with "notify" unticked). Not one booked after its reminder time — the client was just sent
// the invite — and never twice (tours.reminderSentAt). A job that was down
// over the reminder time still sends late, as long as the showing is at least
// 30 minutes away.

import { storage } from "./storage";
import { sendSms, smsConfigured } from "./sms";
import { isUnsubscribed } from "./email-prefs";
import { isValidTimeZone, locationLabel, zonedParts, zonedTimeToUtc } from "./booking";
import { publicOrigin } from "./origin";
import { AGENT } from "./brand";
import { recordVisitNotice } from "./inbox-visits";
import { SHOWING_TIME_ZONE, tourProperty, showingClient } from "./showings";
import { showingStreetLine } from "@shared/showing-address";
import type { Booking, BookingEventType, Tour } from "@shared/schema";

const MORNING_MINUTE = 8 * 60;
const EVENING_BEFORE_MINUTE = 18 * 60;
const EARLY_SHOWING_MINUTE = 9 * 60;
const TOO_LATE_MS = 30 * 60_000;
const TICK_MS = 5 * 60_000;

/** When the reminder for an appointment starting at `startIso` is due, as a UTC instant. */
export function reminderDueAt(startIso: string, tz: string = SHOWING_TIME_ZONE): Date {
  const start = new Date(startIso);
  const local = zonedParts(start, tz);
  if (local.minuteOfDay >= EARLY_SHOWING_MINUTE) {
    return zonedTimeToUtc(local.year, local.month, local.day, MORNING_MINUTE, tz);
  }
  // The evening before: step back a calendar day in local terms.
  const prev = zonedParts(new Date(zonedTimeToUtc(local.year, local.month, local.day, 12 * 60, tz).getTime() - 86_400_000), tz);
  return zonedTimeToUtc(prev.year, prev.month, prev.day, EVENING_BEFORE_MINUTE, tz);
}

function localTime(iso: string, tz: string = SHOWING_TIME_ZONE): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

function localDay(iso: string, tz: string = SHOWING_TIME_ZONE): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, weekday: "long", month: "short", day: "numeric" }).format(new Date(iso));
}

/** "today at 2:00 p.m." or "tomorrow (Friday, Dec. 12) at 8:30 a.m.", in `tz`. */
function whenPhrase(startIso: string, now: Date, tz: string): string {
  const sameDay = zonedParts(now, tz).date === zonedParts(new Date(startIso), tz).date;
  return sameDay ? `today at ${localTime(startIso, tz)}` : `tomorrow (${localDay(startIso, tz)}) at ${localTime(startIso, tz)}`;
}

export function buildReminderText(tour: Tour, now = new Date()): string {
  const listing = tourProperty(tour);
  const client = showingClient(tour);
  const first = client?.name.trim().split(/\s+/)[0];
  const when = whenPhrase(tour.scheduledFor, now, SHOWING_TIME_ZONE);
  // The town, when the address carries one, without the province.
  const town = listing.address.split(",").map((s) => s.trim()).find((p, i) => i > 0 && !/^\d/.test(p) && !/^(AB|Alberta)$/i.test(p));
  const place = `${showingStreetLine(listing.address)}${town ? `, ${town}` : ""}`;
  return [
    `Hi${first ? ` ${first}` : ""}, a reminder of your ${tour.appointmentAddress ? "listing appointment" : "showing"} ${when} at ${place}.`,
    tour.notes ? tour.notes.trim() : null,
    `Reply here if anything changes. See you there!`,
    `${AGENT.name}, ${AGENT.business}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function reminderEligible(tour: Tour, now = new Date()): { due: boolean; reason?: string } {
  if (tour.reminderSentAt) return { due: false, reason: "already sent" };
  if (tour.status !== "confirmed") return { due: false, reason: `status ${tour.status}` };
  if (!tour.notifyClient) return { due: false, reason: "notifications off" };
  if (!showingClient(tour)?.phone) return { due: false, reason: "no client phone" };
  // Turned off in their email preferences (server/email-prefs.ts).
  if (isUnsubscribed(showingClient(tour)?.email, "appointment_reminders")) return { due: false, reason: "reminders turned off" };
  const start = Date.parse(tour.scheduledFor);
  const due = reminderDueAt(tour.scheduledFor).getTime();
  if (now.getTime() < due) return { due: false, reason: "not yet" };
  if (start - now.getTime() < TOO_LATE_MS) return { due: false, reason: "too close to the showing" };
  if (Date.parse(tour.createdAt) >= due) return { due: false, reason: "booked after its reminder time" };
  return { due: true };
}

export async function sendShowingReminder(tour: Tour, now = new Date()): Promise<{ ok: boolean; error?: string }> {
  const client = showingClient(tour);
  const r = await sendSms(client!.phone!, buildReminderText(tour, now), {
    kind: "reminder",
    contactFubId: tour.contactFubId,
    tourId: tour.id,
  });
  if (!r.ok && !r.logged) recordVisitNotice(tour.id, "Text reminder not sent", false, "text");
  storage.updateTour(tour.id, r.ok ? { reminderSentAt: new Date().toISOString(), reminderError: null } : { reminderError: (r.error ?? "send failed").slice(0, 300) });
  return r;
}

// ---- Booked meetings (the /book scheduler) ----------------------------------------

/** The zone a booking's reminder is timed and worded in: the invitee's own. */
function bookingZone(b: Booking, et?: BookingEventType | null): string {
  if (isValidTimeZone(b.timezone)) return b.timezone;
  if (et && isValidTimeZone(et.timezone)) return et.timezone;
  return SHOWING_TIME_ZONE;
}

/** How they'll meet, for the text: "I'll call you at this number", the link, the address. */
function bookingWhere(et: BookingEventType): string | null {
  const detail = et.locationDetail?.trim();
  switch (et.locationType) {
    case "phone":
      return detail ? `Call: ${detail}` : "I'll call you at this number.";
    case "video":
      return detail ? `Join here: ${detail}` : null;
    case "in_person":
      return detail ? `Where: ${detail}` : null;
    default:
      return detail ? locationLabel(et) : null;
  }
}

export function buildBookingReminderText(b: Booking, et: BookingEventType, now = new Date()): string {
  const first = b.name.trim().split(/\s+/)[0];
  const tz = bookingZone(b, et);
  return [
    `Hi${first ? ` ${first}` : ""}, a reminder of your ${et.name.trim().toLowerCase()} with ${AGENT.name} ${whenPhrase(b.startsAt, now, tz)}.`,
    bookingWhere(et),
    `Need to change it? ${publicOrigin()}/book/manage/${b.uid}`,
    `${AGENT.name}, ${AGENT.business}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function bookingReminderEligible(b: Booking, now = new Date(), et?: BookingEventType | null): { due: boolean; reason?: string } {
  if (b.reminderSentAt) return { due: false, reason: "already sent" };
  if (b.status !== "confirmed") return { due: false, reason: `status ${b.status}` };
  if (b.notifyInvitee === false) return { due: false, reason: "notifications off" };
  if (!b.phone?.trim()) return { due: false, reason: "no phone" };
  if (isUnsubscribed(b.email, "appointment_reminders")) return { due: false, reason: "reminders turned off" };
  const start = Date.parse(b.startsAt);
  const due = reminderDueAt(b.startsAt, bookingZone(b, et)).getTime();
  if (now.getTime() < due) return { due: false, reason: "not yet" };
  if (start - now.getTime() < TOO_LATE_MS) return { due: false, reason: "too close to the meeting" };
  // Booked (or moved) after the reminder time: the confirmation just went out.
  if (Date.parse(b.updatedAt) >= due) return { due: false, reason: "booked after its reminder time" };
  return { due: true };
}

export async function sendBookingReminder(b: Booking, et: BookingEventType, now = new Date()): Promise<{ ok: boolean; error?: string }> {
  const r = await sendSms(b.phone!, buildBookingReminderText(b, et, now), { kind: "reminder" });
  storage.updateBooking(
    b.id,
    r.ok ? { reminderSentAt: new Date().toISOString(), reminderError: null } : { reminderError: (r.error ?? "send failed").slice(0, 300) },
  );
  return r;
}

export async function reminderTick(now = new Date()): Promise<number> {
  if (!smsConfigured().ok) return 0;
  // Only appointments in the next ~day and a half can be due.
  const horizon = now.getTime() + 36 * 3600_000;
  let sent = 0;
  for (const b of storage.listBookings({ status: "confirmed", from: now.toISOString(), to: new Date(horizon).toISOString() })) {
    if (b.reminderError) continue;
    const et = storage.getBookingEventType(b.eventTypeId);
    if (!et || !bookingReminderEligible(b, now, et).due) continue;
    const r = await sendBookingReminder(b, et, now);
    if (r.ok) sent++;
    else console.error(`[reminders] booking #${b.id}: ${r.error}`);
  }
  for (const tour of storage.listTours()) {
    const start = Date.parse(tour.scheduledFor);
    if (!(start > now.getTime() && start < horizon)) continue;
    // A failed send isn't retried every five minutes into a dead number.
    if (tour.reminderError) continue;
    if (!reminderEligible(tour, now).due) continue;
    const r = await sendShowingReminder(tour, now);
    if (r.ok) sent++;
    else console.error(`[reminders] showing #${tour.id}: ${r.error}`);
  }
  if (sent) console.log(`[reminders] sent ${sent} appointment reminder${sent === 1 ? "" : "s"}`);
  return sent;
}

let timer: NodeJS.Timeout | null = null;

export function startShowingReminderCron() {
  if (timer) return;
  timer = setInterval(() => {
    reminderTick().catch((e) => console.error("[reminders] uncaught:", e));
  }, TICK_MS);
  console.log(`[reminders] scheduled (every ${TICK_MS / 60_000} min; ${smsConfigured().ok ? "texting configured" : "waiting for Twilio settings"})`);
}
