// Contacts. The app is the CRM: Follow Up Boss has been cancelled.
//
// crm_contacts began as a mirror of FUB people, keyed by FUB's id, and
// everything downstream — the inbox, showings, tracking, deals — hangs off
// that key. The people imported from FUB keep those ids; contacts created
// since live in the same table with an "app-" id, so all of it works for both.
//
// Where they come from:
//   - every new lead (any website form, a booking, a portal sign-up): matched
//     to an existing contact by email, then phone; otherwise a contact is
//     created. Hooked into storage.createLead so a new lead source is covered
//     without remembering to call anything.
//   - by hand, from the CRM.
//
// While FUB ran, a lead was also pushed there and came back on the next sync
// with a FUB id, and the app's copy was folded into FUB's (mergeContactInto).
// Nothing comes back any more: the app's contact is simply the contact.

import { randomBytes } from "node:crypto";
import { sqlite, storage } from "./storage";
import type { Lead } from "@shared/schema";
import { onNewLead } from "./automations";

export const NATIVE_PREFIX = "app-";

export function isNativeContact(fubId: string): boolean {
  return fubId.startsWith(NATIVE_PREFIX);
}

export function cleanEmail(v: string | null | undefined): string | null {
  const e = (v ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : null;
}

function last10(v: string | null | undefined): string | null {
  const d = (v ?? "").replace(/\D/g, "").slice(-10);
  return d.length === 10 ? d : null;
}

export function splitName(name: string): { first: string | null; last: string | null } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: null, last: null };
  return { first: parts[0], last: parts.length > 1 ? parts.slice(1).join(" ") : null };
}

/** An existing contact with this email, or failing that this phone number. Prefers FUB's copy. */
export function findContact(email: string | null | undefined, phone: string | null | undefined): string | null {
  const e = cleanEmail(email);
  if (e) {
    const rows = sqlite.prepare(`SELECT fub_id AS id FROM crm_contacts WHERE lower(trim(email)) = ?`).all(e) as Array<{ id: string }>;
    const pick = rows.find((r) => !isNativeContact(r.id)) ?? rows[0];
    if (pick) return pick.id;
  }
  const p = last10(phone);
  if (p) {
    const rows = sqlite
      .prepare(`SELECT fub_id AS id, phone FROM crm_contacts WHERE phone IS NOT NULL AND phone != ''`)
      .all() as Array<{ id: string; phone: string }>;
    const matches = rows.filter((r) => last10(r.phone) === p);
    const pick = matches.find((r) => !isNativeContact(r.id)) ?? matches[0];
    if (pick) return pick.id;
  }
  return null;
}

export interface NewContact {
  name: string;
  email?: string | null;
  phone?: string | null;
  stage?: string | null;
  source?: string | null;
  tags?: string[];
  assignedTo?: string | null;
}

export function createNativeContact(input: NewContact) {
  const id = `${NATIVE_PREFIX}${randomBytes(6).toString("hex")}`;
  const now = new Date().toISOString();
  const { first, last } = splitName(input.name);
  storage.upsertCrmContacts([
    {
      fubId: id,
      name: input.name.trim(),
      firstName: first,
      lastName: last,
      email: cleanEmail(input.email) ?? (input.email?.trim() || null),
      phone: input.phone?.trim() || null,
      stage: input.stage?.trim() || "Lead",
      source: input.source?.trim() || null,
      assignedTo: input.assignedTo ?? null,
      tags: JSON.stringify(Array.from(new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean)))),
      // The FUB-named timestamp columns are what every list sorts on.
      fubCreatedAt: now,
      fubUpdatedAt: now,
      lastActivityAt: now,
      raw: JSON.stringify({ origin: "app" }),
      syncedAt: now,
    },
  ]);
  return storage.getCrmContact(id)!;
}

/** Edit a contact the app created. Imported ones are edited through contact-edits.ts, which records the edit. */
export function updateNativeContact(id: string, patch: Partial<NewContact>) {
  const existing = storage.getCrmContact(id);
  if (!existing || !isNativeContact(id)) return null;
  const name = patch.name?.trim() || existing.name || "";
  const { first, last } = splitName(name);
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `UPDATE crm_contacts SET name = ?, first_name = ?, last_name = ?, email = ?, phone = ?, stage = ?, source = ?,
         tags = ?, fub_updated_at = ?, synced_at = ? WHERE fub_id = ?`,
    )
    .run(
      name,
      first,
      last,
      patch.email !== undefined ? cleanEmail(patch.email) ?? (patch.email?.trim() || null) : existing.email,
      patch.phone !== undefined ? patch.phone?.trim() || null : existing.phone,
      patch.stage !== undefined ? patch.stage?.trim() || "Lead" : existing.stage,
      patch.source !== undefined ? patch.source?.trim() || null : existing.source,
      patch.tags !== undefined ? JSON.stringify(Array.from(new Set(patch.tags.map((t) => t.trim()).filter(Boolean)))) : existing.tags,
      now,
      now,
      id,
    );
  return storage.getCrmContact(id)!;
}

/**
 * A lead just arrived: make sure there's a contact for it. Returns the
 * contact's id and whether it was new. Fills in the contact's missing phone
 * or name from the lead, whether the app created it or it came from FUB.
 */
