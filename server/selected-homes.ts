import { createHash } from "node:crypto";
import { z } from "zod";
import { storage } from "./storage";
import { alertRecipient } from "./contact-alerts";
import {
  footerLinks,
  isUnsubscribed,
  listUnsubscribeHeaders,
} from "./email-prefs";
import { buildSelectedHomesHtml, sendEmail } from "./email";
import { publicOrigin } from "./origin";

const selection = z
  .object({
    recipient: z.string().trim().email().max(254),
    override: z.boolean(),
    requestId: z.string().uuid(),
    message: z.string().max(3000).optional().default(""),
    previewId: z.string().optional(),
    homes: z
      .array(
        z
          .object({
            id: z.string().min(1).max(150),
            listPrice: z.number().finite(),
            fullAddress: z.string(),
            mlsNumber: z.string(),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

function prepareSelection(
  contactId: string,
  body: unknown,
):
  | { status: number; message: string }
  | {
      status: 200;
      subject: string;
      html: string;
      previewId: string;
      recipient: string;
      requestId: string;
      reviewed?: string;
    } {
  const parsed = selection.safeParse(body);
  if (!parsed.success)
    return {
      status: 400,
      message: "Check the email address and choose 1–50 properties.",
    };
  const { homes, recipient, override, requestId } = parsed.data;
  if (new Set(homes.map((h) => h.id)).size !== homes.length)
    return { status: 400, message: "Duplicate property selection." };
  if (!storage.getCrmContact(contactId))
    return { status: 404, message: "Contact not found." };
  const to = alertRecipient({
    contactFubId: contactId,
    emailRecipient: override ? recipient : null,
  });
  if (!to || to.email !== recipient)
    return {
      status: 409,
      message:
        "The contact email changed. Refresh and review the recipient again.",
    };
  if (isUnsubscribed(recipient, "property_alerts"))
    return {
      status: 409,
      message: "This address has unsubscribed from property alerts.",
    };

  const listings = [];
  for (const home of homes) {
    const row = storage.getMlsListingById(home.id);
    if (
      !row ||
      row.status !== "Active" ||
      row.listPrice !== home.listPrice ||
      row.fullAddress !== home.fullAddress ||
      row.mlsNumber !== home.mlsNumber
    )
      return {
        status: 409,
        message:
          "A selected listing changed or is no longer active. Reopen the preview before sending.",
      };
    listings.push(row);
  }
  const subject =
    listings.length === 1
      ? "A property I picked for you"
      : listings.length + " properties I picked for you";
  const html = buildSelectedHomesHtml(
    to.name,
    listings,
    publicOrigin(),
    footerLinks(recipient, "property_alerts"),
    parsed.data.message,
  );
  const previewId = createHash("sha256")
    .update(JSON.stringify([contactId, requestId, recipient, subject, html]))
    .digest("hex");
  return {
    status: 200 as const,
    subject,
    html,
    previewId,
    recipient,
    requestId,
    reviewed: parsed.data.previewId,
  };
}

export function previewSelectedHomes(contactId: string, body: unknown) {
  const email = prepareSelection(contactId, body);
  if (!("html" in email)) return email;
  return {
    status: 200,
    subject: email.subject,
    html: email.html,
    previewId: email.previewId,
  };
}

export async function sendSelectedHomes(contactId: string, body: unknown) {
  const email = prepareSelection(contactId, body);
  if (!("html" in email)) return email;
  if (!email.reviewed || email.reviewed !== email.previewId)
    return {
      status: 409,
      message: "The email has changed. Preview it again before sending.",
    };
  const { recipient, requestId, subject, html } = email;
  const result = await sendEmail({
    kind: "lead_alert",
    contactFubId: contactId,
    to: recipient,
    cc: "",
    idempotencyKey: "selected-homes-" + requestId,
    subject,
    html,
    replyTo: process.env.RESEND_FROM_EMAIL,
    headers: listUnsubscribeHeaders(recipient, "property_alerts"),
  });
  return result.ok
    ? { status: 200, message: "Email accepted." }
    : {
        status: 502,
        message:
          "Delivery could not be confirmed. Check the email log before retrying.",
      };
}
