// The admin's top search bar (⌘K): one query across everything in the app.
//
//   contacts       crm_contacts — name, email, phone (by digits)
//   tasks          crm_activities kind=task — title, note
//   transactions   deals (the app's own) — title, address, MLS #
//   pipeline       crm_deals (imported from Follow Up Boss) — name
//   listings       listings (the app's own) — title, address, neighbourhood
//   mls            mls_listings — address, MLS #, community
//   emails         inbox_emails — subject
//   blog posts, neighbourhoods, condo buildings — title / name
//
// Every word typed has to match somewhere in the row ("ralph sm" finds Ralph
// Smith), and each group is capped so a short query stays fast and the
// dropdown stays short. Pages of the app itself are matched in the browser.

import { sqlite } from "./storage";

export type SearchHitType =
  | "contact"
  | "task"
  | "deal"
  | "pipeline"
  | "listing"
  | "mls"
  | "email"
  | "post"
  | "neighbourhood"
  | "condo";

export interface SearchHit {
  type: SearchHitType;
  id: string;
  title: string;
  subtitle: string | null;
  href: string;
  /** Opens on the public site, in a new tab. */
  external?: boolean;
}

export interface SearchGroup {
  type: SearchHitType;
  label: string;
  hits: SearchHit[];
}

export const MIN_QUERY_LENGTH = 2;

/** Lower-cased words, with LIKE's wildcards escaped so "50%" is literal. */
export function queryTokens(q: string): string[] {
  return q
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 6)
    .map((t) => t.replace(/[\\%_]/g, (c) => `\\${c}`));
}

/**
 * A WHERE fragment requiring every token to appear in at least one of the
 * given (already lower-cased) expressions, and its bound values.
 */
function everyTokenIn(exprs: string[], tokens: string[]): { sql: string; params: string[] } {
  const params: string[] = [];
  const parts = tokens.map((t) => {
    const like = `%${t}%`;
    return `(${exprs
      .map((e) => {
        params.push(like);
        return `${e} LIKE ? ESCAPE '\\'`;
      })
      .join(" OR ")})`;
  });
  return { sql: parts.join(" AND "), params };
}

const digitsOf = (expr: string) =>
  `replace(replace(replace(replace(replace(replace(coalesce(${expr}, ''), ' ', ''), '-', ''), '(', ''), ')', ''), '.', ''), '+', '')`;

const money = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? null : `$${Math.round(n).toLocaleString("en-CA")}`;

const join = (...parts: Array<string | null | undefined | false>) => parts.filter(Boolean).join(" · ") || null;

function tableExists(name: string): boolean {
  return !!sqlite.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
}

// ---- Each kind of thing -------------------------------------------------------------

function contacts(q: string, tokens: string[], limit: number): SearchHit[] {
  const name = `lower(coalesce(name, coalesce(first_name, '') || ' ' || coalesce(last_name, '')))`;
  const text = everyTokenIn([name, "lower(coalesce(email, ''))"], tokens);
  // A query that's mostly a phone number matches on its digits, however typed.
  const digits = q.replace(/\D/g, "");
  const byPhone = digits.length >= 3 && digits.length >= q.replace(/\s/g, "").length - 2;
  const where = byPhone ? `(${text.sql}) OR ${digitsOf("phone")} LIKE ?` : text.sql;
  const params: Array<string | number> = byPhone ? [...text.params, `%${digits}%`] : [...text.params];
  const first = `${tokens[0]}%`;
  const rows = sqlite
    .prepare(
      `SELECT fub_id, name, first_name, last_name, email, phone, stage
       FROM crm_contacts
       WHERE ${where}
       ORDER BY (${name} LIKE ? ESCAPE '\\') DESC, coalesce(last_activity_at, fub_updated_at, '') DESC
       LIMIT ?`,
    )
    .all(...params, first, limit) as Array<Record<string, string | null>>;
  return rows.map((r) => ({
    type: "contact",
    id: String(r.fub_id),
    title: r.name || [r.first_name, r.last_name].filter(Boolean).join(" ") || r.email || r.phone || "Unnamed contact",
    subtitle: join(r.email, r.phone, r.stage),
    href: `/admin/crm?contact=${encodeURIComponent(String(r.fub_id))}`,
  }));
}

