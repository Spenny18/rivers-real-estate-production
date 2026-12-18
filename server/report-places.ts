// Centre points for a radius report: an address or MLS® number from the feed,
// or the middle of a community. Everything comes from listings we already
// hold, so no geocoding service is involved — a home that has been listed in
// the last two years has coordinates here.

import { sqlite } from "./storage";

export interface Place {
  kind: "address" | "community";
  label: string;
  lat: number;
  lng: number;
  city: string | null;
  /** The community it sits in, for an address. */
  subdivision: string | null;
}

/**
 * The feed fills a missing address with the placeholder "<City>, AB" (see
 * rets-sync); its coordinates are wherever the board put the pin, so it is
 * no use as a centre.
 */
function isPlaceholder(address: string, city: string | null): boolean {
  const a = address.trim().toLowerCase();
  return !a || /^[^,]+,\s*ab$/.test(a) || (!!city && a === `${city.toLowerCase()}, ab`);
}

/** Calgary's own addresses drop ", Calgary, AB …" noise for the label. */
function tidyAddress(address: string): string {
  return address.replace(/,\s*(Calgary|AB|Alberta)\b.*$/i, "").trim();
}

export function findPlaces(q: string, limit = 8): Place[] {
  const term = q.trim();
  if (term.length < 2) return [];
  const like = `%${term.replace(/[%_]/g, " ")}%`;
  const mlsNumber = /^[a-z]?\d{5,}$/i.test(term) ? term.toUpperCase() : null;

  const communities = sqlite
    .prepare(
      `SELECT subdivision AS name, city, AVG(lat) AS lat, AVG(lng) AS lng, COUNT(*) AS n
         FROM mls_history
        WHERE subdivision LIKE @like AND lat IS NOT NULL AND lng IS NOT NULL AND lat <> 0
        GROUP BY subdivision, city
        ORDER BY n DESC
        LIMIT 3`,
    )
    .all({ like }) as Array<{ name: string; city: string | null; lat: number; lng: number }>;

  const addresses = sqlite
    .prepare(
      `SELECT full_address AS address, city, subdivision, lat, lng FROM (
         SELECT full_address, city, subdivision, lat, lng, mls_number AS mls, 0 AS src FROM mls_listings
          WHERE lat IS NOT NULL AND lng IS NOT NULL AND lat <> 0
            AND (full_address LIKE @like OR (@mls IS NOT NULL AND (mls_number = @mls OR id = @mls)))
         UNION ALL
         SELECT full_address, city, subdivision, lat, lng, id AS mls, 1 AS src FROM mls_history
          WHERE lat IS NOT NULL AND lng IS NOT NULL AND lat <> 0
            AND (full_address LIKE @like OR (@mls IS NOT NULL AND id = @mls))
       )
       ORDER BY src
       LIMIT 60`,
    )
    .all({ like, mls: mlsNumber }) as Array<{ address: string | null; city: string | null; subdivision: string | null; lat: number; lng: number }>;

  const out: Place[] = communities.map((c) => ({
    kind: "community",
    label: c.name,
    lat: Math.round(c.lat * 1e6) / 1e6,
    lng: Math.round(c.lng * 1e6) / 1e6,
    city: c.city,
    subdivision: c.name,
  }));
  const seen = new Set<string>();
  for (const a of addresses) {
    if (!a.address || isPlaceholder(a.address, a.city)) continue;
    const label = tidyAddress(a.address);
    const key = label.toLowerCase().replace(/\s+/g, " ");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: "address", label, lat: a.lat, lng: a.lng, city: a.city, subdivision: a.subdivision });
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}
