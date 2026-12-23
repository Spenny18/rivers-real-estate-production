import { sqlite } from "./storage";
import type { ThreadItem } from "./inbox";

// Resolve a contact once. A CRM link wins over an alternate invite address.
// Never assign an enquiry or manually entered client to a shared email.
const unique = (email: string) => `(SELECT min(fub_id) FROM crm_contacts
  WHERE lower(trim(email))=nullif(lower(trim(${email})), '') HAVING count(*)=1)`;
const owner = (t: string) => `coalesce(${t}.contact_fub_id,
  ${unique(`coalesce(nullif(${t}.client_email,''),(SELECT email FROM leads WHERE id=${t}.lead_id))`)})`;
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const label = (t: string) =>
  `CASE WHEN ${t}.appointment_address IS NULL THEN 'Showing' ELSE 'Listing appointment' END`;
const address = (t: string) => `coalesce(${t}.appointment_address,
  (SELECT full_address FROM mls_listings WHERE id=${t}.listing_id),${t}.listing_id)`;

function visit(
  t: string,
  action: string,
  at: string,
  source = "",
  previous = "NULL,NULL",
  kind = "'appointment'",
  outgoing = "0",
  condition = "",
) {
  return `INSERT INTO inbox_visits(contact,tour_id,at,title,address,starts,minutes,previous,old_minutes,kind,outgoing)
    SELECT ${owner(t)},${t}.id,${at},${label(t)} || ' · ' || (${action}),${address(t)},
      ${t}.scheduled_for,${t}.duration_minutes,${previous},${kind},${outgoing}
    ${source} WHERE ${owner(t)} IS NOT NULL ${condition};`;
}
function mail(e: string, source = "") {
  const contact = `coalesce(${e}.contact_fub_id,${unique(e + ".to_email")})`;
  return `INSERT OR IGNORE INTO inbox_visits(contact,at,title,kind,outgoing,log_id,provider)
    SELECT ${contact},${e}.sent_at,
      CASE WHEN ${e}.kind='showing' THEN 'Showing' ELSE 'Listing appointment' END ||
      CASE WHEN ${e}.subject LIKE 'Cancelled:%' THEN ' cancellation' WHEN ${e}.subject LIKE 'Updated:%' THEN ' update' ELSE ' invitation' END
      || ' · ' || replace(${e}.status,'_',' '),'email',${e}.status='sent',${e}.id,
      CASE WHEN ${e}.status='sent' THEN nullif(${e}.provider_id,'') END
    ${source} WHERE ${e}.kind IN ('showing','listing_appointment') AND ${e}.is_copy=0 AND ${contact} IS NOT NULL;`;
}
function reminder(s: string, source: string) {
  const contact = `coalesce(t.contact_fub_id,${s}.contact_fub_id,${owner("t")})`;
  return `INSERT OR IGNORE INTO inbox_visits(contact,tour_id,at,title,kind,outgoing,sms_id,sid)
    SELECT ${contact},t.id,${s}.created_at,${label("t")} || ' reminder','text',${s}.twilio_sid IS NOT NULL,${s}.id,${s}.twilio_sid
    FROM tours t ${source} WHERE t.id=${s}.tour_id AND ${s}.direction='outbound' AND ${s}.kind='reminder' AND ${contact} IS NOT NULL;`;
}

