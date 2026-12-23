// Property alerts for a CRM contact: the MLS searches a contact is emailed
// about (new listings and price reductions, or a market snapshot) on a daily,
// weekly or monthly cadence. Spencer sets them up from the contact in the CRM
// drawer or the inbox side panel.
//
// They're ordinary saved_searches rows with contact_fub_id set, so the hourly
// cron in server/lead-alert-cron.ts sends them and /admin/saved-searches lists
// them alongside every other search. The email goes to the contact's current
// address, so editing the contact's email moves the alert with it.
//
// A contact's alerts also include the ones that reach them another way: a
// website lead with the same email (lead_id) or their own client-portal
// searches (account_user_id). Those are shown, not re-owned.

import { z } from "zod";
import { sqlite, storage } from "./storage";
import { listActivityForEmail } from "./tracking";
import { isUnsubscribed } from "./email-prefs";

// ---- Who an alert emails ------------------------------------------------------------

export interface AlertRecipient {
  email: string;
  /** Used for the greeting ("Hi Sam —"). */
  name: string;
}

interface ContactRow {
  fubId: string;
  name: string | null;
  firstName: string | null;
  email: string | null;
}

function getContact(fubId: string): ContactRow | undefined {
  return sqlite
    .prepare(`SELECT fub_id AS fubId, name, first_name AS firstName, email FROM crm_contacts WHERE fub_id = ?`)
    .get(fubId) as ContactRow | undefined;
}

function contactName(c: ContactRow): string {
  return (c.firstName || c.name || "").trim() || "there";
}

/**
 * Where an alert's email goes: an override address if one was typed, else
 * the linked contact's current email, else the linked website lead's. Null
 * means nobody, and the cron skips it.
 */
export function alertRecipient(alert: {
  emailRecipient?: string | null;
  contactFubId?: string | null;
  leadId?: number | null;
}): AlertRecipient | null {
  const contact = alert.contactFubId ? getContact(alert.contactFubId) : undefined;
  const lead = !contact && alert.leadId ? storage.getLead(alert.leadId) : undefined;
  const name = contact ? contactName(contact) : lead?.name?.trim() || "there";
  const email = (alert.emailRecipient || contact?.email || lead?.email || "").trim();
  return email ? { email, name } : null;
}

// ---- A contact's alerts --------------------------------------------------------------

export type AlertSource = "contact" | "lead" | "portal";

export interface ContactAlert {
  id: number;
  name: string;
  filters: Record<string, unknown>;
  alertType: "listings" | "snapshot";
  frequency: string;
  emailAlerts: boolean;
  active: boolean;
  emailRecipient: string | null;
  lastSentAt: string | null;
  lastMatchCount: number;
  createdAt: string;
  /** How it reaches this contact: set up on the contact, on their website lead, or by them in the portal. */
  source: AlertSource;
  /** Where it's emailed right now, or null if nowhere. */
  sendsTo: string | null;
  /** That address unsubscribed from property alerts, so nothing sends (server/email-prefs.ts). */
  unsubscribed: boolean;
}

