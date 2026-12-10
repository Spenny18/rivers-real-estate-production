import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contact-edits-"));
process.env.DB_PATH = path.join(dir, "test.db");

const { storage } = await import("../server/storage");
const { editContact, contactEditState } = await import("../server/contact-edits");
const { createNativeContact } = await import("../server/contacts");

const now = "2026-11-03T00:00:00.000Z";
function fubRow(over: Record<string, any> = {}) {
  return {
    fubId: "4242",
    name: "Jane Doe",
    firstName: "Jane",
    lastName: "Doe",
    email: "jane@old.test",
    phone: "403 555 0100",
    stage: "Lead",
    source: "Zillow",
    assignedTo: "Spencer Rivers",
    tags: JSON.stringify(["buyer"]),
    fubCreatedAt: now,
    fubUpdatedAt: now,
    lastActivityAt: now,
    raw: JSON.stringify({
      id: 4242,
      emails: [
        { value: "jane@old.test", type: "home", isPrimary: 1 },
        { value: "jane@work.test", type: "work", isPrimary: 0 },
      ],
      phones: [{ value: "403 555 0100", type: "mobile", isPrimary: 1 }],
    }),
    syncedAt: now,
    ...over,
  };
}

test("a contact imported from Follow Up Boss can be edited, and only changed fields are kept", () => {
  storage.upsertCrmContacts([fubRow()]);
  // The form sends every field; only stage and tags differ.
  const r = editContact("4242", { name: "Jane Doe", email: "jane@old.test", phone: "403 555 0100", stage: "Hot Prospect", source: "Zillow", tags: ["buyer", "altadore"] });
  assert.deepEqual(r?.changed.sort(), ["stage", "tags"]);
  const c = storage.getCrmContact("4242")!;
  assert.equal(c.stage, "Hot Prospect");
  assert.deepEqual(JSON.parse(c.tags as any), ["buyer", "altadore"]);
  assert.deepEqual(contactEditState("4242").editedFields.sort(), ["stage", "tags"]);
  // Saving the same values again changes nothing.
  assert.deepEqual(editContact("4242", { stage: "Hot Prospect" })?.changed, []);
});

test("contacts added in the app are still edited in place", () => {
  const n = createNativeContact({ name: "New Lead", email: "new@lead.test" });
  const r = editContact(n.fubId, { stage: "Nurture", phone: "587 555 0123" });
  assert.deepEqual(r?.changed.sort(), ["phone", "stage"]);
  assert.equal(storage.getCrmContact(n.fubId)!.stage, "Nurture");
  assert.deepEqual(contactEditState(n.fubId).editedFields, []);
});

test("an unknown contact is reported as missing", () => {
  assert.equal(editContact("nope", { stage: "Lead" }), null);
});

test("an imported contact can be renamed, keeping first and last name", () => {
  editContact("4242", { name: "Jane Smith-Doe" });
  const c = storage.getCrmContact("4242")!;
  assert.equal(c.name, "Jane Smith-Doe");
  assert.equal(c.firstName, "Jane");
  assert.equal(c.lastName, "Smith-Doe");
});

test("nothing is sent anywhere when a contact is edited", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response("{}", { status: 200 });
  }) as any;
  try {
    editContact("4242", { source: "Referral" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls, 0);
    assert.equal(storage.getCrmContact("4242")!.source, "Referral");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a new enquiry from an imported contact joins that contact and fills in a missing phone", async () => {
  storage.upsertCrmContacts([fubRow({ fubId: "5151", email: "sam@imported.test", phone: null, name: "Sam Imported", raw: "{}" })]);
  storage.createLead({ name: "Sam I.", email: "Sam@Imported.test", phone: "403 555 0142", message: "Still looking", source: "Website" } as any);
  await new Promise((r) => setTimeout(r, 20));
  const c = storage.getCrmContact("5151")!;
  assert.equal(c.phone, "403 555 0142");
  assert.equal(c.name, "Sam Imported"); // a name already there is kept
  assert.equal(storage.listCrmContacts({ q: "sam@imported.test", limit: 10 }).length, 1);
});
