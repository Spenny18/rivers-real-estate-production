// A contact's profile picture, looked up by their email address. Gravatar is
// the public directory of email profile pictures (WordPress, GitHub, Slack and
// many other sites use it), so if a contact has set one for their address,
// the CRM shows it in place of their initials. No picture → 404, and the
// client keeps the initials.
//
// The lookup runs on the server so the browser makes one same-origin request
// per contact, and the answer (picture or none) is cached here for a day so
// a busy inbox list doesn't ask Gravatar again on every render.

import { createHash } from "node:crypto";

export type Photo = { body: Buffer; contentType: string };

type Entry = { at: number; photo: Photo | null };

const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 2000;
const MAX_BYTES = 512 * 1024;
const cache = new Map<string, Entry>();

export function normalizeEmail(email: string | null | undefined): string | null {
  const e = (email ?? "").trim().toLowerCase();
  // One address only, and a plausible one: "a@b.c".
  return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(e) ? e : null;
}

/** Gravatar's key for an address: SHA-256 of the trimmed, lower-cased email. */
export function gravatarHash(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

export function gravatarUrl(email: string, size = 160): string {
  // d=404: answer 404 rather than a generated placeholder when there is none.
  return `https://gravatar.com/avatar/${gravatarHash(email)}?s=${size}&d=404`;
}

/**
 * The contact's picture, or null when their address has none. A failed
 * lookup (network, timeout) also returns null but isn't cached, so it is
 * tried again next time.
 */
export async function contactPhoto(
  email: string | null | undefined,
  opts: { fetchImpl?: typeof fetch; now?: number } = {},
): Promise<Photo | null> {
  const e = normalizeEmail(email);
  if (!e) return null;
  const key = gravatarHash(e);
  const now = opts.now ?? Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.photo;

  const doFetch = opts.fetchImpl ?? fetch;
  let photo: Photo | null;
  try {
    const res = await doFetch(gravatarUrl(e), { signal: AbortSignal.timeout(5000) });
    if (res.status === 404) {
      photo = null;
    } else if (!res.ok) {
      return null;
    } else {
      const contentType = res.headers.get("content-type") ?? "";
      const body = Buffer.from(await res.arrayBuffer());
      photo = contentType.startsWith("image/") && body.length > 0 && body.length <= MAX_BYTES ? { body, contentType } : null;
    }
  } catch {
    return null;
  }

  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.delete(key);
  cache.set(key, { at: now, photo });
  return photo;
}

export function clearContactPhotoCache(): void {
  cache.clear();
}
