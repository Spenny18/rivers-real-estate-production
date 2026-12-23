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

export async function sendSelectedHomes(contactId: string, body: unknown) {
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
  const result = await sendEmail({
    kind: "lead_alert",
    contactFubId: contactId,
    to: recipient,
    cc: "",
    idempotencyKey: "selected-homes-" + requestId,
    subject:
      listings.length === 1
        ? "A property I picked for you"
        : listings.length + " properties I picked for you",
    html: buildSelectedHomesHtml(
      to.name,
      listings,
      publicOrigin(),
      footerLinks(recipient, "property_alerts"),
    ),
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
