// The pages every client email links to (server/email-prefs.ts):
//
//   GET  /email/unsubscribe?t=&c=   "Stop sending you property alerts?" — asks, changes nothing
//   POST /email/unsubscribe?t=&c=   does it; also the target of mail apps' one-click unsubscribe
//   GET  /email/preferences?t=      every kind of email, each on or off
//   POST /email/preferences?t=      saves the form
//
// And for the admin, the same switches on a contact:
//
//   GET  /api/admin/email-prefs?email=
//   PUT  /api/admin/email-prefs     { email, category, subscribed }
//
// A GET never changes anything: link scanners in mail systems open every link
// in an email, and an unsubscribe that fired on GET would quietly unsubscribe
// people who never asked to be.

import type { Express, Request, Response, NextFunction } from "express";
import { z } from "zod";
import { page } from "./newsletter-routes";
import {
  EMAIL_CATEGORIES,
  categoryLabel,
  emailForToken,
  isEmailCategory,
  preferencesFor,
  setSubscribed,
  type EmailCategory,
} from "./email-prefs";
import { AGENT } from "./brand";

type Middleware = (req: Request, res: Response, next: NextFunction) => void;
type RateLimit = (opts: { windowMs: number; max: number; key: string }) => Middleware;

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const NOT_RECOGNISED = () =>
  page(
    "Link not recognised",
    `<h1>Link not recognised</h1><p>This link isn't one I sent. To change which emails you get from me, email <a href="mailto:${esc(AGENT.email)}">${esc(AGENT.email)}</a> and I'll take care of it myself.</p>`,
  );

function prefsLink(token: string): string {
  return `/email/preferences?t=${encodeURIComponent(token)}`;
}

function preferencesPage(email: string, token: string, saved: boolean): string {
  const prefs = preferencesFor(email);
  const rows = prefs
    .map((p) => {
      const disabled = !!p.blocked;
      return (
        `<label style="display:flex;gap:12px;align-items:flex-start;text-align:left;padding:14px 0;border-top:1px solid #EEE;cursor:${disabled ? "default" : "pointer"};">` +
        `<input type="checkbox" name="${p.key}" value="on" ${p.subscribed ? "checked" : ""} ${disabled ? "disabled" : ""} style="margin-top:4px;width:16px;height:16px;flex-shrink:0;">` +
        `<span><strong style="color:#000;font-size:14px;">${esc(p.label)}</strong><br>` +
        `<span style="font-size:13px;line-height:1.6;">${esc(p.description)}</span>` +
        (p.blocked ? `<br><span style="font-size:12px;color:#B45309;">${esc(p.blocked)} Email me to turn it back on.</span>` : "") +
        `</span></label>`
      );
    })
    .join("");
  return page(
    "Email preferences",
    `<h1>Email preferences</h1>` +
      `<p>Choose which emails <strong>${esc(email)}</strong> gets from me. Unticking one stops only that kind.</p>` +
      (saved ? `<p style="color:#23412d;font-weight:700;">Saved. Thank you.</p>` : "") +
      `<form method="post" action="${prefsLink(token)}">` +
      `<div style="margin:8px 0 24px;border-bottom:1px solid #EEE;">${rows}</div>` +
      `<button type="submit">Save preferences</button></form>`,
  );
}

