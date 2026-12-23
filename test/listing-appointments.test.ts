import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import express from "express";

const dir = mkdtempSync(join(tmpdir(), "listing-appointments-"));
process.env.DB_PATH = join(dir, "test.db");
process.env.RESEND_API_KEY = "test";
process.env.RESEND_FROM_EMAIL = "agent@example.test";
process.env.SPENCER_NOTIFY_EMAIL = "";
process.env.PUBLIC_ORIGIN = "https://example.test";
const { storage, sqlite } = await import("../server/storage");
const { registerShowingRoutes } = await import("../server/showing-routes");
const { untrack } = await import("../server/email-log");
const { buildReminderText } = await import("../server/showing-reminders");
const app = express();
app.use(express.json());
registerShowingRoutes(app, {
  requireAuth: (req, res, next) => {
    Object.assign(req, { authUserId: 1 });
    next();
  },
});
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
if (!address || typeof address === "string") throw Error();
const localFetch = globalThis.fetch;
const sent: any[] = [];
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), "https://api.resend.com/emails");
  sent.push(JSON.parse(String(init?.body)));
  return Response.json({ id: "fake-" + sent.length });
};
after(() => {
  globalThis.fetch = localFetch;
  server.close();
  sqlite.close();
  rmSync(dir, { recursive: true, force: true });
});
const request = (data: object, path = "") =>
  localFetch(
    "http://127.0.0.1:" + address.port + "/api/admin/showings" + path,
    {
      method: path ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    },
  );
const lead = storage.createLead({
  name: "Test Owner",
  email: "owner@example.test",
  message: "Listing enquiry",
});
const visit = {
  kind: "listing",
  placeId: "ChIJ_example-123",
  address: "123 Test Street SW, Calgary, AB, Canada",
  leadId: lead.id,
  startsAt: "2030-01-10T20:00:00.000Z",
};

test("seller appointment needs a selected place and cannot use an MLS number", async () => {
  for (const patch of [
    { placeId: "" },
    { address: "" },
    { mlsNumber: "A1000000" },
    { leadId: 999999 },
  ])
    assert.equal((await request({ ...visit, ...patch })).status, 400);
  assert.equal(storage.listTours().length, 0);
});

test("lead's off-market appointment uses the selected address throughout invite, reminder, reschedule and cancellation", async () => {
  const response = await request(visit);
  assert.equal(response.status, 201);
  const { showing } = await response.json();
  assert.equal(showing.leadId, lead.id);
  assert.equal(showing.listing.source, "google");
  assert.equal(showing.listing.address, visit.address);
  assert.equal(showing.listing.mlsNumber, null);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to[0], lead.email);
  assert.match(sent[0].subject, /Listing appointment at 123 Test/);
  assert.match(untrack(sent[0].html), /query_place_id=ChIJ_example-123/);
  assert.doesNotMatch(sent[0].html, /View the listing|MLS®|showing/i);
  const calendar = Buffer.from(sent[0].attachments[0].content, "base64")
    .toString()
    .replace(/\r\n /g, "");
  assert.match(calendar, /SUMMARY:Listing appointment: 123 Test/);
  assert.match(calendar, /LOCATION:123 Test Street/);
  assert.match(
    buildReminderText(storage.getTour(showing.id)!),
    /listing appointment .*123 Test Street/,
  );
  await request({ durationMinutes: 90 }, "/" + showing.id);
  assert.match(sent[1].subject, /Updated: listing appointment/);
  await request({ status: "cancelled" }, "/" + showing.id);
  assert.match(sent[2].subject, /Cancelled: listing appointment/);
});

test("existing MLS showing requests still require a real listing", async () => {
  const body = {
    mlsNumber: "A1000011",
    leadId: lead.id,
    notifyClient: false,
    startsAt: visit.startsAt,
  };
  assert.equal((await request(body)).status, 404);
  storage.upsertMlsListing({
    id: body.mlsNumber,
    mlsNumber: body.mlsNumber,
    status: "Active",
    fullAddress: "77 Home Road",
    listPrice: 600000,
    syncedAt: visit.startsAt,
    createdAt: visit.startsAt,
  } as any);
  const res = await request(body);
  assert.equal(res.status, 201);
  assert.equal((await res.json()).showing.listing.source, "mls");
});
