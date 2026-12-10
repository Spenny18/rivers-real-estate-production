// Editing contacts imported from Follow Up Boss.
//
// Follow Up Boss has been cancelled: the app is the only CRM, and nothing is
// synced from or sent to FUB any more. Imported contacts keep their FUB ids as
// their keys; editing one writes the new values to its row and records each
// field that changed in contact_overrides, which is what the contact shows as
// "Edited here". (While the hourly sync ran, those overrides also stopped it
// writing FUB's values back over the app's edits.)
//
// Contacts the app created ("app-" ids) are edited in place (contacts.ts).

import { sqlite, storage } from "./storage";
import { cleanEmail, isNativeContact, splitName, updateNativeContact, type NewContact } from "./contacts";

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS contact_overrides (
    contact_fub_id TEXT NOT NULL,
    field TEXT NOT NULL,
    value TEXT,
    edited_at TEXT NOT NULL,
    pushed_at TEXT, -- unused since Follow Up Boss was cancelled
    push_error TEXT, -- unused since Follow Up Boss was cancelled
    PRIMARY KEY (contact_fub_id, field)
  );
`);

/** The fields that can be edited, in the order a form shows them. */
export const EDITABLE_FIELDS = ["name", "email", "phone", "stage", "source", "tags"] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

export type ContactEdit = Partial<Pick<NewContact, "name" | "email" | "phone" | "stage" | "source" | "tags">>;

interface OverrideRow {
  field: EditableField;
  value: string | null;
  edited_at: string;
}

function overridesFor(id: string): OverrideRow[] {
  return sqlite.prepare(`SELECT field, value, edited_at FROM contact_overrides WHERE contact_fub_id = ?`).all(id) as OverrideRow[];
}

/** What the contact's view shows about its local edits. */
export function contactEditState(id: string) {
  const rows = overridesFor(id);
  return {
    editedFields: rows.map((r) => r.field),
    lastEditedAt: rows.reduce<string | null>((m, r) => (!m || r.edited_at > m ? r.edited_at : m), null),
  };
}

function normalise(field: EditableField, v: unknown): string | null {
  if (field === "tags") {
    const list = Array.isArray(v) ? v : [];
    return JSON.stringify(Array.from(new Set(list.map((t) => String(t).trim()).filter(Boolean))));
  }
  const s = typeof v === "string" ? v.trim() : v == null ? "" : String(v);
  if (field === "email") return cleanEmail(s) ?? (s || null);
  if (field === "stage") return s || "Lead";
  return s || null;
}

function currentValue(c: Record<string, any>, field: EditableField): string | null {
  if (field === "tags") {
    try {
      return normalise("tags", JSON.parse(c.tags ?? "[]"));
    } catch {
      return "[]";
    }
  }
  return normalise(field, c[field]);
}

/** Write one field's value onto a contact row. */
function setField(row: Record<string, any>, field: EditableField, value: string | null) {
  row[field] = value;
  if (field === "name") {
    const { first, last } = splitName(value ?? "");
    row.firstName = first;
    row.lastName = last;
  }
}

/**
 * Edit any contact. Returns the fields that changed (empty when nothing did),
 * or null when there's no such contact.
 */
export function editContact(id: string, patch: ContactEdit): { changed: EditableField[] } | null {
  const existing = storage.getCrmContact(id) as Record<string, any> | undefined;
  if (!existing) return null;
  if (isNativeContact(id)) {
    const before = Object.fromEntries(EDITABLE_FIELDS.map((f) => [f, currentValue(existing, f)]));
    const after = updateNativeContact(id, patch) as Record<string, any> | null;
    return { changed: after ? EDITABLE_FIELDS.filter((f) => currentValue(after, f) !== before[f]) : [] };
  }

  // Only the fields that actually differ: a form sends every field.
  const changed: Array<[EditableField, string | null]> = [];
  for (const f of EDITABLE_FIELDS) {
    if (!(f in patch) || (patch as any)[f] === undefined) continue;
    if (f === "name" && !String(patch.name ?? "").trim()) continue;
    const next = normalise(f, (patch as any)[f]);
    if (next !== currentValue(existing, f)) changed.push([f, next]);
  }
  if (changed.length === 0) return { changed: [] };

  const now = new Date().toISOString();
  const row: Record<string, any> = {};
  for (const [f, v] of changed) setField(row, f, v);
  const cols: Record<string, string> = {
    name: "name",
    firstName: "first_name",
    lastName: "last_name",
    email: "email",
    phone: "phone",
    stage: "stage",
    source: "source",
    tags: "tags",
  };
  const keys = Object.keys(row);
  const tx = sqlite.transaction(() => {
    sqlite
      .prepare(`UPDATE crm_contacts SET ${keys.map((k) => `${cols[k]} = ?`).join(", ")}, fub_updated_at = ? WHERE fub_id = ?`)
      .run(...keys.map((k) => row[k]), now, id);
    const upsert = sqlite.prepare(
      `INSERT INTO contact_overrides (contact_fub_id, field, value, edited_at, pushed_at, push_error) VALUES (?, ?, ?, ?, NULL, NULL)
       ON CONFLICT(contact_fub_id, field) DO UPDATE SET value = excluded.value, edited_at = excluded.edited_at, pushed_at = NULL, push_error = NULL`,
    );
    for (const [f, v] of changed) upsert.run(id, f, v, now);
  });
  tx();

  return { changed: changed.map(([f]) => f) };
}
