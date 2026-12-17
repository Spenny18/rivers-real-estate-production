import { test } from "node:test";
import assert from "node:assert/strict";
import { clearContactPhotoCache, contactPhoto, gravatarHash, gravatarUrl, normalizeEmail } from "../server/contact-photo";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

function fakeFetch(responses: Record<string, () => Response>) {
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(url);
    const hash = new URL(url).pathname.split("/").pop()!;
    const make = responses[hash];
    if (!make) throw new Error("network down");
    return make();
  }) as unknown as typeof fetch;
  return { impl, calls };
}

test("normalizeEmail keeps one plausible address, lower-cased", () => {
  assert.equal(normalizeEmail("  Ralph.M@Example.com "), "ralph.m@example.com");
  assert.equal(normalizeEmail(""), null);
  assert.equal(normalizeEmail(null), null);
  assert.equal(normalizeEmail("not an email"), null);
  assert.equal(normalizeEmail("a@b.com, c@d.com"), null);
});

test("gravatar hash is SHA-256 of the trimmed lower-cased address", () => {
  // Gravatar's documented example.
  assert.equal(gravatarHash(" MyEmailAddress@example.com "), "84059b07d4be67b806386c0aad8070a23f18836bbaae342275dc0a83414c32ee");
  assert.match(gravatarUrl("a@b.co"), /^https:\/\/gravatar\.com\/avatar\/[0-9a-f]{64}\?s=160&d=404$/);
});

test("returns the picture when there is one, and caches it", async () => {
  clearContactPhotoCache();
  const h = gravatarHash("has@photo.com");
  const f = fakeFetch({ [h]: () => new Response(PNG, { status: 200, headers: { "content-type": "image/png" } }) });
  const p = await contactPhoto("Has@Photo.com", { fetchImpl: f.impl, now: 1000 });
  assert.equal(p?.contentType, "image/png");
  assert.deepEqual(p?.body, PNG);
  await contactPhoto("has@photo.com", { fetchImpl: f.impl, now: 2000 });
  assert.equal(f.calls.length, 1);
});

test("no picture → null, and that answer is cached for a day", async () => {
  clearContactPhotoCache();
  const h = gravatarHash("none@x.com");
  const f = fakeFetch({ [h]: () => new Response(null, { status: 404 }) });
  assert.equal(await contactPhoto("none@x.com", { fetchImpl: f.impl, now: 0 }), null);
  assert.equal(await contactPhoto("none@x.com", { fetchImpl: f.impl, now: 60_000 }), null);
  assert.equal(f.calls.length, 1);
  await contactPhoto("none@x.com", { fetchImpl: f.impl, now: 25 * 3600_000 });
  assert.equal(f.calls.length, 2);
});

test("a failed lookup isn't cached, and bad input never fetches", async () => {
  clearContactPhotoCache();
  const f = fakeFetch({});
  assert.equal(await contactPhoto("down@x.com", { fetchImpl: f.impl, now: 0 }), null);
  assert.equal(await contactPhoto("down@x.com", { fetchImpl: f.impl, now: 1 }), null);
  assert.equal(f.calls.length, 2);
  assert.equal(await contactPhoto("nope", { fetchImpl: f.impl }), null);
  assert.equal(f.calls.length, 2);
});

test("a non-image answer is treated as no picture", async () => {
  clearContactPhotoCache();
  const h = gravatarHash("html@x.com");
  const f = fakeFetch({ [h]: () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }) });
  assert.equal(await contactPhoto("html@x.com", { fetchImpl: f.impl }), null);
});
