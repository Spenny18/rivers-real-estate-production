import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A throwaway database and the offline stand-in for Claude, before anything opens storage.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lead-intake-"));
process.env.DB_PATH = path.join(dir, "test.db");
process.env.LEAD_INTAKE_FAKE = "1";

const intake = await import("../server/lead-intake");
await import("../server/contacts");
const storageMod = await import("../server/storage");
const { storage } = storageMod;

const b64 = (s: string) => Buffer.from(s).toString("base64url");

test("sources are recognised by sender domain, including subdomains", () => {
  assert.equal(intake.sourceForSender("Real Estate Works <noreply@rew.ca>")?.label, "REW.ca");
  assert.equal(intake.sourceForSender("support@em8244.referralexchange.com")?.label, "ReferralExchange");
  assert.equal(intake.sourceForSender("Pat <pat@gmail.com>"), null);
  // A lookalike domain is not the source.
  assert.equal(intake.sourceForSender("x@notrew.ca"), null);
});

test("email text keeps link addresses and isn't cut at From:/Date: lines", () => {
  const html = `<p>From: Jane Buyer</p><p>Date: Oct 13</p><a href="https://www.referralexchange.com/r/13900295">Click Here to View Referral</a>`;
  const text = intake.leadEmailText({ id: "x", payload: { mimeType: "text/html", body: { data: b64(html) } } });
  assert.match(text, /From: Jane Buyer/);
  assert.match(text, /Date: Oct 13/);
  assert.match(text, /Click Here to View Referral \(https:\/\/www\.referralexchange\.com\/r\/13900295\)/);
});

test("a clear lead becomes a lead and a contact with the source's name", async () => {
  const source = intake.sourceForSender("noreply@rew.ca")!;
  const row = await intake.processLeadEmail(source, {
    gmailId: "g1",
    from: "noreply@rew.ca",
    subject: "New homeseeker",
    body: "Name: Jane Buyer\nEmail: jane@example.com\nPhone: (403) 555-0101\nMessage: Can I see it Saturday?",
    receivedAt: new Date().toISOString(),
  });
  assert.equal(row.status, "imported");
  const lead = storage.getLead(row.leadId!)!;
  assert.equal(lead.source, "REW.ca");
  assert.equal(lead.email, "jane@example.com");
  const contact = storage.getCrmContact(row.contactFubId!)!;
  assert.equal(contact.source, "REW.ca");
});

test("the same person from the same source within a day is not a second lead", async () => {
  const source = intake.sourceForSender("noreply@rew.ca")!;
  const row = await intake.processLeadEmail(source, {
    gmailId: "g2",
    from: "noreply@rew.ca",
    subject: "Claimed homeseeker",
    body: "Name: Jane Buyer\nEmail: jane@example.com",
    receivedAt: new Date().toISOString(),
  });
  assert.equal(row.status, "duplicate");
});

test("an email with no way to reach the person waits for review, and creates nothing", async () => {
  const before = storage.listLeads().length;
  const source = intake.sourceForSender("support@referralexchange.com")!;
  const row = await intake.processLeadEmail(source, {
    gmailId: "g3",
    from: "support@referralexchange.com",
    subject: "New Buyer Referral in Calgary from ReferralExchange",
    body: "Hi Spencer, a new Buyer referral is available. Call 888-881-7520. support@referralexchange.com",
    receivedAt: new Date().toISOString(),
  });
  assert.notEqual(row.status, "imported");
  assert.equal(row.leadId, null);
  assert.equal(storage.listLeads().length, before);
});

test("older mail read as a sample creates no lead", async () => {
  const before = storage.listLeads().length;
  const source = intake.sourceForSender("noreply@zillow.com")!;
  const row = await intake.processLeadEmail(
    source,
    { gmailId: "g4", from: "noreply@zillow.com", subject: "Lead", body: "Name: Sam Seller\nEmail: sam@example.com", receivedAt: new Date().toISOString() },
    "sample",
  );
  assert.equal(row.status, "sample");
  assert.equal(storage.listLeads().length, before);
});

