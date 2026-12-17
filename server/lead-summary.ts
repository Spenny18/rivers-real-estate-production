// The numbers at the top of Enquiries (and the sidebar badge).
//
//   total       every person in the CRM (crm_contacts), not just the app's own enquiries
//   newThisWeek enquiries from the last 7 days still marked "new". Leads added
//               from the backlog of older lead emails (importParkedLeads) are not
//               new enquiries, so they don't count.
//   tours       enquiries marked "tour-booked"

import { sqlite } from "./storage";

const DAY = 86_400_000;

export function leadSummary(now = new Date()): { total: number; newThisWeek: number; tours: number } {
  const total = (sqlite.prepare(`SELECT COUNT(*) AS n FROM crm_contacts`).get() as { n: number }).n;
  const tours = (sqlite.prepare(`SELECT COUNT(*) AS n FROM leads WHERE status = 'tour-booked'`).get() as { n: number }).n;
  const since = new Date(now.getTime() - 7 * DAY).toISOString();
  const recent = sqlite
    .prepare(
      `SELECT l.created_at AS createdAt, MIN(i.received_at) AS receivedAt
         FROM leads l LEFT JOIN lead_intake_emails i ON i.lead_id = l.id
        WHERE l.status = 'new' AND l.created_at >= ?
        GROUP BY l.id`,
    )
    .all(since) as Array<{ createdAt: string; receivedAt: string | null }>;
  // A lead made more than a day after its email arrived came from the backlog.
  const newThisWeek = recent.filter((r) => !r.receivedAt || Date.parse(r.createdAt) - Date.parse(r.receivedAt) < DAY).length;
  return { total, newThisWeek, tours };
}