function parseFilters(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  try {
    const v = JSON.parse(String(raw ?? "{}"));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export function listContactAlerts(fubId: string): ContactAlert[] {
  const contact = getContact(fubId);
  if (!contact) return [];
  const email = (contact.email ?? "").trim().toLowerCase();
  const leadIds = email
    ? (sqlite.prepare(`SELECT id FROM leads WHERE lower(trim(email)) = ?`).all(email) as Array<{ id: number }>).map((r) => Number(r.id))
    : [];
  const portal = email
    ? (sqlite.prepare(`SELECT id FROM account_users WHERE lower(trim(email)) = ?`).get(email) as { id: number } | undefined)
    : undefined;

  const where = ["contact_fub_id = ?"];
  const args: unknown[] = [fubId];
  if (leadIds.length) where.push(`lead_id IN (${leadIds.map(() => "?").join(",")})`), args.push(...leadIds);
  if (portal) where.push("account_user_id = ?"), args.push(portal.id);

  const rows = sqlite
    .prepare(
      `SELECT id, name, filters, alert_type AS alertType, frequency, email_alerts AS emailAlerts, active,
         email_recipient AS emailRecipient, last_sent_at AS lastSentAt, last_match_count AS lastMatchCount,
         created_at AS createdAt, contact_fub_id AS contactFubId, lead_id AS leadId, account_user_id AS accountUserId
       FROM saved_searches WHERE ${where.join(" OR ")} ORDER BY created_at DESC LIMIT 50`,
    )
    .all(...args) as any[];

  return rows.map((r): ContactAlert => {
    const sendsTo = alertRecipient(r)?.email ?? null;
    return {
      id: r.id,
      name: r.name,
      filters: parseFilters(r.filters),
      alertType: r.alertType === "snapshot" ? "snapshot" : "listings",
      frequency: r.frequency || "daily",
      emailAlerts: !!r.emailAlerts,
      active: r.active == null ? true : !!r.active,
      emailRecipient: r.emailRecipient ?? null,
      lastSentAt: r.lastSentAt ?? null,
      lastMatchCount: Number(r.lastMatchCount) || 0,
      createdAt: r.createdAt,
      source: r.contactFubId === fubId ? "contact" : r.accountUserId && portal && r.accountUserId === portal.id ? "portal" : "lead",
      sendsTo,
      unsubscribed: !!sendsTo && isUnsubscribed(sendsTo, "property_alerts"),
    };
  });
}

/** The contact's name and email, for labelling contact-linked searches elsewhere. */
export function contactLabels(fubIds: string[]): Map<string, { name: string | null; email: string | null }> {
  const out = new Map<string, { name: string | null; email: string | null }>();
  const ids = Array.from(new Set(fubIds.filter(Boolean)));
  if (!ids.length) return out;
  const rows = sqlite
    .prepare(`SELECT fub_id AS fubId, name, email FROM crm_contacts WHERE fub_id IN (${ids.map(() => "?").join(",")})`)
    .all(...ids) as Array<{ fubId: string; name: string | null; email: string | null }>;
  for (const r of rows) out.set(r.fubId, { name: r.name, email: r.email });
  return out;
}

// ---- Setting one up ------------------------------------------------------------------

/** The filter keys storage.marketSnapshot() understands; anything else is dropped. */
const FILTER_KEYS = [
  "q",
  "minPrice",
  "maxPrice",
  "beds",
  "baths",
  "propertyType",
  "neighbourhood",
  "propertySubTypes",
  "cities",
  "subdivisions",
  "districts",
  "minSqft",
  "maxSqft",
] as const;

export function cleanFilters(input: unknown): Record<string, string | number> {
  const src = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const out: Record<string, string | number> = {};
  for (const k of FILTER_KEYS) {
    const v = src[k];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) out[k] = v;
    else if (typeof v === "string" && v.trim() && v.trim() !== "any") out[k] = v.trim().slice(0, 2000);
  }
  return out;
}

export const contactAlertSchema = z.object({
  name: z.string().trim().min(1, "Give the alert a name").max(120),
  filters: z.record(z.unknown()).optional().default({}),
  alertType: z.enum(["listings", "snapshot"]).optional().default("listings"),
  // Instant: after each MLS sync (hourly), only listings new or reduced since
  // the last email. Snapshots can't be instant.
  frequency: z.enum(["instant", "daily", "weekly", "monthly"]).optional().default("daily"),
  emailRecipient: z
    .string()
    .trim()
    .email("That email doesn't look right")
    .max(200)
    .optional()
    .nullable()
    .or(z.literal("")),
}).refine((v) => !(v.alertType === "snapshot" && v.frequency === "instant"), {
  message: "A market snapshot can be daily, weekly or monthly, not instant",
  path: ["frequency"],
});

export type CreateResult = { ok: true; alert: ContactAlert } | { ok: false; status: number; message: string };

export function createContactAlert(fubId: string, userId: number, body: unknown, paused = false): CreateResult {
  const contact = getContact(fubId);
  if (!contact) return { ok: false, status: 404, message: "Contact not found" };
  const parsed = contactAlertSchema.safeParse(body ?? {});
  if (!parsed.success) return { ok: false, status: 400, message: parsed.error.issues[0]?.message ?? "Invalid alert" };
  const input = parsed.data;
  const override = input.emailRecipient ? input.emailRecipient : null;
  if (!paused && !override && !contact.email?.trim()) {
    return { ok: false, status: 400, message: "This contact has no email address. Add one to the contact, or type one for this alert." };
  }
  const row = storage.createSavedSearch({
    userId,
    contactFubId: fubId,
    leadId: null,
    emailRecipient: override,
    name: input.name,
    filters: cleanFilters(input.filters),
    emailAlerts: !paused,
    alertType: input.alertType,
    frequency: input.frequency,
    active: !paused,
  });
  const alert = listContactAlerts(fubId).find((a) => a.id === row.id)!;
  return { ok: true, alert };
}

// ---- A starting point from what they've looked at --------------------------------------

export interface AlertSuggestion {
  name: string;
  filters: { subdivisions?: string; minPrice?: number; maxPrice?: number; beds?: string };
  /** How many listing views it's based on. */
  basedOn: number;
}

const SUGGEST_DAYS = 120;

function roundDown(n: number, step: number) {
  return Math.max(0, Math.floor(n / step) * step);
}
function roundUp(n: number, step: number) {
  return Math.ceil(n / step) * step;
}

/**
 * Filters drawn from the listings they've viewed on the site recently: the
 * communities they keep looking at (those the MLS feed knows), a price band
 * around what they viewed, and the fewest bedrooms they looked at. Null when
 * there's nothing to go on.
 */
export function suggestAlert(email: string | null | undefined, now = Date.now()): AlertSuggestion | null {
  const e = (email ?? "").trim().toLowerCase();
  if (!e) return null;
  const since = new Date(now - SUGGEST_DAYS * 86400_000).toISOString();
  const views = listActivityForEmail(e, 300)
    .filter((x) => x.kind === "listing_view" && x.occurredAt >= since)
    .map((x) => ((x.props as any)?.listing ?? {}) as { price?: number | null; beds?: number | null; neighbourhood?: string | null });
  if (!views.length) return null;

  // Communities, most viewed first, spelled as the MLS feed spells them.
  const counts = new Map<string, number>();
  for (const v of views) {
    const n = typeof v.neighbourhood === "string" ? v.neighbourhood.trim() : "";
    if (n) counts.set(n.toLowerCase(), (counts.get(n.toLowerCase()) ?? 0) + 1);
  }
  const ranked = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).map(([n]) => n);
  const known = ranked.length
    ? (sqlite
        .prepare(
          `SELECT DISTINCT subdivision AS s FROM mls_listings WHERE subdivision IS NOT NULL AND lower(subdivision) IN (${ranked.map(() => "?").join(",")})`,
        )
        .all(...ranked) as Array<{ s: string }>)
    : [];
  const canonical = new Map(known.map((r) => [r.s.toLowerCase(), r.s]));
  const subdivisions = ranked.map((n) => canonical.get(n)).filter((s): s is string => !!s).slice(0, 3);

  const prices = views.map((v) => v.price).filter((p): p is number => typeof p === "number" && p > 0);
  const beds = views.map((v) => v.beds).filter((b): b is number => typeof b === "number" && b > 0);

  const filters: AlertSuggestion["filters"] = {};
  if (subdivisions.length) filters.subdivisions = subdivisions.join(",");
  if (prices.length) {
    filters.minPrice = roundDown(Math.min(...prices) * 0.9, 25_000) || undefined;
    filters.maxPrice = roundUp(Math.max(...prices) * 1.1, 25_000);
    if (!filters.minPrice) delete filters.minPrice;
  }
  if (beds.length) filters.beds = String(Math.min(...beds));
  if (!Object.keys(filters).length) return null;

  const name = subdivisions.length
    ? subdivisions.length > 2
      ? `${subdivisions.slice(0, 2).join(", ")} & more`
      : subdivisions.join(" & ")
    : "Homes like the ones they've viewed";
  return { name, filters, basedOn: views.length };
}