test("a lead with only a phone number is still a lead", () => {
  const source = intake.sourceForSender("noreply@rew.ca")!;
  const made = intake.createLeadFromIntake(source, { name: "Phone Only", email: null, phone: "(587) 555-0199", message: "" });
  assert.equal(made.duplicate, false);
  assert.equal(storage.getLead(made.leadId)!.phone, "(587) 555-0199");
});

test("a reminder about someone already in contacts is attached to them, not a new lead", async () => {
  const before = storage.listLeads().length;
  const source = intake.sourceForSender("support@referralexchange.com")!;
  const row = await intake.processLeadEmail(source, {
    gmailId: "g5",
    from: "support@referralexchange.com",
    subject: "Progress report reminder",
    body: "Progress report reminder for your referral.\nName: Jane Buyer\nEmail: jane@example.com",
    receivedAt: new Date().toISOString(),
  });
  assert.equal(row.status, "follow_up");
  assert.ok(row.contactFubId);
  assert.equal(storage.listLeads().length, before);
});

test("a reminder about someone not in contacts becomes a lead, and a second one attaches to it", async () => {
  const before = storage.listLeads().length;
  const source = intake.sourceForSender("noreply@yelp.com")!;
  const row = await intake.processLeadEmail(source, {
    gmailId: "g6",
    from: "noreply@yelp.com",
    subject: "Reminder: Abid is waiting",
    body: "Reminder: a customer is waiting.\nName: Abid\nPhone: (403) 555-0142",
    receivedAt: new Date().toISOString(),
  });
  assert.equal(row.status, "imported");
  assert.ok(row.leadId);
  assert.equal(storage.listLeads().length, before + 1);
  const again = await intake.processLeadEmail(source, {
    gmailId: "g7",
    from: "noreply@yelp.com",
    subject: "Reminder: Abid is still waiting",
    body: "Reminder: a customer is waiting.\nName: Abid\nPhone: (403) 555-0142",
    receivedAt: new Date().toISOString(),
  });
  assert.equal(again.status, "follow_up");
  assert.equal(again.contactFubId, row.contactFubId);
  assert.equal(storage.listLeads().length, before + 1);
});

test("a lead Claude wasn't sure of still becomes a lead when it has an email", async () => {
  const source = intake.sourceForSender("noreply@rew.ca")!;
  // No "Name:" line, so the stand-in reads it as not confident.
  const row = await intake.processLeadEmail(source, {
    gmailId: "g8",
    from: "noreply@rew.ca",
    subject: "New inquiry",
    body: "Someone asked about a listing. Reply to sam.unsure@example.com",
    receivedAt: new Date().toISOString(),
  });
  assert.equal(row.status, "imported");
  assert.equal(storage.getLead(row.leadId!)!.email, "sam.unsure@example.com");
});

