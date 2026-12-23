// Lead-alert email cron.
//
// Hourly loop:
//   1. Fetch every alert that's "due" per its frequency cadence. Instant
//      alerts aren't on a cadence: runInstantAlerts() runs them after each
//      MLS sync finishes.
//   2. For each alert, run the lead's filter set against marketSnapshot()
//      with daysBack = the cadence window (1 / 7 / 30) and pull recent
//      new listings + price reductions.
//   3. If there are matches, email the lead via Resend with the brand-styled
//      digest from email.ts. CC Spencer's notify address.
//   4. Update lastSentAt + lastMatchCount on the alert.
//
// If RESEND_API_KEY isn't set the cron logs and returns; nothing breaks.

import { storage } from "./storage";
import { sendEmail, buildLeadAlertHtml, buildMarketSnapshotHtml } from "./email";
import { alertRecipient, cleanFilters, contactAlertSchema } from "./contact-alerts";
import { footerLinks, isUnsubscribed, listUnsubscribeHeaders } from "./email-prefs";

import { publicOrigin } from "./origin";
const FREQ_DAYS: Record<string, number> = {
  instant: 1,
  daily: 1,
  weekly: 7,
  monthly: 30,
};

// Deliberately accepts no contact, recipient or saved-search ID.
export function previewDraft(input: unknown) {
  const { filters, frequency, alertType, page = 0 } = (input ?? {}) as Record<string, unknown>;
  if (!Number.isSafeInteger(page) || Number(page) < 0 || Number(page) > 100000) return null;
  const parsed = contactAlertSchema.safeParse({ name: "Preview", filters, frequency, alertType });
  if (!parsed.success || !filters) return null;
  const daysBack = FREQ_DAYS[parsed.data.frequency];
  const snapshot = storage.marketSnapshot({
    filters: cleanFilters(parsed.data.filters), daysBack, previewPage: Number(page),
  });
  return { ...snapshot, activePreview: snapshot.activePreview!, daysBack };
}

let timer: NodeJS.Timeout | null = null;