function tasks(tokens: string[], limit: number): SearchHit[] {
  const w = everyTokenIn(["lower(coalesce(a.title, ''))", "lower(coalesce(a.body, ''))", "lower(coalesce(cc.name, ''))"], tokens);
  const rows = sqlite
    .prepare(
      `SELECT a.uid, a.title, a.due_at, a.completed, a.contact_fub_id, cc.name AS contact_name
       FROM crm_activities a
       LEFT JOIN crm_contacts cc ON cc.fub_id = a.contact_fub_id
       WHERE a.kind = 'task' AND (${w.sql})
       ORDER BY a.completed ASC, coalesce(a.due_at, a.occurred_at, '') DESC
       LIMIT ?`,
    )
    .all(...w.params, limit) as Array<Record<string, any>>;
  return rows.map((r) => ({
    type: "task",
    id: String(r.uid),
    title: r.title || "Task",
    subtitle: join(
      r.completed ? "Done" : r.due_at ? `Due ${String(r.due_at).slice(0, 10)}` : "Open",
      r.contact_name,
    ),
    href: r.contact_fub_id ? `/admin/crm?contact=${encodeURIComponent(r.contact_fub_id)}` : "/admin/crm?tab=tasks",
  }));
}

function deals(tokens: string[], limit: number): SearchHit[] {
  const w = everyTokenIn(["lower(d.title)", "lower(coalesce(d.address, ''))", "lower(coalesce(d.mls_number, ''))", "lower(coalesce(cc.name, ''))"], tokens);
  const rows = sqlite
    .prepare(
      `SELECT d.id, d.title, d.address, d.kind, d.status, cc.name AS contact_name
       FROM deals d
       LEFT JOIN crm_contacts cc ON cc.fub_id = d.crm_contact_fub_id
       WHERE ${w.sql}
       ORDER BY (d.status = 'active') DESC, d.id DESC
       LIMIT ?`,
    )
    .all(...w.params, limit) as Array<Record<string, any>>;
  return rows.map((r) => ({
    type: "deal",
    id: String(r.id),
    title: r.title,
    subtitle: join(r.address !== r.title && r.address, r.contact_name, `${r.kind} · ${r.status}`),
    href: `/admin/deals/${r.id}`,
  }));
}

function pipeline(tokens: string[], limit: number): SearchHit[] {
  const w = everyTokenIn(["lower(coalesce(d.name, ''))", "lower(coalesce(cc.name, ''))"], tokens);
  const rows = sqlite
    .prepare(
      `SELECT d.fub_id, d.name, d.value, d.stage_name, d.contact_fub_id, cc.name AS contact_name
       FROM crm_deals d
       LEFT JOIN crm_contacts cc ON cc.fub_id = d.contact_fub_id
       WHERE ${w.sql}
       ORDER BY coalesce(d.fub_updated_at, '') DESC
       LIMIT ?`,
    )
    .all(...w.params, limit) as Array<Record<string, any>>;
  return rows.map((r) => ({
    type: "pipeline",
    id: String(r.fub_id),
    title: r.name || r.contact_name || "Deal",
    subtitle: join(r.stage_name, money(r.value), r.name && r.contact_name !== r.name && r.contact_name),
    href: r.contact_fub_id ? `/admin/crm?contact=${encodeURIComponent(r.contact_fub_id)}` : "/admin/crm",
  }));
}

function listings(tokens: string[], limit: number): SearchHit[] {
  const w = everyTokenIn(["lower(title)", "lower(address)", "lower(neighbourhood)"], tokens);
  const rows = sqlite
    .prepare(
      `SELECT id, title, address, neighbourhood, price, status FROM listings
       WHERE ${w.sql}
       ORDER BY (status = 'active') DESC, created_at DESC
       LIMIT ?`,
    )
    .all(...w.params, limit) as Array<Record<string, any>>;
  return rows.map((r) => ({
    type: "listing",
    id: String(r.id),
    title: r.address || r.title,
    subtitle: join(r.neighbourhood, money(r.price), r.status),
    href: `/admin/listings/${encodeURIComponent(r.id)}`,
  }));
}

function mls(tokens: string[], limit: number): SearchHit[] {
  const w = everyTokenIn(
    ["lower(full_address)", "lower(mls_number)", "lower(coalesce(subdivision, neighbourhood, ''))"],
    tokens,
  );
  const rows = sqlite
    .prepare(
      `SELECT id, mls_number, full_address, unit, subdivision, neighbourhood, city, status, list_price, sold_price
       FROM mls_listings
       WHERE ${w.sql}
       ORDER BY (lower(mls_number) = ?) DESC, (status = 'Active') DESC, coalesce(list_date, '') DESC
       LIMIT ?`,
    )
    .all(...w.params, tokens.join(" ").replace(/\\/g, ""), limit) as Array<Record<string, any>>;
  return rows.map((r) => ({
    type: "mls",
    id: String(r.id),
    title: r.full_address,
    subtitle: join(r.subdivision || r.neighbourhood, money(r.sold_price ?? r.list_price), r.status, `MLS ${r.mls_number}`),
    href: `/mls/${encodeURIComponent(r.id)}`,
    external: true,
  }));
}