export function registerEmailPrefRoutes(app: Express, deps: { requireAuth: Middleware; rateLimit: RateLimit }) {
  const { requireAuth, rateLimit } = deps;
  const limit = rateLimit({ windowMs: 60_000, max: 30, key: "email-prefs" });

  // ---- Public ----------------------------------------------------------------------------

  app.get("/email/unsubscribe", limit, (req, res) => {
    const token = String(req.query.t ?? "");
    const category = String(req.query.c ?? "");
    const email = emailForToken(token);
    if (!email || !isEmailCategory(category)) return res.status(404).send(NOT_RECOGNISED());
    const label = categoryLabel(category);
    const already = !preferencesFor(email).find((p) => p.key === category)!.subscribed;
    if (already) {
      return res.send(
        page(
          "Already unsubscribed",
          `<h1>You're unsubscribed</h1><p>${esc(email)} no longer gets <strong>${esc(label.toLowerCase())}</strong>.</p>` +
            `<p><a href="${prefsLink(token)}">Manage all your email preferences</a></p>`,
        ),
      );
    }
    res.send(
      page(
        "Unsubscribe",
        `<h1>Unsubscribe</h1><p>Stop sending <strong>${esc(label.toLowerCase())}</strong> to <strong>${esc(email)}</strong>? ` +
          `You'll keep getting any other emails you've signed up for.</p>` +
          `<form method="post" action="/email/unsubscribe?t=${encodeURIComponent(token)}&c=${category}"><button type="submit">Yes, unsubscribe me</button></form>` +
          `<p style="margin-top:20px;"><a href="${prefsLink(token)}">Or choose exactly which emails you get</a></p>`,
      ),
    );
  });

  app.post("/email/unsubscribe", limit, (req, res) => {
    const token = String(req.query.t ?? "");
    const category = String(req.query.c ?? "");
    const email = emailForToken(token);
    if (!email || !isEmailCategory(category)) return res.status(404).send(NOT_RECOGNISED());
    // A mail app's one-click unsubscribe posts "List-Unsubscribe=One-Click".
    const oneClick = String((req.body as any)?.["List-Unsubscribe"] ?? "") === "One-Click";
    setSubscribed(email, category, false, oneClick ? "Mail app one-click unsubscribe" : "Unsubscribe link");
    const label = categoryLabel(category);
    res.send(
      page(
        "Unsubscribed",
        `<h1>Done</h1><p>${esc(email)} won't get <strong>${esc(label.toLowerCase())}</strong> any more. Other emails you've signed up for keep coming.</p>` +
          `<p><a href="${prefsLink(token)}">Manage all your email preferences</a></p>`,
      ),
    );
  });

  app.get("/email/preferences", limit, (req, res) => {
    const token = String(req.query.t ?? "");
    const email = emailForToken(token);
    if (!email) return res.status(404).send(NOT_RECOGNISED());
    res.send(preferencesPage(email, token, false));
  });

  app.post("/email/preferences", limit, (req, res) => {
    const token = String(req.query.t ?? "");
    const email = emailForToken(token);
    if (!email) return res.status(404).send(NOT_RECOGNISED());
    const body = (req.body ?? {}) as Record<string, unknown>;
    // An unticked checkbox isn't sent at all, so each kind's absence means off.
    for (const c of EMAIL_CATEGORIES) {
      const want = body[c.key] === "on";
      const now = preferencesFor(email).find((p) => p.key === c.key)!;
      if (now.blocked || now.subscribed === want) continue;
      // Not being on the newsletter isn't an opt-out to record; ticking it is a sign-up.
      if (!want && c.key === "newsletter" && now.notOnList) continue;
      setSubscribed(email, c.key, want, "Preferences page");
    }
    res.send(preferencesPage(email, token, true));
  });

  // ---- Admin -----------------------------------------------------------------------------

  app.get("/api/admin/email-prefs", requireAuth, (req, res) => {
    const email = String(req.query.email ?? "").trim();
    if (!email) return res.status(400).json({ message: "email required" });
    res.json({ email: email.toLowerCase(), categories: preferencesFor(email) });
  });

  const putSchema = z.object({
    email: z.string().trim().email(),
    category: z.string().refine(isEmailCategory, "Unknown kind of email"),
    subscribed: z.boolean(),
  });

  app.put("/api/admin/email-prefs", requireAuth, (req, res) => {
    const b = putSchema.safeParse(req.body ?? {});
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Invalid request" });
    const ok = setSubscribed(b.data.email, b.data.category as EmailCategory, b.data.subscribed, "Spencer, in the CRM");
    if (!ok) return res.status(409).json({ message: "This address bounced or marked the newsletter as spam, so it can't be turned back on." });
    res.json({ email: b.data.email.toLowerCase(), categories: preferencesFor(b.data.email) });
  });
}