// Process a single saved-search alert. Used by both the cron loop and the
// manual "Send now" button. The `force` flag bypasses the empty-digest skip
// so the manual send always attempts to deliver (even if 0 matches), giving
// Spencer immediate feedback that the wire is working.
//
// `since` (an ISO time) switches from the frequency's daysBack window to
// "everything new or reduced after this moment", and always skips when
// nothing matches. Instant alerts run this way after each MLS sync, with
// since = the alert's lastSentAt, so no listing is emailed twice.
export async function processAlert(
  alert: any,
  opts: { force?: boolean; since?: string } = {},
): Promise<{ status: "sent" | "skipped" | "error"; matches?: number; error?: string }> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { status: "skipped", error: "RESEND_API_KEY not set" };
  const origin = publicOrigin();

  // Override address, else the linked CRM contact's, else the website lead's.
  const to = alertRecipient(alert);
  if (!to) return { status: "skipped", error: "no recipient" };
  const recipient = to.email;
  const recipientName = to.name;
  // They unsubscribed from property alerts (server/email-prefs.ts): nothing
  // goes out, not even from "Send now".
  if (isUnsubscribed(recipient, "property_alerts")) {
    return { status: "skipped", error: "They've unsubscribed from property alerts" };
  }
  const prefs = footerLinks(recipient, "property_alerts");

  const filters = (() => {
    try { return JSON.parse(alert.filters); } catch { return {}; }
  })();
  const daysBack = FREQ_DAYS[alert.frequency] ?? 1;
  const since = opts.since;
  // Taken before the snapshot: anything that lands while the email is sending
  // falls after the new watermark and goes in the next run.
  const snapshotAt = new Date().toISOString();
  const snap = storage.marketSnapshot(since ? { filters, since } : { filters, daysBack });
  const alertType = alert.alertType ?? "listings";
  const totalMatches = snap.newListings + snap.priceReductions;

  // Since-mode: nothing new or reduced, nothing to say. lastSentAt is left
  // alone so it stays the watermark for the next run.
  if (since && totalMatches === 0) {
    return { status: "skipped", matches: 0 };
  }

  // Cron-only auto-skip for empty digests on short cadences. Manual sends
  // pass force=true so the email goes out regardless (subject + body still
  // adapt for the empty case).
  if (
    !opts.force &&
    alertType === "listings" &&
    totalMatches === 0 &&
    (alert.frequency === "instant" || alert.frequency === "daily")
  ) {
    storage.updateSavedSearch(alert.id, {
      lastSentAt: new Date().toISOString(),
      lastMatchCount: 0,
    });
    return { status: "skipped", matches: 0 };
  }

  let html: string;
  let subject: string;
  if (alertType === "snapshot") {
    html = buildMarketSnapshotHtml({
      leadName: recipientName,
      alertLabel: alert.name,
      origin,
      snapshot: {
        newListings: snap.newListings,
        sold: snap.sold,
        terminated: snap.terminated,
        priceReductions: snap.priceReductions,
        averageListPrice: snap.averageListPrice,
        averageSoldPrice: snap.averageSoldPrice,
      },
      daysBack,
      prefs,
    });
    subject = `${alert.name} · ${daysBack}-day market snapshot`;
  } else {
    html = buildLeadAlertHtml({
      leadName: recipientName,
      alertLabel: alert.name,
      origin,
      newListings: snap.samples.newListings.slice(0, 6) as any[],
      priceReductions: snap.samples.priceReductions.slice(0, 6).map((r: any) => ({
        id: r.id,
        fullAddress: r.fullAddress ?? "",
        listPrice: r.newPrice ?? 0,
        previousPrice: r.oldPrice,
        beds: 0,
        baths: 0,
        sqft: null,
        neighbourhood: r.neighbourhood ?? null,
        heroImage: r.heroImage ?? null,
      })) as any[],
      snapshot: {
        newListings: snap.newListings,
        sold: snap.sold,
        terminated: snap.terminated,
        priceReductions: snap.priceReductions,
      },
      daysBack,
      prefs,
      period: since ? "since my last email" : undefined,
    });
    subject =
      snap.newListings > 0
        ? `${snap.newListings} new ${snap.newListings === 1 ? "listing" : "listings"} for ${alert.name}`
        : snap.priceReductions > 0
          ? `${snap.priceReductions} price ${snap.priceReductions === 1 ? "reduction" : "reductions"} for ${alert.name}`
          : `Your ${alert.name} update`;
  }

  const result = await sendEmail({
    kind: "lead_alert",
    to: recipient,
    subject,
    html,
    replyTo: process.env.RESEND_FROM_EMAIL,
    track: { kind: "lead_alert", contactFubId: alert.contactFubId ?? null },
    headers: listUnsubscribeHeaders(recipient, "property_alerts"),
  });

  if (result.ok) {
    storage.updateSavedSearch(alert.id, {
      lastSentAt: since ? snapshotAt : new Date().toISOString(),
      lastMatchCount: totalMatches,
    });
    console.log(`[alerts] sent #${alert.id} (${alertType}) to ${recipient} (matches=${totalMatches})`);
    return { status: "sent", matches: totalMatches };
  }
  console.error(`[alerts] send failed #${alert.id}:`, result.error);
  return { status: "error", error: result.error, matches: totalMatches };
}

// Instant alerts: run after each MLS sync completes (server/rets-sync.ts).
// Each active instant alert with email on gets the listings that are new or
// reduced since its lastSentAt (or since it was created, if it has never
// sent), and is skipped when there are none.
let instantRunning = false;
export async function runInstantAlerts(): Promise<{
  scanned: number;
  sent: number;
  skipped: number;
  errors: number;
}> {
  const totals = { scanned: 0, sent: 0, skipped: 0, errors: 0 };
  if (!process.env.RESEND_API_KEY) {
    console.log("[alerts] RESEND_API_KEY not set — skipping instant alerts");
    return totals;
  }
  if (instantRunning) return totals;
  instantRunning = true;
  try {
    for (const alert of storage.instantSavedSearches() as any[]) {
      totals.scanned++;
      const since = alert.lastSentAt || alert.createdAt;
      try {
        const r = await processAlert(alert, { since });
        if (r.status === "sent") totals.sent++;
        else if (r.status === "skipped") totals.skipped++;
        else totals.errors++;
      } catch (e: any) {
        totals.errors++;
        console.error(`[alerts] instant #${alert.id} failed:`, e?.message ?? e);
      }
    }
  } finally {
    instantRunning = false;
  }
  if (totals.scanned > 0) {
    console.log(`[alerts] instant done — scanned=${totals.scanned} sent=${totals.sent} skipped=${totals.skipped} errors=${totals.errors}`);
  }
  return totals;
}

