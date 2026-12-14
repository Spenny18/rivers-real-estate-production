// The email log (server/email-log.ts): every email the site sent.
//
//   GET /api/admin/email-log        ?q=&kind=&status=&contact=&days=&copies=1&page=
//   GET /api/admin/email-log/:id    the message as sent, for the viewer

import type { Express, Request, Response, NextFunction } from "express";
import { EMAIL_KINDS, emailLogBody, listEmailLog } from "./email-log";
import { storage } from "./storage";
import { previewIssue } from "./newsletter";

type Middleware = (req: Request, res: Response, next: NextFunction) => void;

const PAGE_SIZE = 50;

function qs(req: Request, key: string): string | undefined {
  const v = req.query[key];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

export function registerEmailLogRoutes(app: Express, deps: { requireAuth: Middleware }) {
  const { requireAuth } = deps;

  app.get("/api/admin/email-log", requireAuth, (req, res) => {
    const page = Math.max(1, Math.floor(Number(qs(req, "page") ?? 1)) || 1);
    const days = Number(qs(req, "days"));
    try {
      const { rows, total } = listEmailLog({
        q: qs(req, "q"),
        kind: qs(req, "kind"),
        status: qs(req, "status"),
        contact: qs(req, "contact"),
        days: Number.isFinite(days) && days > 0 ? days : undefined,
        copies: qs(req, "copies") === "1",
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      });
      res.json({ rows, total, page, pageSize: PAGE_SIZE, kinds: EMAIL_KINDS });
    } catch (e: any) {
      console.error("[email-log] list failed:", e);
      res.status(500).json({ error: "Couldn't load the email log" });
    }
  });

  app.get("/api/admin/email-log/:id", requireAuth, (req, res) => {
    const id = String(req.params.id);
    if (!/^[en]\d+$/.test(id)) return res.status(400).json({ error: "Bad id" });
    const body = emailLogBody(id, (issueId) => {
      const issue = storage.getNewsletterIssue(issueId);
      return issue ? previewIssue(issue, "there").html : null;
    });
    if (!body) return res.status(404).json({ error: "This email's content isn't kept" });
    res.json(body);
  });
}