export function installVisitHistory() {
  sqlite.transaction(() => {
    const first = !sqlite
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='inbox_visits'",
      )
      .get();
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS inbox_visits(
        id INTEGER PRIMARY KEY AUTOINCREMENT,contact TEXT NOT NULL,tour_id INTEGER,at TEXT NOT NULL,
        title TEXT NOT NULL,address TEXT,starts TEXT,minutes INTEGER,previous TEXT,old_minutes INTEGER,
        kind TEXT NOT NULL,outgoing INTEGER NOT NULL,log_id INTEGER UNIQUE,provider TEXT UNIQUE,
        sms_id INTEGER UNIQUE,sid TEXT UNIQUE);
      CREATE INDEX IF NOT EXISTS inbox_visit_contact ON inbox_visits(contact,at DESC);
      CREATE INDEX IF NOT EXISTS inbox_visit_tour ON inbox_visits(tour_id);
      CREATE TRIGGER IF NOT EXISTS inbox_visit_created AFTER INSERT ON tours BEGIN
        ${visit("NEW", "CASE WHEN NEW.status='confirmed' THEN 'booked' ELSE NEW.status END", "NEW.created_at")}
      END;
      CREATE TRIGGER IF NOT EXISTS inbox_visit_status AFTER UPDATE OF status ON tours WHEN NEW.status IS NOT OLD.status BEGIN
        ${visit("NEW", "NEW.status", now)}
      END;
      CREATE TRIGGER IF NOT EXISTS inbox_visit_rescheduled AFTER UPDATE OF scheduled_for,duration_minutes ON tours
      WHEN NEW.scheduled_for IS NOT OLD.scheduled_for OR NEW.duration_minutes IS NOT OLD.duration_minutes BEGIN
        ${visit("NEW", "'rescheduled'", now, "", "OLD.scheduled_for,OLD.duration_minutes")}
      END;
      CREATE TRIGGER IF NOT EXISTS inbox_visit_mail AFTER INSERT ON email_log
      WHEN NEW.kind IN ('showing','listing_appointment') AND NEW.is_copy=0 BEGIN
        ${mail("NEW")}
      END;
      CREATE TRIGGER IF NOT EXISTS inbox_visit_sms AFTER INSERT ON sms_messages
      WHEN NEW.kind='reminder' AND NEW.tour_id IS NOT NULL BEGIN
        ${reminder("NEW", "")}
      END;
    `);
    if (first)
      sqlite.exec(`
      ${visit("t", "'imported booking (' || t.status || ')'", "t.created_at", "FROM tours t")}
      ${visit("t", "'Google Calendar invitation sent'", "t.invited_at", "FROM tours t", "NULL,NULL", "'email'", "1", " AND t.invited_at IS NOT NULL AND t.invite_channel='google'")}
      ${mail("e", "FROM email_log e")}
      ${reminder("s", "JOIN sms_messages s ON s.tour_id=t.id")}
      ${visit("t", "'text reminder sent'", "t.reminder_sent_at", "FROM tours t", "NULL,NULL", "'text'", "1", " AND t.reminder_sent_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM inbox_visits v WHERE v.tour_id=t.id AND v.sms_id IS NOT NULL AND v.outgoing=1)")}
    `);
  })();
}

// Calendar API notifications have no email_log row. Recording must never
// trigger a second invite or turn a successful calendar response into an error.
export function recordVisitNotice(
  id: number,
  title: string,
  ok: boolean,
  kind: "email" | "text" = "email",
) {
  try {
    if (
      !sqlite
        .prepare("SELECT 1 FROM sqlite_master WHERE name='inbox_visits'")
        .get()
    )
      return;
    sqlite
      .prepare(
        visit(
          "t",
          "@title",
          now,
          "FROM tours t",
          "NULL,NULL",
          "@kind",
          "@ok",
          " AND t.id=@id",
        ),
      )
      .run({ title, id, kind, ok: Number(ok) });
  } catch (e) {
    console.error("[inbox] appointment notice logging failed", e);
  }
}

export const visitMessages = `SELECT v.contact AS c,v.at,v.kind,
  CASE WHEN v.outgoing THEN 'outbound' END AS dir,
  v.title || coalesce(' · ' || s.status,'') || coalesce(' — ' || v.address,'') AS preview
  FROM inbox_visits v LEFT JOIN sms_messages s ON s.id=v.sms_id`;

// Twilio also mirrors accepted messages into crm_activities.
export const excludeVisitMirror = `NOT EXISTS (SELECT 1 FROM inbox_visits v
  WHERE v.sid=substr(a.uid,13) AND a.uid LIKE 'text:twilio:%' AND v.contact=a.contact_fub_id)`;

export function visitThread(contact: string, limit: number): ThreadItem[] {
  const rows = sqlite
    .prepare(
      `SELECT v.*,s.status AS sms_status,s.body AS sms_body,
    e.subject,e.to_email,e.body IS NOT NULL AS has_body,t.open_count,t.click_count
    FROM inbox_visits v LEFT JOIN sms_messages s ON s.id=v.sms_id
    LEFT JOIN email_log e ON e.id=v.log_id LEFT JOIN tracked_emails t ON t.id=e.tracked_id
    WHERE v.contact=? ORDER BY v.at DESC,v.id DESC LIMIT ?`,
    )
    .all(contact, limit) as any[];
  return rows.reverse().map((r) => ({
    id: "visit:" + r.id,
    kind: r.kind,
    direction: r.outgoing ? "outbound" : null,
    at: r.at,
    subject: r.title + (r.sms_status ? " · " + r.sms_status : ""),
    body: r.sms_body ?? r.subject ?? r.address,
    meta: r.log_id
      ? {
          logId: "e" + r.log_id,
          recipient: r.to_email,
          hasBody: !!r.has_body,
          sent: !!r.outgoing,
          opens: r.open_count,
          clicks: r.click_count,
        }
      : {
          visit: true,
          starts: r.starts,
          minutes: r.minutes,
          previous: r.previous,
          oldMinutes: r.old_minutes,
        },
  }));
}