export async function runLeadAlertCycle(): Promise<{
  scanned: number;
  sent: number;
  skipped: number;
  errors: number;
}> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.log("[alerts] RESEND_API_KEY not set — skipping cycle");
    return { scanned: 0, sent: 0, skipped: 0, errors: 0 };
  }
  // fallbackTo retained for backwards-compat; cron skips alerts without a
  // recipient (no Spencer-fallback).
  void (process.env.SPENCER_NOTIFY_EMAIL || process.env.RESEND_FROM_EMAIL || "");
  const due = storage.dueSavedSearches();

  let scanned = 0;
  let sent = 0;
  let skipped = 0;
  let errors = 0;

  for (const alert of due as any[]) {
    scanned++;
    const r = await processAlert(alert, { force: false });
    if (r.status === "sent") sent++;
    else if (r.status === "skipped") skipped++;
    else errors++;
  }

  if (scanned > 0) {
    console.log(`[alerts] cycle done — scanned=${scanned} sent=${sent} skipped=${skipped} errors=${errors}`);
  }
  return { scanned, sent, skipped, errors };
}

// Render the email HTML + subject for a single saved-search/alert WITHOUT
// sending. Used by the admin preview button so Spencer can sanity-check what
// a lead will receive before committing to a send.
export function buildAlertPreview(alertId: number): {
  html: string;
  subject: string;
  recipient: string | null;
  recipientName: string;
  alertType: "listings" | "snapshot";
  matches: number;
} | null {
  const alert: any = storage.getSavedSearchById(alertId);
  if (!alert) return null;

  const origin = publicOrigin();

  const to = alertRecipient(alert);
  const recipient = to?.email ?? null;
  const recipientName = to?.name ?? "there";
  const prefs = recipient ? footerLinks(recipient, "property_alerts") : null;

  const filters = (() => {
    try {
      return JSON.parse(alert.filters);
    } catch {
      return {};
    }
  })();
  const daysBack = FREQ_DAYS[alert.frequency] ?? 1;
  const snap = storage.marketSnapshot({ filters, daysBack });
  const alertType: "listings" | "snapshot" = alert.alertType ?? "listings";
  const totalMatches = snap.newListings + snap.priceReductions;

  let html: string;
  let subject: string;
  if (alertType === "snapshot") {
    html = buildMarketSnapshotHtml({
      leadName: recipientName,
      alertLabel: alert.name,
      origin,
      snapshot: {
        newListings: snap.newListings,
        sold: snap.sold,
        terminated: snap.terminated,
        priceReductions: snap.priceReductions,
        averageListPrice: snap.averageListPrice,
        averageSoldPrice: snap.averageSoldPrice,
      },
      daysBack,
      prefs,
    });
    subject = `${alert.name} · ${daysBack}-day market snapshot`;
  } else {
    html = buildLeadAlertHtml({
      leadName: recipientName,
      alertLabel: alert.name,
      origin,
      newListings: snap.samples.newListings.slice(0, 6) as any[],
      priceReductions: snap.samples.priceReductions.slice(0, 6).map((r: any) => ({
        id: r.id,
        fullAddress: r.fullAddress ?? "",
        listPrice: r.newPrice ?? 0,
        previousPrice: r.oldPrice,
        beds: 0,
        baths: 0,
        sqft: null,
        neighbourhood: r.neighbourhood ?? null,
        heroImage: r.heroImage ?? null,
      })) as any[],
      snapshot: {
        newListings: snap.newListings,
        sold: snap.sold,
        terminated: snap.terminated,
        priceReductions: snap.priceReductions,
      },
      daysBack,
      prefs,
    });
    subject =
      snap.newListings > 0
        ? `${snap.newListings} new ${snap.newListings === 1 ? "listing" : "listings"} for ${alert.name}`
        : snap.priceReductions > 0
          ? `${snap.priceReductions} price ${snap.priceReductions === 1 ? "reduction" : "reductions"} for ${alert.name}`
          : `Your ${alert.name} update`;
  }

  return {
    html,
    subject,
    recipient,
    recipientName,
    alertType,
    matches: totalMatches,
  };
}

export function startLeadAlertCron() {
  if (timer) return;
  // First run delayed 30s after boot so the MLS sync gets a head start.
  setTimeout(() => {
    runLeadAlertCycle().catch((e) =>
      console.error("[lead-alerts] uncaught:", e),
    );
  }, 30_000);
  // Hourly thereafter.
  timer = setInterval(() => {
    runLeadAlertCycle().catch((e) =>
      console.error("[lead-alerts] uncaught:", e),
    );
  }, 60 * 60 * 1000);
  console.log("[lead-alerts] scheduled hourly");
}
