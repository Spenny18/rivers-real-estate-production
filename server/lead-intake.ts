// Leads from lead-source emails (REW.ca, Realtor.ca, Zillow, …), read straight
// from Gmail, so new leads don't depend on Follow Up Boss's email parsing.
//
// The Inbox poller (gmail-inbox.ts) already looks at every new message's
// headers. Mail from a contact goes to the Inbox; mail from a known lead
// source's domain comes here instead of being skipped:
//
//   1. The sender's domain says which source it is (LEAD_SOURCES) — the source
//      label is never left to a guess.
//   2. Claude reads the email and returns the person's name, email, phone,
//      what they asked about and whether it's a lead at all (a source's
//      newsletters and account notices aren't).
//   3. A lead with an email or phone becomes a lead + contact, matched to an
//      existing contact by email then phone, and the new-lead action plans
//      start. A reminder about someone already in contacts is attached to
//      them instead. Only an email that carries no way to reach the person
//      (ReferralExchange's "a referral is waiting" emails) waits under
//      "Needs review" on the Enquiries page.
//
// Every email that came through here is kept (lead_intake_emails), with what
// was read from it, so a wrong reading can be checked against the original.
// No email is sent to anyone: the source already notified Spencer.

import Anthropic from "@anthropic-ai/sdk";
import { sqlite, storage } from "./storage";
import { addressesIn, decode, walk, type GmailMessage } from "./gmail-inbox";
import { createNativeContact, findContact, asBackfill } from "./contacts";
import { findListingByAddress } from "./showings";

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS lead_intake_emails (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    gmail_id TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL,
    from_addr TEXT,
    subject TEXT,
    body_text TEXT,
    received_at TEXT NOT NULL,
    -- imported | duplicate | follow_up | needs_review | not_a_lead | dismissed | sample
    status TEXT NOT NULL,
    reason TEXT,
    extracted TEXT,
    lead_id INTEGER,
    contact_fub_id TEXT,
    model TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_lead_intake_status ON lead_intake_emails(status, received_at DESC);
`);

// ---- Sources ---------------------------------------------------------------------------

export interface LeadSource {
  /** The label leads and contacts get — matches Follow Up Boss's source names. */
  label: string;
  /** Sender domains; subdomains match too (em8244.referralexchange.com). */
  domains: string[];
}

export const LEAD_SOURCES: LeadSource[] = [
  { label: "REW.ca", domains: ["rew.ca"] },
  { label: "ReferralExchange", domains: ["referralexchange.com"] },
  { label: "Realtor.ca", domains: ["realtor.ca", "crea.ca"] },
  { label: "Zillow", domains: ["zillow.com"] },
  { label: "RealEstateAgents.com", domains: ["realestateagents.com"] },
  { label: "LoopNet", domains: ["loopnet.com"] },
  { label: "Yelp", domains: ["yelp.com"] },
];

/** The lead source a From header belongs to, by its domain; null for everyone else. */
export function sourceForSender(fromHeader: string): LeadSource | null {
  const addr = addressesIn(fromHeader)[0];
  const domain = addr?.split("@")[1];
  if (!domain) return null;
  return LEAD_SOURCES.find((s) => s.domains.some((d) => domain === d || domain.endsWith(`.${d}`))) ?? null;
}

/** A Gmail search for mail from every source, e.g. `from:(rew.ca OR zillow.com)`. */
export function sourcesGmailQuery(): string {
  return `from:(${LEAD_SOURCES.flatMap((s) => s.domains).join(" OR ")})`;
}

// ---- Reading the email -----------------------------------------------------------------

/**
 * The email as text for Claude. Unlike the Inbox's body, nothing is cut as a
 * "quoted reply" (lead emails are full of "From:"/"Date:" lines), and links
 * keep their address, so "View referral" still says where it goes.
 */
export function leadEmailText(msg: GmailMessage): string {
  const parts = walk(msg.payload);
  const plain = parts.find((p) => p.mimeType === "text/plain" && p.body?.data && !p.filename);
  const html = parts.find((p) => p.mimeType === "text/html" && p.body?.data && !p.filename);
  // HTML first when there is one: lead emails' plain-text parts are often a stub.
  const text = html?.body?.data ? htmlWithLinks(decode(html.body.data)) : plain?.body?.data ? decode(plain.body.data) : msg.snippet ?? "";
  return text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 30_000);
}

function htmlWithLinks(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
      const label = inner.replace(/<[^>]+>/g, "").trim();
      return /^(https?:|mailto:|tel:)/i.test(href) && !label.includes(href) ? `${label} (${href})` : label;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&#8217;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n");
}

// ---- Asking Claude ---------------------------------------------------------------------

export interface Extracted {
  isLead: boolean;
  /** A reminder or nudge about a lead the service sent before, not a new inquiry. */
  isFollowUp: boolean;
  confident: boolean;
  name: string | null;
  email: string | null;
  phone: string | null;
  /** What they asked, in their words where the email has them. */
  message: string | null;
  /** The listing or address they asked about. */
  property: string | null;
  /** buyer | seller | renter | referral | unknown */
  intent: string;
  /** A link to the lead in the source's own site, when the email has one. */
  link: string | null;
  /** One line for Spencer: why this is or isn't a lead, or what's missing. */
  note: string;
}

const EXTRACT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["isLead", "isFollowUp", "confident", "name", "email", "phone", "message", "property", "intent", "link", "note"],
  properties: {
    isLead: { type: "boolean" },
    isFollowUp: { type: "boolean" },
    confident: { type: "boolean" },
    name: { type: ["string", "null"] },
    email: { type: ["string", "null"] },
    phone: { type: ["string", "null"] },
    message: { type: ["string", "null"] },
    property: { type: ["string", "null"] },
    intent: { type: "string", enum: ["buyer", "seller", "renter", "referral", "unknown"] },
    link: { type: ["string", "null"] },
    note: { type: "string" },
  },
} as const;

const SYSTEM = `You read emails that real estate lead services (REW.ca, Realtor.ca, Zillow, ReferralExchange and similar) send to Spencer Rivers, a Calgary REALTOR®, and pull out the lead.

A lead is a specific person who contacted Spencer or was assigned/referred to him: an inquiry about a listing, a request to sell, a showing request, a referral, a "homeseeker" he claimed. Newsletters, invoices, account and billing notices, marketing, review reminders and summaries of many people are not leads.

Some emails are about a lead the service already sent: a reminder that the person is waiting, a request for a progress report, a status update, an "accepted" confirmation. Those are still about a lead (isLead true) but set isFollowUp true. A new inquiry or a newly offered referral is isFollowUp false.

Rules:
- Only report details that appear in the email. Never invent or guess an email address, phone number or name. Spencer's own details (Spencer Rivers, spencer@riversrealestate.ca, his brokerage) are never the lead's.
- The service's own addresses and support numbers (noreply@…, support@…, toll-free help lines) are not the lead's contact details.
- message: what the person wrote or asked, in their words when the email quotes them; otherwise a short plain description of the request. null if there's nothing.
- property: the address or listing they asked about, if any.
- link: the URL in the email that opens this lead or referral on the service's site, if there is one.
- confident: true only when this is clearly a lead AND the name and at least one way to reach them (email or phone) are clearly stated.
- note: one short sentence for Spencer, e.g. "Buyer inquiry on 212-3223 83 Street NW" or "Referral details are only on ReferralExchange's site" or "Monthly invoice, not a lead".`;

const MODEL = process.env.LEAD_INTAKE_MODEL?.trim() || "claude-sonnet-5-5";

export function intakeReadiness(): { ok: boolean; reason?: string } {
  if (process.env.LEAD_INTAKE_FAKE === "1") return { ok: true };
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    return { ok: false, reason: "ANTHROPIC_API_KEY is not set on the server, so lead emails can't be read yet. They're kept under Needs review." };
  }
  return { ok: true };
}

async function extract(source: LeadSource, subject: string, from: string, body: string): Promise<{ data: Extracted; model: string }> {
  if (process.env.LEAD_INTAKE_FAKE === "1") return { data: fakeExtract(body), model: "fake" };
  const client = new Anthropic();
  const msg = await client.messages.create({
    model: MODEL,
    max_tokens: 2000,
    output_config: { format: { type: "json_schema", schema: EXTRACT_SCHEMA as any } },
    system: SYSTEM,
    messages: [
      {
        role: "user",
        content: `Source: ${source.label}\nFrom: ${from}\nSubject: ${subject}\n\n<<<EMAIL\n${body}\nEMAIL>>>`,
      },
    ],
  });
  if (msg.stop_reason === "refusal") throw new Error("Claude declined to read this email");
  const text = msg.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  return { data: JSON.parse(text) as Extracted, model: msg.model || MODEL };
}

/** Local testing without an API key (LEAD_INTAKE_FAKE=1): pulls the first email/phone it sees. */
function fakeExtract(body: string): Extracted {
  const email = addressesIn(body).find((a) => !/noreply|no-reply|support|riversrealestate/.test(a)) ?? null;
  const phone = body.match(/\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/)?.[0] ?? null;
  const name = body.match(/Name:\s*([^\n]+)/i)?.[1]?.trim() ?? null;
  return {
    isLead: !!(email || phone),
    isFollowUp: /reminder|progress report/i.test(body),
    confident: !!(name && (email || phone)),
    name,
    email,
    phone,
    message: body.match(/Message:\s*([^\n]+)/i)?.[1]?.trim() ?? null,
    property: null,
    intent: "unknown",
    link: null,
    note: "Read by the local stand-in, not Claude",
  };
}

// ---- Turning a reading into a lead --------------------------------------------------------

function cleanEmail(v: string | null | undefined): string | null {
  const e = (v ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) return null;
  // The service's own addresses and Spencer's are never the lead's.
  if (sourceForSender(e) || /riversrealestate\.ca$|luxuryhomescalgary\.ca$/.test(e)) return null;
  return e;
}

function cleanPhone(v: string | null | undefined): string | null {
  const digits = (v ?? "").replace(/\D/g, "");
  if (digits.length < 10) return null;
  const ten = digits.slice(-10);
  // Toll-free numbers are the service's help line, not the lead.
  if (/^8(00|33|44|55|66|77|88)/.test(ten)) return null;
  return v!.trim();
}

/** The lead's message as the Enquiries page shows it. */
export function leadMessage(source: LeadSource, x: Pick<Extracted, "message" | "property" | "intent" | "link">): string {
  return [
    x.property ? `About: ${x.property}` : null,
    x.message,
    x.intent && x.intent !== "unknown" ? `(${x.intent} lead via ${source.label})` : `(via ${source.label})`,
    x.link ? `Open on ${source.label}: ${x.link}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** A lead from the same person and source in the last day: the source sending a second email about one inquiry. */
function recentLeadFor(source: string, email: string | null, phone: string | null): number | null {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const rows = sqlite.prepare(`SELECT id, email, phone FROM leads WHERE source = ? AND created_at >= ?`).all(source, since) as Array<{
    id: number;
    email: string;
    phone: string | null;
  }>;
  const p = phone?.replace(/\D/g, "").slice(-10);
  return rows.find((r) => (email && r.email.toLowerCase() === email) || (p && r.phone?.replace(/\D/g, "").slice(-10) === p))?.id ?? null;
}

export interface LeadInput {
  name: string;
  email: string | null;
  phone: string | null;
  message: string;
  /** The address they asked about, as the email gave it; linked to its MLS listing when it matches one. */
  property?: string | null;
}

/** Create the lead (and its contact, with the source as its source). */
export function createLeadFromIntake(source: LeadSource, input: LeadInput): { leadId: number; contactId: string; duplicate: boolean } {
  const email = cleanEmail(input.email);
  const phone = cleanPhone(input.phone) ?? input.phone?.trim() ?? null;
  const dup = recentLeadFor(source.label, email, phone);
  let contactId = findContact(email, phone);
  if (!contactId) {
    // Made here rather than by storage.createLead's hook, so the contact's
    // source reads "REW.ca" and not "Website · REW.ca".
    contactId = createNativeContact({
      name: input.name.trim() || email || phone || "New lead",
      email,
      phone,
      stage: "Lead",
      source: source.label,
      tags: ["email-lead"],
    }).fubId;
  }
  if (dup) return { leadId: dup, contactId, duplicate: true };
  const lead = storage.createLead({
    listingId: findListingByAddress(input.property)?.mlsNumber ?? null,
    name: input.name.trim() || email || phone || "New lead",
    email: email ?? "",
    phone,
    message: input.message,
    source: source.label,
    status: "new",
  });
  return { leadId: lead.id, contactId, duplicate: false };
}

// ---- Processing one email ------------------------------------------------------------------

export interface IntakeRow {
  id: number;
  gmailId: string;
  source: string;
  fromAddr: string | null;
  subject: string | null;
  bodyText: string | null;
  receivedAt: string;
  status: string;
  reason: string | null;
  extracted: Extracted | null;
  leadId: number | null;
  contactFubId: string | null;
  model: string | null;
  createdAt: string;
  updatedAt: string;
}

function rowFrom(r: any): IntakeRow {
  return {
    id: r.id,
    gmailId: r.gmail_id,
    source: r.source,
    fromAddr: r.from_addr,
    subject: r.subject,
    bodyText: r.body_text,
    receivedAt: r.received_at,
    status: r.status,
    reason: r.reason,
    extracted: r.extracted ? JSON.parse(r.extracted) : null,
    leadId: r.lead_id,
    contactFubId: r.contact_fub_id,
    model: r.model,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function getIntake(id: number): IntakeRow | null {
  const r = sqlite.prepare(`SELECT * FROM lead_intake_emails WHERE id = ?`).get(id);
  return r ? rowFrom(r) : null;
}

export function listIntake(limit = 100): IntakeRow[] {
  return (sqlite.prepare(`SELECT * FROM lead_intake_emails ORDER BY received_at DESC LIMIT ?`).all(limit) as any[]).map(rowFrom);
}

export function intakeSeen(gmailId: string): boolean {
  return !!sqlite.prepare(`SELECT 1 FROM lead_intake_emails WHERE gmail_id = ?`).get(gmailId);
}

export function updateIntake(
  id: number,
  patch: Partial<{ status: string; reason: string | null; extracted: Extracted | null; leadId: number | null; contactFubId: string | null; model: string | null }>,
) {
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown) => {
    sets.push(`${col} = ?`);
    vals.push(v);
  };
  if (patch.status !== undefined) set("status", patch.status);
  if (patch.reason !== undefined) set("reason", patch.reason);
  if (patch.extracted !== undefined) set("extracted", patch.extracted ? JSON.stringify(patch.extracted) : null);
  if (patch.leadId !== undefined) set("lead_id", patch.leadId);
  if (patch.contactFubId !== undefined) set("contact_fub_id", patch.contactFubId);
  if (patch.model !== undefined) set("model", patch.model);
  set("updated_at", new Date().toISOString());
  sqlite.prepare(`UPDATE lead_intake_emails SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
}

export interface IncomingLeadEmail {
  gmailId: string;
  from: string;
  subject: string;
  body: string;
  receivedAt: string;
}

/**
 * Record a lead-source email and act on it. `mode: "sample"` reads it but
 * creates nothing — for looking back at older mail that Follow Up Boss
 * already handled.
 */
export async function processLeadEmail(source: LeadSource, email: IncomingLeadEmail, mode: "live" | "sample" = "live"): Promise<IntakeRow> {
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO lead_intake_emails (gmail_id, source, from_addr, subject, body_text, received_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'needs_review', ?, ?)`,
    )
    .run(email.gmailId, source.label, email.from.slice(0, 300), email.subject.slice(0, 500), email.body, email.receivedAt, now, now);
  const id = (sqlite.prepare(`SELECT id FROM lead_intake_emails WHERE gmail_id = ?`).get(email.gmailId) as { id: number }).id;
  await readIntake(id, mode);
  return getIntake(id)!;
}

/** Read (or re-read) a stored email with Claude, then import it, park it or set it aside. */
export async function readIntake(id: number, mode: "live" | "sample" = "live"): Promise<void> {
  const row = getIntake(id);
  if (!row) return;
  const source = LEAD_SOURCES.find((s) => s.label === row.source);
  if (!source) return updateIntake(id, { status: "needs_review", reason: `Unknown source ${row.source}` });
  const ready = intakeReadiness();
  if (!ready.ok) return updateIntake(id, { status: "needs_review", reason: ready.reason ?? null });

  let data: Extracted;
  let model: string;
  try {
    ({ data, model } = await extract(source, row.subject ?? "", row.fromAddr ?? "", row.bodyText ?? ""));
  } catch (e: any) {
    return updateIntake(id, { status: "needs_review", reason: `Couldn't read it: ${String(e?.message ?? e).slice(0, 200)}` });
  }
  data.email = cleanEmail(data.email);
  data.phone = cleanPhone(data.phone);

  if (!data.isLead) return updateIntake(id, { status: "not_a_lead", reason: data.note, extracted: data, model });
  if (mode === "sample") return updateIntake(id, { status: "sample", reason: data.note, extracted: data, model });
  const parked = actOnReading(id, source, data, model);
  if (parked) {
    // Alert now, so a lead the app can't import itself doesn't wait for
    // Follow Up Boss to announce it. Once per email (re-reads don't repeat it).
    await import("./lead-alerts")
      .then((m) => m.alertForReview({ id, source: source.label, name: data.name, email: data.email, phone: data.phone, note: parked }))
      .catch((e) => console.warn("[lead-intake] review alert:", e?.message ?? e));
  }
}

/**
 * Turn a reading that is about a lead into a lead, attach it to the contact
 * it's about, or park it. Anything with an email or a phone number becomes a
 * lead on its own, so the new-lead action plans start without a click: only
 * an email with no way to reach the person waits under Needs review.
 * Returns the review reason when it was parked, null otherwise.
 */
function actOnReading(id: number, source: LeadSource, data: Extracted, model: string | null): string | null {
  const contactId = findContact(data.email, data.phone);
  if (data.isFollowUp && contactId) {
    // A reminder about someone already in contacts: not a new lead.
    updateIntake(id, { status: "follow_up", reason: data.note, extracted: data, contactFubId: contactId, model });
    settleTwins(id);
    return null;
  }
  if (!data.email && !data.phone) {
    // ReferralExchange's "new referral" notice never has the person's details:
    // they come in the acceptance email moments after Spencer accepts it,
    // under the same referral ID. If that one is already in, this is the same lead.
    const twin = takenTwin(id);
    if (twin) {
      updateIntake(id, {
        status: "duplicate",
        reason: `Same referral as ${twin.name}: the details came in a later email`,
        extracted: data,
        leadId: twin.leadId,
        contactFubId: twin.contactFubId,
        model,
      });
      return null;
    }
    // The details are in another email about this referral that was only read,
    // not acted on (an older one read as a sample): use them.
    const detailed = sameReferral(id).find((r) => r.extracted?.isLead && (cleanEmail(r.extracted.email) || cleanPhone(r.extracted.phone)));
    if (detailed) {
      const x = detailed.extracted!;
      return actOnReading(id, source, { ...x, email: cleanEmail(x.email), phone: cleanPhone(x.phone), isFollowUp: true, message: x.message ?? data.message, link: data.link ?? x.link }, model);
    }
    const ref = referralIdOf(id);
    const reason = ref
      ? `No contact details yet. ReferralExchange sends them when you accept referral ${ref}; this clears itself once that email arrives.`
      : `No email or phone in the email. ${data.note}`.trim();
    updateIntake(id, { status: "needs_review", reason, extracted: data, model });
    return reason;
  }
  // A reminder about someone who isn't in contacts yet is still a lead: the
  // service is telling Spencer they're waiting, and the app never took them in.
  const made = createLeadFromIntake(source, {
    name: data.name ?? "",
    email: data.email,
    phone: data.phone,
    message: leadMessage(source, data),
    property: data.property,
  });
  updateIntake(id, {
    status: made.duplicate ? "duplicate" : "imported",
    reason: made.duplicate ? `Same person as lead #${made.leadId} from earlier today` : data.note,
    extracted: data,
    leadId: made.leadId,
    contactFubId: made.contactId,
    model,
  });
  if (!made.duplicate) console.log(`[lead-intake] new ${source.label} lead #${made.leadId}`);
  settleTwins(id);
  return null;
}

// ---- Emails about the same referral --------------------------------------------------------

/** The source's own ID for the referral ("Referral ID# 13951642"), from the stored email. */
export function referralIdIn(text: string | null | undefined): string | null {
  return (text ?? "").match(/Referral\s+ID\s*#?\s*:?\s*(\d{5,})/i)?.[1] ?? null;
}

function referralIdOf(id: number): string | null {
  const r = sqlite.prepare(`SELECT body_text, subject FROM lead_intake_emails WHERE id = ?`).get(id) as { body_text: string | null; subject: string | null } | undefined;
  return referralIdIn(r?.body_text) ?? referralIdIn(r?.subject);
}

/** Other emails from the same source about the same referral ID. */
function sameReferral(id: number): IntakeRow[] {
  const ref = referralIdOf(id);
  const row = getIntake(id);
  if (!ref || !row) return [];
  return (
    sqlite
      .prepare(`SELECT * FROM lead_intake_emails WHERE id != ? AND source = ? AND (body_text LIKE ? OR subject LIKE ?)`)
      .all(id, row.source, `%${ref}%`, `%${ref}%`) as any[]
  )
    .map(rowFrom)
    .filter((r) => referralIdIn(r.bodyText) === ref || referralIdIn(r.subject) === ref);
}

/** An email about the same referral that already became (or was attached to) a contact. */
function takenTwin(id: number): { name: string; leadId: number | null; contactFubId: string } | null {
  const t = sameReferral(id).find((r) => r.contactFubId && ["imported", "duplicate", "follow_up"].includes(r.status));
  if (!t) return null;
  return { name: t.extracted?.name || "a later email", leadId: t.leadId, contactFubId: t.contactFubId! };
}

/** This email made or found the contact: clear details-less emails about the same referral from Needs review. */
function settleTwins(id: number) {
  const row = getIntake(id);
  if (!row?.contactFubId) return;
  for (const t of sameReferral(id)) {
    if (t.status !== "needs_review" || t.leadId) continue;
    if (t.extracted?.email || t.extracted?.phone) continue;
    updateIntake(t.id, {
      status: "duplicate",
      reason: `Same referral as ${row.extracted?.name || "a later email"}: the details came in a later email`,
      leadId: row.leadId,
      contactFubId: row.contactFubId,
    });
  }
}

/**
 * Leads parked under Needs review before they were imported on their own
 * (reminders about people not in contacts, readings Claude wasn't sure of)
 * that do have an email or phone: import them now, oldest first, so a second
 * reminder about the same person attaches to the first. Uses what was already
 * read; nothing is sent to Claude. These are a backlog, so no new-lead
 * action plans start for them, and no texts or pushes go out (Spencer was
 * told about each one when it was parked).
 */
export function importParkedLeads(): { imported: number; attached: number } {
  const rows = (
    sqlite.prepare(`SELECT * FROM lead_intake_emails WHERE status = 'needs_review' AND extracted IS NOT NULL AND lead_id IS NULL ORDER BY received_at ASC`).all() as any[]
  ).map(rowFrom);
  let imported = 0;
  let attached = 0;
  for (const row of rows) {
    const data = row.extracted!;
    const source = LEAD_SOURCES.find((s) => s.label === row.source);
    if (!source || !data.isLead) continue;
    data.email = cleanEmail(data.email);
    data.phone = cleanPhone(data.phone);
    try {
      asBackfill(() => actOnReading(row.id, source, data, row.model));
    } catch (e: any) {
      console.warn("[lead-intake] couldn't import parked email", row.id, e?.message ?? e);
      continue;
    }
    const after = getIntake(row.id)!;
    if (after.status === "needs_review") continue;
    if (after.status === "imported" || after.status === "duplicate") imported++;
    else if (after.status === "follow_up") attached++;
  }
  if (imported || attached) console.log(`[lead-intake] imported ${imported} parked lead email(s), attached ${attached} reminder(s)`);
  return { imported, attached };
}
