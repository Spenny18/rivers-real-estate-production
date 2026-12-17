// The CRM opens a contact as a full page at /admin/crm?contact=<id>. The id
// lives in the address, not only in component state, so the browser's Back
// button returns to the list, a reload keeps the contact open, and every link
// the app and its emails already send (/admin/crm?contact=…) still lands on
// the right person.

/** The contact id in a location's search string, or null when none is open. */
export function contactIdFromSearch(search: string): string | null {
  const id = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("contact");
  return id && id.trim() ? id : null;
}

/**
 * The search string (with its leading "?", or "" when empty) that opens
 * `contactId`, or closes the open contact when it is null. Every other
 * parameter, such as ?tab=tasks, is kept.
 */
export function searchWithContact(search: string, contactId: string | null): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (contactId) params.set("contact", contactId);
  else params.delete("contact");
  const s = params.toString();
  return s ? `?${s}` : "";
}
