import { test } from "node:test";
import assert from "node:assert/strict";
import { emailTarget, replySubjectOf } from "../server/email-threading";

const last = { threadId: "t1", messageIdHeader: "<m1@mail>", subject: "Showing: 1216 Varsity Estates Dr NW" };

test("a reply takes Re: of the last subject and threads onto it", () => {
  assert.equal(replySubjectOf(last), "Re: Showing: 1216 Varsity Estates Dr NW");
  assert.equal(replySubjectOf({ ...last, subject: "RE: Hi" }), "RE: Hi");
  assert.equal(replySubjectOf(null), null);
  assert.deepEqual(emailTarget(last, "", "reply"), {
    subject: "Re: Showing: 1216 Varsity Estates Dr NW",
    threadId: "t1",
    inReplyTo: "<m1@mail>",
  });
  assert.equal(emailTarget(last, "re: showing: 1216 varsity estates dr nw", "reply").threadId, "t1");
});

test("a reply with a changed subject doesn't thread", () => {
  const t = emailTarget(last, "Something else", "reply");
  assert.equal(t.subject, "Something else");
  assert.equal(t.threadId, undefined);
  assert.equal(t.inReplyTo, undefined);
});

test("a new email keeps its own subject and never threads, even on the same subject", () => {
  assert.deepEqual(emailTarget(last, "  New listings for you  ", "new"), { subject: "New listings for you" });
  const same = emailTarget(last, "Re: Showing: 1216 Varsity Estates Dr NW", "new");
  assert.equal(same.threadId, undefined);
  assert.equal(same.inReplyTo, undefined);
  // No subject typed: no fallback to the old one, so the route refuses it.
  assert.equal(emailTarget(last, "", "new").subject, "");
});

test("with no earlier email there's nothing to thread onto", () => {
  assert.deepEqual(emailTarget(null, "Hello", "reply"), { subject: "Hello", threadId: undefined, inReplyTo: undefined });
});
