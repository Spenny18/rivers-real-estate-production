// The deal's link to its CRM contact.
//
// When a document completes or a party declines, a note lands on the linked
// contact's timeline in the app's own CRM, so it shows there without anyone
// retyping. (This used to post to Follow Up Boss, which has been cancelled.)
// Best-effort: a failed note is logged, never surfaced to a signer.

import { addNote } from "./notes-tasks";
import { storage } from "./storage";
import type { Deal } from "@shared/schema";

/** Where the admin opens a contact: its record in the CRM. */
export const CONTACT_URL = (contactId: string) => `/admin/crm?contact=${encodeURIComponent(contactId)}`;

export function noteOnContact(deal: Pick<Deal, "crmContactFubId">, subject: string, body: string): { ok: boolean; error?: string } {
  const id = deal.crmContactFubId;
  if (!id) return { ok: false, error: "deal has no contact" };
  try {
    if (!storage.getCrmContact(id)) return { ok: false, error: "contact not found" };
    addNote(id, `${subject.slice(0, 200)}\n\n${body.slice(0, 5000)}`);
    return { ok: true };
  } catch (e: any) {
    console.error("[deal-notes] note failed:", e?.message ?? e);
    return { ok: false, error: String(e?.message ?? e) };
  }
}
