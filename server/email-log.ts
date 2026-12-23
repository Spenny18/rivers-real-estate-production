// Every outbound email, in one place: the Email log (/admin/email-log).
//
//   email_log          one row per message handed to Resend (server/email.ts
//                      sendEmail) or Gmail (server/gmail.ts sendGmail), sent
//                      or not, with the HTML as sent (gzipped)
//   newsletter_sends   the market update's own per-recipient record; read
//                      here as well, so a newsletter isn't stored once per
//                      recipient a second time
//
// Opens and clicks come from tracked_emails (server/tracking.ts), joined on
// the tracking id read out of the open pixel in the HTML.
//
// Bodies older than BODY_DAYS are dropped (the row stays), so the log can't
// grow without bound.

import { gunzipSync, gzipSync } from "node:zlib";
import { sqlite } from "./storage";

const BODY_DAYS = 365;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS email_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sent_at TEXT NOT NULL,
    channel TEXT NOT NULL,              -- resend | gmail
    kind TEXT NOT NULL,                 -- see EMAIL_KINDS
    to_email TEXT NOT NULL,
    cc TEXT,
    subject TEXT NOT NULL,
    status TEXT NOT NULL,               -- sent | failed | not_sent
    error TEXT,
    provider_id TEXT,                   -- Resend email id / Gmail message id
    tracked_id TEXT,                    -- tracked_emails.id, when tracked
    contact_fub_id TEXT,
    is_copy INTEGER NOT NULL DEFAULT 0, -- Spencer's own copy of a client email
    attachments TEXT,                   -- JSON array of file names
    body BLOB,                          -- gzipped HTML (or text) as sent
    body_type TEXT                      -- html | text
  );
  CREATE INDEX IF NOT EXISTS idx_email_log_time ON email_log(sent_at DESC);
  CREATE INDEX IF NOT EXISTS idx_email_log_to ON email_log(to_email, sent_at DESC);
  CREATE INDEX IF NOT EXISTS idx_email_log_contact ON email_log(contact_fub_id, sent_at DESC);
`);

export const EMAIL_KINDS: Record<string, string> = {
  crm: "Email you wrote",
  automation: "Action plan email",
  lead_alert: "Property alert",
  community_report: "Community report",
  newsletter: "Market update (newsletter)",
  newsletter_test: "Newsletter test",
  booking: "Booking confirmation or change",
  showing: "Showing invite",
  listing_appointment: "Listing appointment invite",
  esign: "E-signature",
  home_value: "Home valuation",
  market_report: "Market report request",
  portal: "Client portal",
  notification: "Notification to you",
  other: "Other",
};

export function kindLabel(kind: string): string {
  return EMAIL_KINDS[kind] ?? kind;
}

/** The tracking id in an instrumented email's open pixel (server/tracking.ts). */
export function trackedIdFromHtml(html: string | null | undefined): string | null {
  return html?.match(/\/t\/o\/([A-Za-z0-9_-]+)\.gif/)?.[1] ?? null;
}

export interface LogEmailInput {
  channel: "resend" | "gmail";
  kind?: string | null;
  to: string;
  cc?: string | null;
  subject: string;
  status: "sent" | "failed" | "not_sent";
  error?: string | null;
  providerId?: string | null;
  contactFubId?: string | null;
  isCopy?: boolean;
  attachments?: string[];
  html?: string | null;
  text?: string | null;
}

/** Record one outbound message. Never throws: logging must not break a send. */
export function logEmail(e: LogEmailInput): number | null {
  try {
    const body = e.html ?? e.text ?? null;
    const zipped = body ? gzipSync(Buffer.from(body.slice(0, MAX_BODY_BYTES), "utf8")) : null;
    const r = sqlite
      .prepare(
        `INSERT INTO email_log (sent_at, channel, kind, to_email, cc, subject, status, error, provider_id, tracked_id, contact_fub_id, is_copy, attachments, body, body_type)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        new Date().toISOString(),
        e.channel,
        (e.kind || "other").slice(0, 40),
        e.to.trim().toLowerCase(),
        e.cc?.trim().toLowerCase() || null,
        (e.subject || "").slice(0, 500),
        e.status,
        e.error ? String(e.error).slice(0, 1000) : null,
        e.providerId ?? null,
        // A copy carries the client's pixel; its opens are the client's, not the copy's.
        e.isCopy ? null : trackedIdFromHtml(e.html),
        e.contactFubId ?? null,
        e.isCopy ? 1 : 0,
        e.attachments?.length ? JSON.stringify(e.attachments.slice(0, 20)) : null,
        zipped,
        body ? (e.html ? "html" : "text") : null,
      );
    return Number(r.lastInsertRowid);
  } catch (err: any) {
    console.error("[email-log] couldn't record a send:", err?.message ?? err);
    return null;
  }
}

