// "Describe the homes you want a report on" — plain words to report filters.
//
// Spencer types something like "triple garage walkouts within 2 km of Aspen
// Woods, built 2005–2015, over 2,500 sq ft". Claude reads it into the same
// fields the custom-filter form has — nothing more — and this module turns
// that reading into a draft the form is filled with: the place looked up
// against the feed (so the centre is a real point, not a guess), every value
// validated by parseFilters, and anything the words asked for that no filter
// can express listed as not applied. Spencer adjusts the form and generates;
// Claude never runs a report itself.

import Anthropic from "@anthropic-ai/sdk";
import { FEATURES, parseFilters, type ReportFilters } from "./report-filters";
import { findPlaces } from "./report-places";
import { listScopes, PROPERTY_CLASSES, type ClassFilter } from "./market-stats";

const MODEL = process.env.REPORT_ASK_MODEL?.trim() || "claude-opus-5-5";

/** What Claude is asked to return. Every field maps to one control on the form. */
export interface Reading {
  propertyClass: ClassFilter | null;
  area: {
    type: "radius" | "community" | "communities" | "city" | "district" | "none";
    /** An address, MLS® number, community or city name, as written. */
    place: string | null;
    /** For "communities": each community named, as written. */
    places: string[];
    /** For "communities": the area's own name if one is given ("Upper West Side"). */
    label: string | null;
    km: number | null;
  };
  priceMin: number | null;
  priceMax: number | null;
  bedsMin: number | null;
  bathsMin: number | null;
  lotSqftMin: number | null;
  lotSqftMax: number | null;
  yearMin: number | null;
  yearMax: number | null;
  sqftMin: number | null;
  sqftMax: number | null;
  garageMin: number | null;
  features: string[];
  /** Parts of the request no field can express, in the user's words. */
  unapplied: string[];
}

const nullable = (t: object) => ({ anyOf: [t, { type: "null" }] });

const READING_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["propertyClass", "area", "priceMin", "priceMax", "bedsMin", "bathsMin", "lotSqftMin", "lotSqftMax", "yearMin", "yearMax", "sqftMin", "sqftMax", "garageMin", "features", "unapplied"],
  properties: {
    propertyClass: nullable({ type: "string", enum: [...PROPERTY_CLASSES, "all"] }),
    area: {
      type: "object",
      additionalProperties: false,
      required: ["type", "place", "places", "label", "km"],
      properties: {
        type: { type: "string", enum: ["radius", "community", "communities", "city", "district", "none"] },
        place: nullable({ type: "string" }),
        places: { type: "array", items: { type: "string" } },
        label: nullable({ type: "string" }),
        km: nullable({ type: "number" }),
      },
    },
    priceMin: nullable({ type: "integer" }),
    priceMax: nullable({ type: "integer" }),
    bedsMin: nullable({ type: "integer" }),
    bathsMin: nullable({ type: "number" }),
    lotSqftMin: nullable({ type: "integer" }),
    lotSqftMax: nullable({ type: "integer" }),
    yearMin: nullable({ type: "integer" }),
    yearMax: nullable({ type: "integer" }),
    sqftMin: nullable({ type: "integer" }),
    sqftMax: nullable({ type: "integer" }),
    garageMin: nullable({ type: "integer" }),
    features: { type: "array", items: { type: "string", enum: FEATURES.map((f) => f.key) } },
    unapplied: { type: "array", items: { type: "string" } },
  },
} as const;

const SYSTEM = `You turn a Calgary real estate agent's description of a group of homes into the filters of a market report. Fill only what the description states or clearly implies; leave everything else null or empty. Never invent a place.

Fields:
- propertyClass: detached (houses, single-family), semi_detached (duplex, half duplex), row (townhouse, townhome), apartment (condo apartment), or all. null if not said.
- area.type: "radius" when the description gives a distance around a place ("within 2 km of …", "near …" with a distance). "community" for one named Calgary community/neighbourhood without a distance. "communities" when two or more communities are named, or an area made of several ("Upper West Side (West Springs, Aspen Woods…)"). "city" for a whole city or town (Calgary, Airdrie, Cochrane, Okotoks…). "district" for a board zone like "CAL Zone W". "none" if no place.
- area.place: the address, MLS number, community or city exactly as written. For "near" or "around" a community with no distance, use type "radius" only if a distance is given; otherwise "community".
- area.places: for "communities", every community named, each as written; otherwise empty. area.label: for "communities", the area's own name if one is given ("Upper West Side"), else null.
- area.km: the distance in kilometres (convert metres or miles). null unless type is radius.
- priceMin / priceMax: price range in dollars ("$1.5M" = 1500000, "under 900k" = priceMax 900000).
- bedsMin: bedrooms at least ("4 bed" = 4). bathsMin: bathrooms at least (halves allowed).
- lotSqftMin / lotSqftMax: lot size in square feet (convert acres × 43,560 and square metres; "big lot" alone is not a number, put it in unapplied).
- yearMin / yearMax: year built range. "built in the 2000s" = 2000–2009; "a 10-year period around 2010" = 2005–2015; "newer than 2015" = yearMin 2016.
- sqftMin / sqftMax: above-grade living area in square feet (convert square metres).
- garageMin: garage stalls at least. single = 1, double = 2, triple = 3, four-car or quad = 4.
- features: any of ${FEATURES.map((f) => `${f.key} (${f.label})`).join(", ")}. For backing onto a park or green space, a corner lot, a cul-de-sac, or not being on a busy road, use the map_ keys (checked on the City of Calgary map); use backs_green, corner_lot or cul_de_sac only when the description says "listed as" or the area is outside Calgary.
- unapplied: each part of the description that none of these fields can express ("renovated kitchen", a feature not in the list), in a few of the user's words, so the agent knows it was not applied.`;

