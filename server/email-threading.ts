/**
 * Whether an email to a contact goes out as a reply in their last thread or
 * starts a new conversation (server/inbox-routes.ts).
 *
 * A reply keeps the last email's subject ("Re: …") and threads onto it. A new
 * email has its own subject and never threads, even if the subject happens to
 * match the old one.
 */

type LastEmail = { threadId: string | null; messageIdHeader: string | null; subject: string | null } | null;

/** "Re: <last subject>", or null when there's no earlier email. */
export function replySubjectOf(last: LastEmail): string | null {
  if (!last?.subject) return null;
  return /^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`;
}

const bare = (s: string) => s.replace(/^(re:\s*)+/i, "").trim().toLowerCase();

export function emailTarget(
  last: LastEmail,
  typedSubject: string,
  mode: "reply" | "new",
): { subject: string; threadId?: string; inReplyTo?: string } {
  const typed = typedSubject.trim();
  if (mode === "new") return { subject: typed };
  const subject = typed || replySubjectOf(last) || "";
  // Thread onto the conversation only when replying to its subject.
  const replying = !!last && !!subject && bare(subject) === bare(last.subject ?? "");
  return {
    subject,
    threadId: replying ? last!.threadId ?? undefined : undefined,
    inReplyTo: replying ? last!.messageIdHeader ?? undefined : undefined,
  };
}
