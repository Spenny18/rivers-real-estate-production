// What a contact's screen (inbox side panel, CRM drawer) reads and does:
// their action plans and starting one, and their own deals and showings.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contact-actions-"));
process.env.DB_PATH = path.join(dir, "test.db");
process.env.DOCUMENTS_ROOT = path.join(dir, "documents");

const express = (await import("express")).default;
const contacts = await import("../server/contacts");
const { storage } = await import("../server/storage");
const { createAutomation, updateAutomation } = await import("../server/automations");
const { registerAutomationRoutes } = await import("../server/automation-routes");
const { registerDealRoutes } = await import("../server/deal-routes");
const { registerShowingRoutes } = await import("../server/showing-routes");

const pass = (req: any, _res: any, next: any) => {
  req.authUserId = 1;
  next();
};
const app = express();
app.use(express.json());
registerAutomationRoutes(app, { requireAuth: pass });
registerDealRoutes(app, { requireAuth: pass, rateLimit: () => pass });
registerShowingRoutes(app, { requireAuth: pass });
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => server.close());

const call = async (method: string, url: string, body?: unknown) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json()) as any };
};

const sam = contacts.createNativeContact({ name: "Sam Lee", email: "sam@example.com", stage: "Lead" }).fubId;
const pat = contacts.createNativeContact({ name: "Pat Kim", email: "pat@example.com", stage: "Lead" }).fubId;

test("a contact's action plans: only plans that are on can be started, and starting one shows it running", async () => {
  const on = createAutomation({ name: "Buyer nurture", steps: [{ id: "s1", type: "wait", amount: 2, unit: "days" }, { id: "s2", type: "add_tag", tag: "nurtured" }] });
  updateAutomation(on.id, { mode: "auto" });
  createAutomation({ name: "Draft plan", steps: [] }); // off

  let r = await call("GET", `/api/admin/crm/contacts/${sam}/automations`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.runs, []);
  assert.deepEqual(r.json.plans.map((p: any) => [p.name, p.running]), [["Buyer nurture", false]]);

  assert.equal((await call("POST", `/api/admin/automations/${on.id}/enroll`, { contactFubId: sam })).status, 200);
  r = await call("GET", `/api/admin/crm/contacts/${sam}/automations`);
  assert.equal(r.json.runs.length, 1);
  assert.equal(r.json.runs[0].automationName, "Buyer nurture");
  assert.equal(r.json.runs[0].status, "active");
  assert.equal(r.json.plans[0].running, true);
  // Starting it again is refused.
  assert.equal((await call("POST", `/api/admin/automations/${on.id}/enroll`, { contactFubId: sam })).status, 409);
  // Someone else's screen is unaffected.
  assert.deepEqual((await call("GET", `/api/admin/crm/contacts/${pat}/automations`)).json.runs, []);
  assert.equal((await call("GET", `/api/admin/crm/contacts/nobody/automations`)).status, 404);
});

test("a deal made from a contact's screen is linked to them and listed for them only", async () => {
  const made = await call("POST", "/api/admin/deals", { title: "Lee purchase — 1 Test St SW", kind: "purchase", crmContactFubId: sam });
  assert.equal(made.status, 201);
  assert.equal(made.json.crmContactFubId, sam);
  await call("POST", "/api/admin/deals", { title: "Someone else's", kind: "listing" });

  const mine = await call("GET", `/api/admin/deals?contact=${sam}`);
  assert.deepEqual(mine.json.map((d: any) => d.title), ["Lee purchase — 1 Test St SW"]);
  assert.equal((await call("GET", `/api/admin/deals?contact=${pat}`)).json.length, 0);
  assert.equal((await call("GET", "/api/admin/deals")).json.length, 2);
  assert.equal((await call("GET", `/api/admin/deals?contact=${sam}&status=closed`)).json.length, 0);
});

test("a contact's showings are listed for them only", async () => {
  const at = new Date(Date.now() + 86_400_000).toISOString();
  storage.createTour({ listingId: "A1234567", leadId: null, scheduledFor: at, status: "confirmed", contactFubId: sam, clientName: "Sam Lee" } as any);
  storage.createTour({ listingId: "A7654321", leadId: null, scheduledFor: at, status: "confirmed", contactFubId: pat, clientName: "Pat Kim" } as any);
  const mine = await call("GET", `/api/admin/showings?contact=${sam}`);
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.json.map((s: any) => s.contactFubId), [sam]);
  assert.equal((await call("GET", "/api/admin/showings")).json.length, 2);
});