export function ensureContactForLead(lead: Pick<Lead, "name" | "email" | "phone" | "source">): { id: string; created: boolean } | null {
  if (!cleanEmail(lead.email) && !last10(lead.phone)) return null;
  const existing = findContact(lead.email, lead.phone);
  if (existing) {
    const c = storage.getCrmContact(existing)!;
    if (isNativeContact(existing)) {
      if ((!c.phone && lead.phone) || (!c.name && lead.name)) {
        updateNativeContact(existing, { phone: c.phone || lead.phone, name: c.name || lead.name });
      }
    } else {
      // Imported from FUB: only fill blanks, never overwrite what's there.
      if (!c.phone && lead.phone?.trim()) sqlite.prepare(`UPDATE crm_contacts SET phone = ? WHERE fub_id = ?`).run(lead.phone.trim(), existing);
      if (!c.name?.trim() && lead.name?.trim()) {
        const { first, last } = splitName(lead.name.trim());
        sqlite.prepare(`UPDATE crm_contacts SET name = ?, first_name = ?, last_name = ? WHERE fub_id = ?`).run(lead.name.trim(), first, last, existing);
      }
    }
    const now = new Date().toISOString();
    sqlite.prepare(`UPDATE crm_contacts SET last_activity_at = ?, fub_updated_at = ? WHERE fub_id = ?`).run(now, now, existing);
    return { id: existing, created: false };
  }
  const c = createNativeContact({
    name: lead.name?.trim() || cleanEmail(lead.email) || lead.phone || "New lead",
    email: lead.email,
    phone: lead.phone,
    stage: "Lead",
    source: lead.source ? `Website · ${lead.source}` : "Website",
  });
  return { id: c.fubId, created: true };
}

// ---- Merging two contacts into one ---------------------------------------------------

/** Every column outside crm_contacts that names a contact. */
const CONTACT_REFERENCES: Array<[table: string, column: string]> = [
  ["crm_activities", "contact_fub_id"],
  ["crm_deals", "contact_fub_id"],
  ["tours", "contact_fub_id"],
  ["deals", "crm_contact_fub_id"],
  ["inbox_emails", "contact_fub_id"],
  ["tracked_emails", "contact_fub_id"],
  ["sms_messages", "contact_fub_id"],
  ["automation_runs", "contact_fub_id"],
  ["automation_fired", "contact_fub_id"],
  ["contact_tags", "contact_fub_id"],
  ["new_lead_texts", "contact_fub_id"],
];

function tableExists(name: string): boolean {
  return !!sqlite.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
}

/** Move everything from one contact to another, then remove the first. */
export function mergeContactInto(fromId: string, toId: string) {
  if (fromId === toId) return;
  const tx = sqlite.transaction(() => {
    for (const [table, column] of CONTACT_REFERENCES) {
      if (!tableExists(table)) continue;
      // OR IGNORE: where both already have the row (a tag, a fired trigger),
      // the target's copy stands and the leftover is cleared below.
      sqlite.prepare(`UPDATE OR IGNORE ${table} SET ${column} = ? WHERE ${column} = ?`).run(toId, fromId);
      sqlite.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(fromId);
    }
    if (tableExists("inbox_read")) {
      // Keep whichever read time is later.
      const rows = sqlite.prepare(`SELECT read_at FROM inbox_read WHERE contact_fub_id IN (?, ?)`).all(fromId, toId) as Array<{ read_at: string }>;
      const latest = rows.map((r) => r.read_at).sort().pop();
      sqlite.prepare(`DELETE FROM inbox_read WHERE contact_fub_id IN (?, ?)`).run(fromId, toId);
      if (latest) sqlite.prepare(`INSERT INTO inbox_read (contact_fub_id, read_at) VALUES (?, ?)`).run(toId, latest);
    }
    sqlite.prepare(`DELETE FROM crm_contacts WHERE fub_id = ?`).run(fromId);
  });
  tx();
}

// Every lead the app creates gets a contact, and starts any new-lead
// automations (server/automations.ts). See storage.createLead.
let quietLeads = false;
/**
 * Create leads inside fn as a backfill: each still gets its contact, but no
 * new-lead action plans start and Spencer isn't texted or notified about each.
 */
export function asBackfill<T>(fn: () => T): T {
  quietLeads = true;
  try {
    return fn();
  } finally {
    quietLeads = false;
  }
}

storage.onLeadCreated = (lead) => {
  let contact: { id: string; created: boolean } | null = null;
  try {
    contact = ensureContactForLead(lead);
  } catch (e: any) {
    console.error("[contacts] couldn't create a contact for lead", lead.id, e?.message ?? e);
  }
  if (!contact) return;
  // A backfill (asBackfill): the contact only, no plans and no alert.
  if (quietLeads) return;
  try {
    onNewLead(lead, contact.id);
  } catch (e: any) {
    console.error("[automations] couldn't start plans for lead", lead.id, e?.message ?? e);
  }
  // A text to Spencer's cell (lead-alerts.ts). Loaded lazily: it pulls in sms.ts, which imports this file.
  const id = contact.id;
  const created = contact.created;
  import("./lead-alerts")
    .then((m) => m.alertForLead(lead, id, created))
    .catch((e) => console.error("[lead-alerts] couldn't alert for lead", lead.id, e?.message ?? e));
};