/** Drop bodies past their keep-by date; the rows stay. */
export function pruneEmailBodies(now = new Date()): number {
  const cutoff = new Date(now.getTime() - BODY_DAYS * 86_400_000).toISOString();
  return sqlite.prepare(`UPDATE email_log SET body = NULL WHERE body IS NOT NULL AND sent_at < ?`).run(cutoff).changes;
}

// ---- Reading ------------------------------------------------------------------------------

export interface EmailLogRow {
  /** "e<id>" for email_log, "n<id>" for newsletter_sends. */
  id: string;
  sentAt: string;
  channel: string;
  kind: string;
  kindLabel: string;
  to: string;
  cc: string | null;
  subject: string;
  status: string;
  error: string | null;
  isCopy: boolean;
  attachments: string[];
  hasBody: boolean;
  contact: { fubId: string; name: string | null } | null;
  opens: number | null;
  clicks: number | null;
  firstOpenedAt: string | null;
}

export interface EmailLogQuery {
  q?: string;
  kind?: string;
  status?: string;
  contact?: string;
  days?: number;
  copies?: boolean;
  limit?: number;
  offset?: number;
}

// Both sources as one row shape. Newsletter rows take their subject from the
// issue, and their opens from the tracked_emails row made for that recipient.
const UNION = `
  SELECT 'e' || l.id AS id, l.sent_at AS sentAt, l.channel, l.kind, l.to_email AS toEmail, l.cc, l.subject,
         l.status, l.error, l.is_copy AS isCopy, l.attachments, (l.body IS NOT NULL) AS hasBody,
         l.contact_fub_id AS contactFubId, l.tracked_id AS trackedId
  FROM email_log l
  UNION ALL
  SELECT 'n' || s.id, s.sent_at, 'newsletter', 'newsletter', s.email, NULL, COALESCE(i.subject, 'Market update'),
         s.status, s.error, 0, NULL, (i.id IS NOT NULL), NULL,
         (SELECT t.id FROM tracked_emails t WHERE t.email = s.email AND t.kind = 'newsletter' AND t.subject = i.subject ORDER BY t.sent_at DESC LIMIT 1)
  FROM newsletter_sends s LEFT JOIN newsletter_issues i ON i.id = s.issue_id
`;

function tableExists(name: string): boolean {
  return !!sqlite.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
}

