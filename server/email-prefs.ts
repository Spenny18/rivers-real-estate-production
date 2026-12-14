// Email preferences: which kinds of email a person has unsubscribed from.
//
// Unsubscribing is per kind, never all-or-nothing. Someone who stops property
// alerts still gets their monthly community report, and vice versa:
//
//   market_reports         the monthly community market report (community-report-subs.ts)
//   newsletter             the Calgary market update (newsletter.ts)
//   property_alerts        saved-search alerts: new listings and price drops (lead-alert-cron.ts)
//   appointment_reminders  the text reminder before a showing or booked meeting
//                          (showing-reminders.ts)
//
// Confirmations, changes and cancellations of a booked showing or meeting are
// transactional and always go out; they carry the "manage preferences" link so
// the reminders can be switched off from them.
//
// Each email links to /email/unsubscribe?t=…&c=<kind> (that kind only) and to
// /email/preferences?t=… (every kind, on or off). The token is per address and
// random; it identifies the person and nothing else. Opt-outs are keyed by the
// lowercased address, so they hold whichever contact, lead or list the address
// is on. The newsletter keeps its own list (newsletter_subscribers), so its
// status is read and written there rather than duplicated here.

import { randomBytes } from "node:crypto";
import { sqlite, storage } from "./storage";
import { publicOrigin } from "./origin";

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS email_pref_tokens (
    email TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS email_opt_outs (
    email TEXT NOT NULL,
    category TEXT NOT NULL,
    source TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (email, category)
  );
`);

export const EMAIL_CATEGORIES = [
  {
    key: "market_reports",
    label: "Community market reports",
    description: "The monthly market report for the communities you follow.",
  },
  {
    key: "newsletter",
    label: "Calgary market update",
    description: "The monthly newsletter on the Calgary market.",
  },
  {
    key: "property_alerts",
    label: "Property alerts",
    description: "New listings and price drops that match your saved searches.",
  },
  {
    key: "appointment_reminders",
    label: "Appointment reminders",
    description: "A text reminder before a showing or meeting. Confirmations and changes to a booking always come through.",
  },
] as const;

export type EmailCategory = (typeof EMAIL_CATEGORIES)[number]["key"];

export function isEmailCategory(v: unknown): v is EmailCategory {
  return EMAIL_CATEGORIES.some((c) => c.key === v);
}

export function categoryLabel(c: EmailCategory): string {
  return EMAIL_CATEGORIES.find((x) => x.key === c)!.label;
}

function norm(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

// ---- Tokens ------------------------------------------------------------------------------

/** This address's preferences token, made the first time it's needed. */
export function prefsToken(email: string): string {
  const e = norm(email);
  const row = sqlite.prepare(`SELECT token FROM email_pref_tokens WHERE email = ?`).get(e) as { token: string } | undefined;
  if (row) return row.token;
  const token = randomBytes(24).toString("hex");
  sqlite.prepare(`INSERT OR IGNORE INTO email_pref_tokens (email, token, created_at) VALUES (?, ?, ?)`).run(e, token, new Date().toISOString());
  return (sqlite.prepare(`SELECT token FROM email_pref_tokens WHERE email = ?`).get(e) as { token: string }).token;
}

export function emailForToken(token: string | null | undefined): string | null {
  if (!token || typeof token !== "string") return null;
  const row = sqlite.prepare(`SELECT email FROM email_pref_tokens WHERE token = ?`).get(token) as { email: string } | undefined;
  return row?.email ?? null;
}

function origin(): string {
  return publicOrigin().replace(/\/+$/, "");
}

/** Stops this one kind of email for this address. */
export function unsubscribeUrl(email: string, category: EmailCategory): string {
  return `${origin()}/email/unsubscribe?t=${prefsToken(email)}&c=${category}`;
}

/** Every kind, on or off. */
export function preferencesUrl(email: string): string {
  return `${origin()}/email/preferences?t=${prefsToken(email)}`;
}

/** The links an email's footer needs. */
export function footerLinks(email: string, category: EmailCategory): { unsubscribeUrl: string; preferencesUrl: string } {
  return { unsubscribeUrl: unsubscribeUrl(email, category), preferencesUrl: preferencesUrl(email) };
}

/** Headers so mail apps show their own one-click "Unsubscribe" for this kind. */
export function listUnsubscribeHeaders(email: string, category: EmailCategory): Record<string, string> {
  return {
    "List-Unsubscribe": `<${unsubscribeUrl(email, category)}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

// ---- Reading and changing ----------------------------------------------------------------

/** True when this address has unsubscribed from this kind of email. */
export function isUnsubscribed(email: string | null | undefined, category: EmailCategory): boolean {
  const e = norm(email);
  if (!e) return false;
  if (category === "newsletter") {
    const s = storage.getNewsletterSubscriberByEmail(e);
    return !!s && s.status !== "subscribed";
  }
  return !!sqlite.prepare(`SELECT 1 FROM email_opt_outs WHERE email = ? AND category = ?`).get(e, category);
}

export interface CategoryPref {
  key: EmailCategory;
  label: string;
  description: string;
  /** Getting it (or would get it, if it's ever sent to them). */
  subscribed: boolean;
  /** When they unsubscribed, if they did. */
  unsubscribedAt: string | null;
  /** Newsletter only: an address that bounced or complained can't be turned back on. */
  blocked: string | null;
  /** Newsletter only: they're not on the list at all. */
  notOnList?: boolean;
}

export function preferencesFor(email: string): CategoryPref[] {
  const e = norm(email);
  const outs = new Map(
    (sqlite.prepare(`SELECT category, created_at AS at FROM email_opt_outs WHERE email = ?`).all(e) as Array<{ category: string; at: string }>).map(
      (r) => [r.category, r.at],
    ),
  );
  return EMAIL_CATEGORIES.map((c) => {
    if (c.key === "newsletter") {
      const s = storage.getNewsletterSubscriberByEmail(e);
      const status = s?.status;
      return {
        ...c,
        subscribed: status === "subscribed",
        unsubscribedAt: status === "unsubscribed" ? (s?.statusChangedAt ?? null) : null,
        blocked: status === "bounced" ? "Emails to this address bounced." : status === "complained" ? "Marked as spam." : null,
        notOnList: !s,
      };
    }
    const at = outs.get(c.key) ?? null;
    return { ...c, subscribed: !at, unsubscribedAt: at, blocked: null };
  });
}

/**
 * Turn one kind of email on or off for an address. `source` records who did
 * it ("Unsubscribe link", "Preferences page", "Spencer, in the CRM"…).
 * Returns false only when the change isn't allowed: a newsletter address
 * that bounced or complained stays off.
 */
export function setSubscribed(email: string, category: EmailCategory, subscribed: boolean, source: string): boolean {
  const e = norm(email);
  if (!e) return false;
  if (category === "newsletter") {
    const s = storage.getNewsletterSubscriberByEmail(e);
    if (!subscribed) {
      if (s && s.status === "subscribed") storage.setNewsletterSubscriberStatus(s.id, "unsubscribed", source);
      return true;
    }
    if (!s) {
      storage.upsertNewsletterSubscribers([{ email: e, source, consentSource: source, consentAt: new Date().toISOString() }]);
      return true;
    }
    if (s.status === "bounced" || s.status === "complained") return false;
    if (s.status !== "subscribed") storage.setNewsletterSubscriberStatus(s.id, "subscribed", source);
    return true;
  }
  if (subscribed) sqlite.prepare(`DELETE FROM email_opt_outs WHERE email = ? AND category = ?`).run(e, category);
  else
    sqlite
      .prepare(`INSERT OR IGNORE INTO email_opt_outs (email, category, source, created_at) VALUES (?, ?, ?, ?)`)
      .run(e, category, source, new Date().toISOString());
  return true;
}