test("parked emails with an email or phone are imported, oldest first, without starting action plans; ones with neither stay", async () => {
  const { sqlite } = storageMod;
  const plans = await import("../server/automations");
  const plan = plans.createAutomation({ name: "New lead", trigger: { type: "new_lead" } as any });
  plans.updateAutomation(plan.id, { mode: "review" });
  const runs = () => (sqlite.prepare(`SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ?`).get(plan.id) as any).n;
  const now = Date.now();
  const park = (gmailId: string, ago: number, extracted: object) =>
    sqlite
      .prepare(
        `INSERT INTO lead_intake_emails (gmail_id, source, from_addr, subject, body_text, received_at, status, reason, extracted, model, created_at, updated_at)
         VALUES (?, 'ReferralExchange', 'support@referralexchange.com', 'Progress report', '', ?, 'needs_review', 'parked', ?, 'fake', ?, ?)`,
      )
      .run(gmailId, new Date(now - ago).toISOString(), JSON.stringify(extracted), new Date().toISOString(), new Date().toISOString());
  const base = { isLead: true, isFollowUp: true, confident: true, message: "Buyer referral in Airdrie", property: null, intent: "buyer", link: null, note: "Progress report reminder" };
  park("p-new", 1 * 86400_000, { ...base, name: "Sienna P", email: "sienna.p@example.com", phone: null });
  park("p-old", 3 * 86400_000, { ...base, name: "Sienna P", email: "sienna.p@example.com", phone: null });
  park("p-none", 2 * 86400_000, { ...base, name: "Nobody", email: null, phone: null });
  const before = storage.listLeads().length;
  const r = intake.importParkedLeads();
  assert.deepEqual(r, { imported: 1, attached: 1 });
  assert.equal(storage.listLeads().length, before + 1);
  const status = (g: string) => (sqlite.prepare(`SELECT status FROM lead_intake_emails WHERE gmail_id = ?`).get(g) as any).status;
  assert.equal(status("p-old"), "imported");
  assert.equal(status("p-new"), "follow_up");
  assert.equal(status("p-none"), "needs_review");
  // The backlog gets contacts, but no plan starts for it.
  assert.equal(runs(), 0);
  // Running it again does nothing.
  assert.deepEqual(intake.importParkedLeads(), { imported: 0, attached: 0 });

  // A new lead email afterwards still starts the plan.
  const row = await intake.processLeadEmail(intake.sourceForSender("noreply@rew.ca")!, {
    gmailId: "g9",
    from: "noreply@rew.ca",
    subject: "New homeseeker",
    body: "Name: Fresh Lead\nEmail: fresh@example.com",
    receivedAt: new Date().toISOString(),
  });
  assert.equal(row.status, "imported");
  assert.equal(runs(), 1);
});

test("a referral notice with no details is settled by the acceptance email with the same referral ID, in either order", async () => {
  const source = intake.sourceForSender("support@referralexchange.com")!;
  const notice = (g: string, ref: string) =>
    intake.processLeadEmail(source, {
      gmailId: g,
      from: "support@referralexchange.com",
      subject: "New Buyer Referral in Airdrie from ReferralExchange",
      body: `Hi Spencer, a new Buyer referral is available. Call 888-881-7520.\n(ref: Referral ID# ${ref})`,
      receivedAt: new Date().toISOString(),
    });
  const accepted = (g: string, ref: string, name: string, email: string) =>
    intake.processLeadEmail(source, {
      gmailId: g,
      from: "referralconfirmation@referralexchange.com",
      subject: `ReferralExchange Referral Agreement Acceptance Confirmation - ${name} - 30%`,
      body: `Thank you for accepting this referral.\nName: ${name}\nEmail: ${email}\n(ref: Referral ID# ${ref})`,
      receivedAt: new Date().toISOString(),
    });

  // Notice first: it waits, saying why, then clears when the acceptance arrives.
  const n1 = await notice("r1", "13951501");
  assert.equal(n1.status, "needs_review");
  assert.match(n1.reason!, /accept referral 13951501/);
  const a1 = await accepted("r2", "13951501", "Sienna P", "sienna.ref@example.com");
  assert.equal(a1.status, "imported");
  const n1After = intake.getIntake(n1.id)!;
  assert.equal(n1After.status, "duplicate");
  assert.equal(n1After.leadId, a1.leadId);

  // Acceptance first: the notice is settled straight away.
  const a2 = await accepted("r3", "13951777", "Ali A", "ali.ref@example.com");
  const n2 = await notice("r4", "13951777");
  assert.equal(n2.status, "duplicate");
  assert.equal(n2.contactFubId, a2.contactFubId);

  // A notice for a referral never accepted keeps waiting.
  const n3 = await notice("r5", "13951642");
  assert.equal(n3.status, "needs_review");
  assert.equal(intake.referralIdIn("(ref: Referral ID# 13951642)"), "13951642");
});
