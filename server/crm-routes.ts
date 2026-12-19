// Admin API for the CRM — everything /admin/crm reads.
//
// Follow Up Boss has been cancelled. Its people, deals, pipelines and history
// were imported into these tables while it ran and stay here; nothing syncs
// from it any more, and nothing here calls it.
//
// All of it is behind requireAuth: this is Spencer's whole contact database,
// not public data. Nothing here is exposed on a public route.

import { contactEditState } from "./contact-edits";
import type { Express, Request, Response, NextFunction } from "express";
import { storage } from "./storage";
import { canSendEmail, sendGmail } from "./gmail";
import { createTrackedEmail } from "./tracking";
import { releaseAttachments, takeAttachments } from "./email-attachments";

type Middleware = (req: Request, res: Response, next: NextFunction) => void;

function toInt(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) ? n : fallback;
}

function qs(req: Request, name: string): string | undefined {
  const v = req.query[name];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

// ---- Response projection ---------------------------------------------------
//
// Never return the storage row itself. Each row carries the untouched FUB
// payload in `raw` — kept so a wrong field mapping can be re-derived — which
// the client has no use for and which contains contact fields beyond what this
// UI shows. It would also end up in the application log, because the request
// logger in server/index.ts stringifies every JSON API response: a single CRM
// page load would write a hundred full contact records into Fly's logs.
//
// So these DTOs are the wire format, and `raw` never leaves the database.

function dtoContact(c: any) {
  return {
    fubId: c.fubId,
    // "app": created here (server/contacts.ts); "fub": imported from Follow Up Boss. Both are editable (contact-edits.ts).
    origin: String(c.fubId).startsWith("app-") ? "app" : "fub",
    name: c.name,
    firstName: c.firstName,
    lastName: c.lastName,
    email: c.email,
    phone: c.phone,
    stage: c.stage,
    source: c.source,
    assignedTo: c.assignedTo,
    tags: c.tags,
    fubCreatedAt: c.fubCreatedAt,
    fubUpdatedAt: c.fubUpdatedAt,
    lastActivityAt: c.lastActivityAt,
  };
}

function dtoDeal(d: any) {
  return {
    fubId: d.fubId,
    name: d.name,
    value: d.value,
    stageFubId: d.stageFubId,
    stageName: d.stageName,
    pipelineFubId: d.pipelineFubId,
    status: d.status,
    contactFubId: d.contactFubId,
    closedDate: d.closedDate,
    fubUpdatedAt: d.fubUpdatedAt,
  };
}

function dtoActivity(a: any) {
  return {
    id: a.id,
    // Notes and tasks are edited and completed by uid (notes-tasks.ts).
    uid: a.uid,
    kind: a.kind,
    contactFubId: a.contactFubId,
    title: a.title,
    body: a.body,
    direction: a.direction,
    outcome: a.outcome,
    durationSeconds: a.durationSeconds,
    occurredAt: a.occurredAt,
    dueAt: a.dueAt,
    completed: a.completed,
    assignedTo: a.assignedTo,
  };
}

/**
 * The pipeline board's columns.
 *
 * Built from two sources deliberately. The synced stage list gives order and
 * keeps a stage with no deals visible as an empty column, which is most of the
 * point of a board. The deals themselves are the backstop: each one carries
 * its own stageId AND stageName, so any stage the synced list is missing is
 * still rendered rather than silently swallowing its deals.
 *
 * That second half is what makes this robust to the mistake it replaces. The
 * board previously came from /v1/stages alone, which returns people stages —
 * a different id space entirely — so every column was empty while the deal
 * count above it read 128. Deriving from the deals cannot desync that way,
 * because the ids being grouped are the ids being matched.
 */
function dealStageBoard(
  stages: Array<{ fubId: string; name: string | null; sortOrder: number }>,
  deals: Array<{ stageFubId: string | null; stageName: string | null; value: number | null }>,
): Array<{ fubId: string; name: string | null; count: number; value: number }> {
  const columns = new Map<string, { fubId: string; name: string | null; sortOrder: number }>();
  for (const s of stages) columns.set(s.fubId, s);
  for (const d of deals) {
    if (!d.stageFubId || columns.has(d.stageFubId)) continue;
    columns.set(d.stageFubId, {
      fubId: d.stageFubId,
      name: d.stageName,
      // Unknown to the synced order; park these after the known stages
      // rather than interleaving them at position zero.
      sortOrder: Number.MAX_SAFE_INTEGER,
    });
  }
  return Array.from(columns.values())
    .sort((a, b) => a.sortOrder - b.sortOrder || (a.name ?? "").localeCompare(b.name ?? ""))
    .map((s) => {
      const inStage = deals.filter((d) => d.stageFubId === s.fubId);
      return {
        fubId: s.fubId,
        name: s.name,
        count: inStage.length,
        value: inStage.reduce((sum, d) => sum + (d.value ?? 0), 0),
      };
    });
}

export function registerCrmRoutes(app: Express, deps: { requireAuth: Middleware }) {
  const { requireAuth } = deps;

  /** Headline numbers. */
  app.get("/api/admin/crm/overview", requireAuth, (_req, res) => {
    const deals = storage.listCrmDeals({ limit: 5000 });
    const stages = storage.listCrmStages();
    const open = deals.filter(
      (d) => !d.status || !/won|lost|closed/i.test(d.status),
    );
    const won = deals.filter((d) => d.status && /won/i.test(d.status));

    const now = Date.now();
    const weekAgo = new Date(now - 7 * 86_400_000).toISOString();
    const contacts = storage.listCrmContacts({ limit: 5000 });

    res.json({
      contacts: {
        total: storage.countCrmContacts(),
        newThisWeek: contacts.filter((c) => (c.fubCreatedAt ?? "") >= weekAgo).length,
        byStage: Object.entries(
          contacts.reduce<Record<string, number>>((acc, c) => {
            const k = c.stage ?? "Unstaged";
            acc[k] = (acc[k] ?? 0) + 1;
            return acc;
          }, {}),
        )
          .map(([stage, count]) => ({ stage, count }))
          .sort((a, b) => b.count - a.count),
      },
      deals: {
        total: deals.length,
        open: open.length,
        openValue: open.reduce((s, d) => s + (d.value ?? 0), 0),
        wonValue: won.reduce((s, d) => s + (d.value ?? 0), 0),
        stages: dealStageBoard(stages, deals),
      },
      activity: {
        calls: storage.listCrmActivities({ kind: "call", limit: 1000 }).length,
        texts: storage.listCrmActivities({ kind: "text", limit: 1000 }).length,
        events: storage.listCrmActivities({ kind: "event", limit: 1000 }).length,
      },
      openTasks: storage.listCrmOpenTasks(10).map(dtoActivity),
    });
  });

  // Search and stage filtering happen in the query, not in the browser — the
  // client only ever holds a page of rows, so filtering there would silently
  // search just that page.
  app.get("/api/admin/crm/contacts", requireAuth, (req, res) => {
    res.json(
      storage
        .listCrmContacts({
          q: qs(req, "q"),
          stage: qs(req, "stage"),
          limit: Math.min(toInt(req.query.limit, 200), 500),
        })
        .map(dtoContact),
    );
  });

  /** One contact with their full interleaved history. */
  app.get("/api/admin/crm/contacts/:fubId", requireAuth, (req, res) => {
    const fubId = String((req.params as any).fubId ?? "");
    const contact = storage.getCrmContact(fubId);
    if (!contact) return res.status(404).json({ message: "Contact not found" });

    res.json({
      // editedFields: fields edited here (contact-edits.ts).
      contact: { ...dtoContact(contact), ...contactEditState(fubId) },
      activities: storage.listCrmActivities({ contactFubId: fubId, limit: 200 }).map(dtoActivity),
      // Filtered in the query rather than after a global limit — otherwise a
      // contact whose deals fall outside the newest N account-wide shows an
      // empty drawer despite having mirrored deals.
      deals: storage.listCrmDeals({ contactFubId: fubId, limit: 200 }).map(dtoDeal),
    });
  });

  /**
   * Email a contact from their record.
   *
   * Sends through Spencer's own Google Workspace mailbox rather than the app's
   * transactional sender, so it lands in his Sent folder and threads when the
   * client replies. See server/gmail.ts.
   */
  app.post("/api/admin/crm/contacts/:fubId/email", requireAuth, async (req, res) => {
    const fubId = String((req.params as any).fubId ?? "");
    const contact = storage.getCrmContact(fubId);
    if (!contact) return res.status(404).json({ message: "Contact not found" });
    if (!contact.email) {
      return res.status(400).json({ message: "This contact has no email address." });
    }

    if (req.body?.expectedRecipient !== undefined && req.body.expectedRecipient !== contact.email)
      return res.status(409).json({ message: "Recipient changed. Reopen the contact and review the address." });
    const subject = String(req.body?.subject ?? "").trim();
    const text = String(req.body?.body ?? "").trim();
    if (!subject) return res.status(400).json({ message: "Give the email a subject." });
    if (!text) return res.status(400).json({ message: "The message is empty." });
    const taken = takeAttachments(req.body?.attachmentIds);
    if ("error" in taken) return res.status(400).json({ message: taken.error });

    const userId = (req as any).authUserId;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    // Opens and clicks come back to this contact's timeline. Never fatal: if
    // tracking can't be set up the message still goes, as plain text.
    let html: string | undefined;
    try {
      const trackingId = createTrackedEmail(contact.email, subject, {
        kind: "crm",
        channel: "gmail",
        contactFubId: fubId,
      });
      // Listing links on their own line go out as property cards (server/listing-card.ts).
      const { emailHtml } = await import("./listing-card");
      html = emailHtml(text, trackingId);
    } catch (e: any) {
      console.error("[crm] email tracking setup failed:", e?.message ?? e);
    }

    const sent = await sendGmail(userId, {
      log: { kind: "crm", contactFubId: fubId },
      to: contact.email,
      subject,
      text,
      html,
      threadId: typeof req.body?.threadId === "string" ? req.body.threadId : undefined,
      inReplyTo: typeof req.body?.inReplyTo === "string" ? req.body.inReplyTo : undefined,
      signature: req.body?.signature !== false,
      attachments: taken.files,
    });
    if (!sent.ok) return res.status(502).json({ message: sent.error ?? "Send failed" });
    releaseAttachments(taken.files);

    // Record it on the contact's timeline. The uid is keyed on Gmail's own
    // message id, so the same message seen again updates this row.
    const now = new Date().toISOString();
    storage.upsertCrmActivities([
      {
        uid: `email:gmail:${sent.messageId}`,
        kind: "email",
        fubId: null,
        contactFubId: fubId,
        title: subject,
        body: text.slice(0, 4000),
        direction: "outbound",
        outcome: null,
        durationSeconds: null,
        occurredAt: now,
        dueAt: null,
        completed: false,
        assignedTo: null,
        raw: JSON.stringify({ gmailMessageId: sent.messageId, gmailThreadId: sent.threadId }),
        syncedAt: now,
      },
    ]);

    res.json({ ok: true, messageId: sent.messageId, threadId: sent.threadId });
  });

  /** Whether the Google connection can currently send email. */
  app.get("/api/admin/crm/email-status", requireAuth, (req, res) => {
    const userId = (req as any).authUserId;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    res.json(canSendEmail(userId));
  });

  app.get("/api/admin/crm/deals", requireAuth, (req, res) => {
    res.json(
      storage
        .listCrmDeals({
          stageFubId: qs(req, "stage"),
          contactFubId: qs(req, "contact"),
          limit: Math.min(toInt(req.query.limit, 500), 2000),
        })
        .map(dtoDeal),
    );
  });

  app.get("/api/admin/crm/activities", requireAuth, (req, res) => {
    res.json(
      storage
        .listCrmActivities({
          kind: qs(req, "kind"),
          contactFubId: qs(req, "contact"),
          limit: Math.min(toInt(req.query.limit, 200), 1000),
        })
        .map(dtoActivity),
    );
  });

  app.get("/api/admin/crm/tasks", requireAuth, (_req, res) => {
    res.json(storage.listCrmOpenTasks(100).map(dtoActivity));
  });

  /**
   * Follow Up Boss settings captured before it was cancelled (action plans,
   * smart lists, custom fields, groups), kept for reference.
   */
  app.get("/api/admin/crm/config", requireAuth, (req, res) => {
    const resource = qs(req, "resource");
    if (!resource) return res.json({ stored: storage.listCrmConfig() });
    const records = storage.getCrmConfig(resource);
    if (!records) return res.status(404).json({ message: "Not captured yet" });
    res.json({ resource, records });
  });
}