function emails(tokens: string[], limit: number): SearchHit[] {
  if (!tableExists("inbox_emails")) return [];
  const w = everyTokenIn(["lower(coalesce(e.subject, ''))"], tokens);
  const rows = sqlite
    .prepare(
      `SELECT e.gmail_id, e.subject, e.occurred_at, e.direction, e.contact_fub_id, cc.name AS contact_name
       FROM inbox_emails e
       LEFT JOIN crm_contacts cc ON cc.fub_id = e.contact_fub_id
       WHERE ${w.sql}
       ORDER BY e.occurred_at DESC
       LIMIT ?`,
    )
    .all(...w.params, limit) as Array<Record<string, any>>;
  return rows.map((r) => ({
    type: "email",
    id: String(r.gmail_id),
    title: r.subject || "(no subject)",
    subtitle: join(r.contact_name, r.direction === "inbound" ? "Received" : "Sent", String(r.occurred_at).slice(0, 10)),
    href: `/admin/inbox?contact=${encodeURIComponent(r.contact_fub_id)}`,
  }));
}

function posts(tokens: string[], limit: number): SearchHit[] {
  const w = everyTokenIn(["lower(title)", "lower(slug)"], tokens);
  const rows = sqlite
    .prepare(`SELECT slug, title, status, category FROM blog_posts WHERE ${w.sql} ORDER BY published_at DESC LIMIT ?`)
    .all(...w.params, limit) as Array<Record<string, any>>;
  return rows.map((r) => ({
    type: "post",
    id: String(r.slug),
    title: r.title,
    subtitle: join(r.category, r.status === "draft" ? "Draft" : "Published"),
    href: `/admin/blog?post=${encodeURIComponent(r.slug)}`,
  }));
}

function namedPages(table: "neighbourhoods" | "condo_buildings", tokens: string[], limit: number): SearchHit[] {
  const w = everyTokenIn(["lower(name)"], tokens);
  const rows = sqlite
    .prepare(`SELECT slug, name, tagline FROM ${table} WHERE ${w.sql} ORDER BY (lower(name) LIKE ? ESCAPE '\\') DESC, name LIMIT ?`)
    .all(...w.params, `${tokens[0]}%`, limit) as Array<Record<string, any>>;
  const neighbourhood = table === "neighbourhoods";
  return rows.map((r) => ({
    type: neighbourhood ? "neighbourhood" : "condo",
    id: String(r.slug),
    title: r.name,
    subtitle: r.tagline || null,
    href: `/${neighbourhood ? "neighbourhoods" : "condos"}/${encodeURIComponent(r.slug)}`,
    external: true,
  }));
}

// ---- All of it ----------------------------------------------------------------------

/** In the order the dropdown shows them. */
const SOURCES: Array<{ type: SearchHitType; label: string; run: (q: string, tokens: string[], limit: number) => SearchHit[] }> = [
  { type: "contact", label: "Contacts", run: contacts },
  { type: "task", label: "Tasks", run: (_q, t, n) => tasks(t, n) },
  { type: "deal", label: "Transactions", run: (_q, t, n) => deals(t, n) },
  { type: "pipeline", label: "Pipeline", run: (_q, t, n) => pipeline(t, n) },
  { type: "listing", label: "My listings", run: (_q, t, n) => listings(t, n) },
  { type: "mls", label: "MLS properties", run: (_q, t, n) => mls(t, n) },
  { type: "email", label: "Emails", run: (_q, t, n) => emails(t, n) },
  { type: "post", label: "Blog posts", run: (_q, t, n) => posts(t, n) },
  { type: "neighbourhood", label: "Neighbourhoods", run: (_q, t, n) => namedPages("neighbourhoods", t, n) },
  { type: "condo", label: "Condo buildings", run: (_q, t, n) => namedPages("condo_buildings", t, n) },
];

export function globalSearch(rawQuery: string, opts: { perGroup?: number } = {}): SearchGroup[] {
  const q = rawQuery.trim().slice(0, 100);
  if (q.length < MIN_QUERY_LENGTH) return [];
  const tokens = queryTokens(q);
  if (tokens.length === 0) return [];
  const limit = Math.max(1, Math.min(opts.perGroup ?? 5, 20));
  const groups: SearchGroup[] = [];
  for (const s of SOURCES) {
    let hits: SearchHit[] = [];
    try {
      hits = s.run(q, tokens, limit);
    } catch (e) {
      // One missing table (a fresh database, a feature never used) shouldn't
      // take the whole search down with it.
      console.warn(`[search] ${s.type} failed:`, (e as Error).message);
    }
    if (hits.length > 0) groups.push({ type: s.type, label: s.label, hits });
  }
  return groups;
}
