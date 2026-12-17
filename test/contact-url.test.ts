import { test } from "node:test";
import assert from "node:assert/strict";
import { contactIdFromSearch, searchWithContact } from "../shared/contact-url";

test("reads the open contact from the address, with or without the ?", () => {
  assert.equal(contactIdFromSearch("?contact=123"), "123");
  assert.equal(contactIdFromSearch("contact=app-abc&tab=tasks"), "app-abc");
  assert.equal(contactIdFromSearch("?contact=a%2Fb"), "a/b");
});

test("no contact, or a blank one, means the list is showing", () => {
  assert.equal(contactIdFromSearch(""), null);
  assert.equal(contactIdFromSearch("?tab=tasks"), null);
  assert.equal(contactIdFromSearch("?contact="), null);
  assert.equal(contactIdFromSearch("?contact=%20"), null);
});

test("opening a contact keeps the other parameters", () => {
  assert.equal(searchWithContact("", "42"), "?contact=42");
  assert.equal(searchWithContact("?tab=tasks", "42"), "?tab=tasks&contact=42");
  assert.equal(searchWithContact("?contact=1", "2"), "?contact=2");
  assert.equal(contactIdFromSearch(searchWithContact("", "a/b c")), "a/b c");
});

test("closing removes only the contact", () => {
  assert.equal(searchWithContact("?contact=42", null), "");
  assert.equal(searchWithContact("?tab=tasks&contact=42", null), "?tab=tasks");
});