export function listEmailLog(query: EmailLogQuery = {}): { rows: EmailLogRow[]; total: number } {
  const where: string[] = [];
  const vals: unknown[] = [];
  if (!query.copies) where.push("x.isCopy = 0");
  if (query.kind) {
    where.push("x.kind = ?");
    vals.push(query.kind);
  }
  if (query.status) {
    where.push("x.status = ?");
    vals.push(query.status);
  }
  if (query.days && query.days > 0) {
    where.push("x.sentAt >= ?");
    vals.push(new Date(Date.now() - query.days * 86_400_000).toISOString());
  }
  if (query.contact) {
    // Their linked rows, plus anything sent to one of their addresses.
    where.push("(x.contactFubId = ? OR x.toEmail IN (SELECT lower(email) FROM crm_contacts WHERE fub_id = ? AND email IS NOT NULL))");
    vals.push(query.contact, query.contact);
  }
  const q = query.q?.trim().toLowerCase();
  if (q) {
    where.push("(x.toEmail LIKE ? OR lower(x.subject) LIKE ? OR x.toEmail IN (SELECT lower(email) FROM crm_contacts WHERE lower(name) LIKE ? AND email IS NOT NULL))");
    vals.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  const source = tableExists("newsletter_sends") ? UNION : UNION.slice(0, UNION.indexOf("UNION ALL"));
  const filter = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = (sqlite.prepare(`SELECT COUNT(*) AS n FROM (${source}) x ${filter}`).get(...vals) as { n: number }).n;
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
  const offset = Math.max(query.offset ?? 0, 0);
  const rows = sqlite
    .prepare(
      `SELECT x.*,
              COALESCE(x.contactFubId, (SELECT c.fub_id FROM crm_contacts c WHERE lower(c.email) = x.toEmail LIMIT 1)) AS cFubId,
              t.open_count AS opens, t.click_count AS clicks, t.first_opened_at AS firstOpenedAt
       FROM (${source}) x LEFT JOIN tracked_emails t ON t.id = x.trackedId
       ${filter}
       ORDER BY x.sentAt DESC LIMIT ? OFFSET ?`,
    )
    .all(...vals, limit, offset) as any[];
  const names = new Map<string, string | null>();
  const nameOf = (fubId: string) => {
    if (!names.has(fubId)) {
      const r = sqlite.prepare(`SELECT name FROM crm_contacts WHERE fub_id = ?`).get(fubId) as { name: string | null } | undefined;
      names.set(fubId, r ? r.name : null);
    }
    return names.get(fubId) ?? null;
  };
  return {
    total,
    rows: rows.map((r) => ({
      id: r.id,
      sentAt: r.sentAt,
      channel: r.channel,
      kind: r.kind,
      kindLabel: kindLabel(r.kind),
      to: r.toEmail,
      cc: r.cc,
      subject: r.subject,
      status: r.status,
      error: r.error,
      isCopy: !!r.isCopy,
      attachments: r.attachments ? (JSON.parse(r.attachments) as string[]) : [],
      hasBody: !!r.hasBody,
      contact: r.cFubId ? { fubId: r.cFubId, name: nameOf(r.cFubId) } : null,
      opens: r.trackedId ? r.opens ?? 0 : null,
      clicks: r.trackedId ? r.clicks ?? 0 : null,
      firstOpenedAt: r.firstOpenedAt ?? null,
    })),
  };
}

/**
 * The HTML as sent, made safe to look at in the admin: the open pixel is
 * removed (viewing it would count as the client opening it) and tracked links
 * point straight at where they go (clicking one would count as theirs).
 */
export function untrack(html: string): string {
  return html
    .replace(/<img[^>]*\/t\/o\/[^>]*>/gi, "")
    .replace(/href=(["'])([^"']*\/t\/c\/[^"']*)\1/gi, (whole, quote: string, raw: string) => {
      const m = raw.replace(/&amp;/g, "&").match(/[?&]u=([^&]+)/);
      if (!m) return whole;
      try {
        const url = decodeURIComponent(m[1]);
        return `href=${quote}${url.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}${quote}`;
      } catch {
        return whole;
      }
    });
}

/** One message's body for the viewer, or null when it isn't kept. */
export function emailLogBody(id: string, renderNewsletter?: (issueId: number) => string | null): { type: "html" | "text"; body: string } | null {
  if (id.startsWith("e")) {
    const r = sqlite.prepare(`SELECT body, body_type AS type FROM email_log WHERE id = ?`).get(Number(id.slice(1))) as
      | { body: Buffer | null; type: "html" | "text" | null }
      | undefined;
    if (!r?.body) return null;
    const text = gunzipSync(r.body).toString("utf8");
    return r.type === "text" ? { type: "text", body: text } : { type: "html", body: untrack(text) };
  }
  if (id.startsWith("n") && renderNewsletter) {
    const r = sqlite.prepare(`SELECT issue_id AS issueId FROM newsletter_sends WHERE id = ?`).get(Number(id.slice(1))) as { issueId: number } | undefined;
    const html = r ? renderNewsletter(r.issueId) : null;
    return html ? { type: "html", body: untrack(html) } : null;
  }
  return null;
}

// Keep bodies trimmed: once at start-up and daily after.
try {
  pruneEmailBodies();
} catch {
  /* table just made */
}
setInterval(() => {
  try {
    pruneEmailBodies();
  } catch (e: any) {
    console.error("[email-log] prune failed:", e?.message ?? e);
  }
}, 24 * 3600_000).unref();
