import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lead-summary-"));
process.env.DB_PATH = path.join(dir, "test.db");

await import("../server/lead-intake");
await import("../server/contacts");
const { storage, sqlite } = await import("../server/storage");
const { leadSummary } = await import("../server/lead-summary");

test("the header counts every CRM contact, and only this week's new enquiries", () => {
  const now = new Date();
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const lead = (name: string, status: string, createdAt: string) => {
    const l = storage.createLead({ name, email: `${name}@example.com`, phone: null, message: "Hi", source: "Website", status, listingId: null });
    sqlite.prepare(`UPDATE leads SET created_at = ? WHERE id = ?`).run(createdAt, l.id);
    return l.id;
  };
  lead("fresh", "new", ago(1));
  lead("old", "new", ago(30));
  lead("worked", "contacted", ago(2));
  lead("tour", "tour-booked", ago(3));
  // Added today from an email that arrived 6 days ago: backlog, not new.
  const backlog = lead("backlog", "new", ago(0));
  sqlite
    .prepare(
      `INSERT INTO lead_intake_emails (gmail_id, source, received_at, status, lead_id, created_at, updated_at) VALUES ('b1', 'ReferralExchange', ?, 'imported', ?, ?, ?)`,
    )
    .run(ago(6), backlog, ago(0), ago(0));

  const s = leadSummary(now);
  assert.equal(s.newThisWeek, 1);
  assert.equal(s.tours, 1);
  // Every lead above made a contact.
  assert.equal(s.total, (sqlite.prepare(`SELECT COUNT(*) AS n FROM crm_contacts`).get() as any).n);
  assert.ok(s.total >= 5);
});
