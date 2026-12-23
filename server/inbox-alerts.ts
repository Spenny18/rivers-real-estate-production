// Keep event identities separate from saved searches, which can be edited or
// deleted. Email bodies stay in the Email Log under its normal retention rules.
import { sqlite } from "./storage";
import "./email-log";
import "./tracking";
import type { ThreadItem } from "./inbox";

const uniqueContact = (email: string) => `(SELECT min(fub_id) FROM crm_contacts
  WHERE lower(trim(email)) = nullif(lower(trim(${email})), '') HAVING count(*) = 1)`;
const owner = (s: string) =>
  `coalesce(${s}.contact_fub_id, ${uniqueContact(`coalesce(
  (SELECT email FROM leads WHERE id=${s}.lead_id),
  (SELECT email FROM account_users WHERE id=${s}.account_user_id))`)})`;
const enabled = (s: string) => `(${s}.active=1 AND ${s}.email_alerts=1)`;
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

function searchEvent(s: string, action: string, at: string, source = "") {
  return `INSERT INTO inbox_alert_events(contact,at,action,search_id,label,filters,frequency,enabled,alert_type)
    SELECT ${owner(s)},${at},${action},${s}.id,${s}.name,${s}.filters,${s}.frequency,${enabled(s)},${s}.alert_type
    ${source} WHERE ${owner(s)} IS NOT NULL;`;
}

function emailEvent(e: string, source = "") {
  const contact = `coalesce(${e}.contact_fub_id,${uniqueContact(e + ".to_email")})`;
  return `INSERT OR IGNORE INTO inbox_alert_events(contact,at,action,log_id,label,provider_id)
    SELECT ${contact},${e}.sent_at,
      CASE WHEN ${e}.subject='A property I picked for you' OR ${e}.subject GLOB '[0-9]* properties I picked for you'
      THEN 'One-time selection' ELSE 'Property alert' END,
      ${e}.id,${e}.subject,CASE WHEN ${e}.status='sent' THEN nullif(${e}.provider_id,'') END
    ${source} WHERE ${e}.kind='lead_alert' AND ${e}.is_copy=0 AND ${contact} IS NOT NULL;`;
}

export function installAlertHistory() {
  return sqlite.transaction(() => {
    const first = !sqlite
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE name='inbox_alert_events' AND type='table'",
      )
      .get();
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS inbox_alert_events(
        id INTEGER PRIMARY KEY AUTOINCREMENT, contact TEXT NOT NULL, at TEXT NOT NULL,
        action TEXT NOT NULL, search_id INTEGER, label TEXT, filters TEXT, frequency TEXT,
        enabled INTEGER, alert_type TEXT, log_id INTEGER UNIQUE, provider_id TEXT UNIQUE
      );
      CREATE INDEX IF NOT EXISTS inbox_alert_contact ON inbox_alert_events(contact, at DESC);
      CREATE INDEX IF NOT EXISTS inbox_alert_clicks ON web_events(tracked_email_id) WHERE kind='email_click';
      CREATE INDEX IF NOT EXISTS idx_crm_contacts_email_norm ON crm_contacts(lower(trim(email)));
      CREATE TRIGGER IF NOT EXISTS inbox_search_created AFTER INSERT ON saved_searches BEGIN
        ${searchEvent("NEW", "'created'", "NEW.created_at")}
      END;
      CREATE TRIGGER IF NOT EXISTS inbox_search_removed AFTER DELETE ON saved_searches BEGIN
        ${searchEvent("OLD", "'deleted'", now)}
      END;
      CREATE TRIGGER IF NOT EXISTS inbox_search_changed AFTER UPDATE ON saved_searches
      WHEN OLD.name IS NOT NEW.name OR OLD.filters IS NOT NEW.filters OR OLD.frequency IS NOT NEW.frequency
        OR OLD.email_recipient IS NOT NEW.email_recipient OR OLD.alert_type IS NOT NEW.alert_type
        OR ${enabled("OLD")} IS NOT ${enabled("NEW")}
      BEGIN
        ${searchEvent(
          "NEW",
          `CASE WHEN ${enabled("OLD")} AND NOT ${enabled("NEW")} THEN 'paused'
          WHEN NOT ${enabled("OLD")} AND ${enabled("NEW")} THEN 'resumed' ELSE 'updated' END`,
          now,
        )}
      END;
      CREATE TRIGGER IF NOT EXISTS inbox_alert_logged AFTER INSERT ON email_log
      WHEN NEW.kind='lead_alert' AND NEW.is_copy=0 BEGIN
        ${emailEvent("NEW")}
      END;
    `);
    // Snapshot once so a future reassignment of an email address cannot move history.
    if (first)
      sqlite.exec(`
      ${searchEvent("s", "'imported'", "s.created_at", "FROM saved_searches s")}
      ${emailEvent("e", "FROM email_log e")}
    `);
  })();
}

export function alertThread(contact: string, limit: number): ThreadItem[] {
  const rows = sqlite
    .prepare(
      `SELECT a.*, e.status,e.to_email,e.body IS NOT NULL AS has_body,
    t.open_count,t.click_count,
    (SELECT group_concat(DISTINCT w.path) FROM web_events w
      WHERE w.tracked_email_id=t.id AND w.kind='email_click' AND w.path LIKE '%/mls/%') AS clicked
    FROM inbox_alert_events a LEFT JOIN email_log e ON e.id=a.log_id
    LEFT JOIN tracked_emails t ON t.id=e.tracked_id
    WHERE a.contact=? ORDER BY a.at DESC,a.id DESC LIMIT ?`,
    )
    .all(contact, limit) as any[];
  return rows.reverse().map((r) => {
    const historical = r.action === "imported";
    const sent = r.status === "sent";
    const status = sent
      ? "sent"
      : r.status === "failed"
        ? "failed"
        : "not sent";
    return {
      id: "alert:" + r.id,
      kind: r.log_id ? "email" : "alert",
      direction: sent ? "outbound" : null,
      at: r.at,
      subject: r.log_id
        ? r.action + " · " + status
        : "Property alert " + (historical ? "created" : r.action),
      body: r.label,
      meta: r.log_id
        ? {
            logId: "e" + r.log_id,
            hasBody: !!r.has_body,
            recipient: r.to_email,
            opens: r.open_count,
            clicks: r.click_count,
            clicked: r.clicked,
            sent,
          }
        : {
            historical,
            filters: r.filters,
            frequency: r.frequency,
            enabled: !!r.enabled,
            alertType: r.alert_type,
          },
    };
  });
}