export function askReadiness(): { ok: boolean; reason?: string } {
  if (process.env.REPORT_ASK_FAKE === "1") return { ok: true };
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    return { ok: false, reason: "ANTHROPIC_API_KEY is not set on the server, so descriptions can't be read. Use the filters below." };
  }
  return { ok: true };
}

async function read(text: string): Promise<Reading> {
  if (process.env.REPORT_ASK_FAKE === "1") return fakeReading(text);
  const client = new Anthropic();
  // A short extraction: low effort is plenty. Server-side fallback reruns a
  // rare safety decline on another model instead of failing the box.
  const msg = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema: READING_SCHEMA as any } },
    system: SYSTEM,
    messages: [{ role: "user", content: `<<<DESCRIPTION\n${text}\nDESCRIPTION>>>` }],
  });
  if (msg.stop_reason === "refusal") throw new Error("Claude declined to read this description.");
  if (msg.stop_reason === "max_tokens") throw new Error("Claude's reading was cut off. Try a shorter description.");
  const out = msg.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  try {
    return JSON.parse(out) as Reading;
  } catch {
    throw new Error("Claude's reading came back malformed. Try again.");
  }
}

/** What the form is filled with. */
export interface Draft {
  kind: "radius" | "subdivision" | "communities" | "city" | "district" | null;
  /** The community, city or district name; for several communities, the area's own name if given. */
  name: string | null;
  city: string | null;
  cls: ClassFilter | null;
  filters: ReportFilters | null;
  /** In words, for the line above the form: what was understood. */
  notes: string[];
  /** Asked for, but nothing on the form can do it. */
  unapplied: string[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * A reading → a draft. Pure apart from looking places up in the feed, so it is
 * what the tests exercise; the reading itself is Claude's.
 */
export function draftFromReading(r: Reading): Draft {
  const notes: string[] = [];
  const unapplied = [...(r.unapplied ?? [])];
  let kind: Draft["kind"] = null;
  let name: string | null = null;
  let city: string | null = null;
  let radius: ReportFilters["radius"] | undefined;
  let communities: string[] | undefined;

  const place = r.area?.place?.trim() || null;
  if (r.area?.type === "radius" && place) {
    const hit = findPlaces(place)[0];
    if (hit) {
      const km = r.area.km && r.area.km > 0 ? Math.min(50, Math.max(0.1, r.area.km)) : 2;
      if (!r.area.km) notes.push("No distance given, so the radius starts at 2 km.");
      radius = { lat: hit.lat, lng: hit.lng, km, label: hit.label };
      kind = "radius";
      city = hit.city ?? "Calgary";
      if (norm(hit.label) !== norm(place)) notes.push(`Centred on ${hit.label}${hit.kind === "community" ? " (the middle of the community)" : ""}.`);
    } else {
      unapplied.push(`couldn't find "${place}" in the MLS® data to centre a radius on`);
    }
  } else if (r.area?.type === "communities" || (r.area?.type === "community" && (r.area.places?.length ?? 0) > 1)) {
    const subs = listScopes().subdivisions;
    const found: Array<{ name: string; city?: string | null }> = [];
    for (const want of (r.area.places?.length ? r.area.places : place ? [place] : []).map((p) => p.trim()).filter(Boolean)) {
      const n = norm(want);
      const hit = subs.find((o) => norm(o.name) === n) ?? subs.find((o) => norm(o.name).includes(n) || n.includes(norm(o.name)));
      if (hit) {
        if (!found.some((f) => f.name === hit.name)) found.push(hit);
      } else unapplied.push(`no sales on file for "${want}"`);
    }
    if (found.length === 1) {
      kind = "subdivision";
      name = found[0].name;
      city = found[0].city ?? null;
    } else if (found.length > 1) {
      kind = "communities";
      communities = found.map((f) => f.name);
      const cities = Array.from(new Set(found.map((f) => f.city ?? "")));
      city = cities.length === 1 && cities[0] ? cities[0] : null;
      name = r.area.label?.trim() || null;
    }
  } else if ((r.area?.type === "community" || r.area?.type === "city" || r.area?.type === "district") && place) {
    const scopes = listScopes();
    const list = r.area.type === "city" ? scopes.cities : r.area.type === "district" ? scopes.districts : scopes.subdivisions;
    const want = norm(place);
    const hit = list.find((o) => norm(o.name) === want) ?? list.find((o) => norm(o.name).includes(want) || want.includes(norm(o.name)));
    if (hit) {
      kind = r.area.type === "community" ? "subdivision" : r.area.type;
      name = hit.name;
      city = r.area.type === "city" ? null : hit.city ?? null;
    } else {
      unapplied.push(`no sales on file for "${place}"`);
    }
  }

  // Each group is validated on its own, so one bad value (a year range
  // written backwards) drops only that group, and says so.
  const garage = r.garageMin == null ? null : Math.min(4, Math.max(1, Math.round(r.garageMin)));
  const groups: Array<Record<string, unknown>> = [
    { radius },
    { communities },
    { priceMin: r.priceMin, priceMax: r.priceMax },
    { bedsMin: r.bedsMin },
    { bathsMin: r.bathsMin },
    { lotSqftMin: r.lotSqftMin, lotSqftMax: r.lotSqftMax },
    { yearMin: r.yearMin, yearMax: r.yearMax },
    { sqftMin: r.sqftMin, sqftMax: r.sqftMax },
    { garageMin: garage },
    { features: (r.features ?? []).filter((k) => FEATURES.some((f) => f.key === k)) },
  ];
  const merged: ReportFilters = {};
  for (const g of groups) {
    const one = parseFilters(g);
    if (one && "error" in one) unapplied.push(one.error);
    else if (one) Object.assign(merged, one);
  }
  const filters: ReportFilters | null = Object.keys(merged).length ? merged : null;

  const cls = r.propertyClass && (r.propertyClass === "all" || (PROPERTY_CLASSES as readonly string[]).includes(r.propertyClass)) ? r.propertyClass : null;
  return { kind, name, city, cls, filters, notes, unapplied };
}

export async function interpretCriteria(text: string): Promise<Draft> {
  const t = text.trim().slice(0, 1000);
  if (!t) throw new Error("Describe the homes first.");
  return draftFromReading(await read(t));
}

/**
 * Local stand-in (REPORT_ASK_FAKE=1) for screenshots without an API key:
 * catches the obvious phrasings only.
 */
export function fakeReading(text: string): Reading {
  const t = text.toLowerCase();
  const km = t.match(/(\d+(?:\.\d+)?)\s*(?:km|kilomet)/);
  const of = text.match(/(?:of|around|near)\s+([A-Z0-9][^,.;]*?)(?=,|\.|;| built| over| under| with|$)/);
  const years = t.match(/(19|20)\d{2}\s*(?:-|–|to)\s*(19|20)\d{2}/);
  const ys = years ? years[0].match(/\d{4}/g)!.map(Number) : [];
  // "Upper West Side (West Springs, Aspen Woods)" — an area made of communities.
  const paren = text.match(/in\s+(?:Calgary's\s+)?([A-Z][\w ]*?)\s*\(([^)]+)\)/);
  const price = t.match(/under\s*\$\s*([\d.]+)\s*(m|k)/);
  const beds = t.match(/(\d)\s*\+?\s*bed/);
  const sq = t.match(/(?:over|above|at least)\s*([\d,]+)\s*(?:sq|square)/);
  return {
    propertyClass: /condo|apartment/.test(t) ? "apartment" : /townho|row/.test(t) ? "row" : /house|home|detached/.test(t) ? "detached" : null,
    area: paren
      ? { type: "communities", place: null, places: paren[2].split(/,\s*|\s+and\s+/).map((x) => x.trim()).filter(Boolean), label: paren[1].trim(), km: null }
      : { type: km && of ? "radius" : of ? "community" : "none", place: of ? of[1].trim() : null, places: [], label: null, km: km ? Number(km[1]) : null },
    priceMin: null,
    priceMax: price ? Number(price[1]) * (/m/i.test(price[2]) ? 1_000_000 : 1000) : null,
    bedsMin: beds ? Number(beds[1]) : null,
    bathsMin: null,
    lotSqftMin: null,
    lotSqftMax: null,
    yearMin: ys[0] ?? null,
    yearMax: ys[1] ?? null,
    sqftMin: sq ? Number(sq[1].replace(/,/g, "")) : null,
    sqftMax: null,
    garageMin: /quad|four.car/.test(t) ? 4 : /triple/.test(t) ? 3 : /double/.test(t) ? 2 : null,
    features: [
      /walk.?out/.test(t) ? "walkout" : null,
      /walk.?up/.test(t) ? "walkup" : null,
      /bungalow/.test(t) ? "bungalow" : null,
      /two.storey|2.storey/.test(t) ? "two_storey" : null,
      /finished basement/.test(t) ? "finished_basement" : null,
      /green space|backs onto (a )?park/.test(t) ? "backs_green" : null,
    ].filter(Boolean) as string[],
    unapplied: [/renovat/.test(t) ? "renovated" : null].filter(Boolean) as string[],
  };
}
