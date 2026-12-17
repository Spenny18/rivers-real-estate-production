// The full-page contact view the CRM opens at /admin/crm?contact=<fubId>,
// laid out like a Follow Up Boss person page: who they are on the left, the
// conversation (note, task, email, history) in the middle, and what is being
// done for them (deals, showings, alerts, reports) on the right. Below 1280px
// the right column drops under the left one; on a phone all three stack.

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Activity, ArrowLeft, Loader2, Mail, MessageSquare, Phone, Send } from "lucide-react";
import { AttachButton, AttachmentChips, useAttachments } from "@/components/email-attachments";
import { WebActivityPanel } from "@/components/web-activity";
import { ContactAvatar } from "@/components/contact-avatar";
import { EditContactForm } from "@/components/contact-forms";
import { ContactNotesTasks, NoteActions } from "@/components/notes-tasks";
import { CommunityReportSubsPanel } from "@/components/community-reports";
import { ContactTagsEditor } from "@/components/tags";
import { ContactPropertyAlerts } from "@/components/property-alerts";
import { ContactEmailPreferences } from "@/components/email-preferences";
import { ContactRecords } from "@/components/contact-records";
import { MergeFieldPicker, insertAtCursor } from "@/components/merge-field-picker";
import { TemplatePicker } from "@/components/template-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { apiErrorMessage, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { KIND_ICON, duration, money, when, type CrmActivity, type CrmContact, type CrmDeal } from "@/lib/crm";

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <div className="font-display text-[10px] tracking-[0.18em] text-muted-foreground mb-2">{children}</div>;
}

function Panel({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <section className="rounded-sm border border-border bg-card p-4" data-testid={testId}>
      {children}
    </section>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 border-b border-border/60 last:border-0">
      <span className="text-[12px] text-muted-foreground shrink-0">{label}</span>
      <span className="text-[13px] text-right min-w-0 break-words">{value}</span>
    </div>
  );
}

function initials(name: string | null): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export function ContactPage({ contactId, onBack }: { contactId: string; onBack: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const detailKey = [`/api/admin/crm/contacts/${contactId}`];
  const { data: detail, isFetching, isError } = useQuery<{
    contact: CrmContact;
    activities: CrmActivity[];
    deals: CrmDeal[];
  }>({ queryKey: detailKey });

  // Email goes out through Spencer's own Google mailbox, so it threads with
  // replies. A connection made before this existed lacks the send scope,
  // which is worth saying up front rather than at the moment someone presses Send.
  const { data: emailStatus } = useQuery<{ ok: boolean; reason?: string }>({
    queryKey: ["/api/admin/crm/email-status"],
  });
  const [composeOpen, setComposeOpen] = useState(false);
  // Texts go out from the business line (Twilio), the same way the inbox sends them.
  const { data: textStatus } = useQuery<{ canText: { ok: boolean; missing: string[] } }>({
    queryKey: ["/api/admin/inbox/status"],
  });
  const textReady = !!textStatus?.canText.ok;
  const [textOpen, setTextOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const attachments = useAttachments();

  const sendEmail = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/crm/contacts/${contactId}/email`, {
        subject,
        body: emailBody,
        attachmentIds: attachments.ids,
      });
      return (await res.json()) as { messageId: string };
    },
    onSuccess: () => {
      setComposeOpen(false);
      setSubject("");
      setEmailBody("");
      attachments.clear();
      qc.invalidateQueries({ queryKey: detailKey });
      toast({ title: "Sent", description: "It's in your Gmail Sent folder and this contact's history." });
    },
    onError: (e) => toast({ title: "Couldn't send", description: apiErrorMessage(e), variant: "destructive" }),
  });

  // Escape goes back to the list, as it closed the old popup — but not while
  // typing, and not when a dialog (book a showing, new deal…) is open on top.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  const c = detail?.contact;

  return (
    <div className="min-h-full" data-testid="contact-page">
      {/* ---- Header ---- */}
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="px-6 py-4 flex flex-wrap items-center gap-x-5 gap-y-3">
          <button
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-[12px] font-display tracking-[0.14em] text-muted-foreground hover:text-foreground"
            data-testid="button-contact-back"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> CRM
          </button>
          <div className="flex items-center gap-3 min-w-0">
            <ContactAvatar
              email={c?.email}
              initials={initials(c?.name ?? null)}
              className="h-11 w-11"
              fallbackClassName="bg-secondary font-serif text-[17px]"
            />
            <div className="min-w-0">
              <h1
                className="font-serif text-2xl leading-tight truncate flex items-center gap-2.5"
                style={{ letterSpacing: "-0.01em" }}
                data-testid="contact-page-name"
              >
                {c?.name ?? (isError ? "Contact not found" : "Contact")}
                {isFetching && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground shrink-0" />}
              </h1>
              {c && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground mt-0.5">
                  {c.stage && <Badge variant="outline">{c.stage}</Badge>}
                  {c.origin === "app" ? <span>Added in app</span> : <span>Imported from Follow Up Boss</span>}
                  {c.lastActivityAt && <span>Last activity {when(c.lastActivityAt)}</span>}
                </div>
              )}
            </div>
          </div>
          {c && (
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {c.phone && (
                <Button asChild variant="outline" size="sm" className="rounded-sm text-[11px] font-display tracking-[0.14em]">
                  <a href={`tel:${c.phone}`}>
                    <Phone className="h-3.5 w-3.5 mr-1.5" /> CALL
                  </a>
                </Button>
              )}
              {c.phone && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setComposeOpen(false);
                    setTextOpen(true);
                  }}
                  disabled={!textReady}
                  title={textReady ? undefined : "Texting isn't set up yet. It goes live with the business line (Twilio)."}
                  className="rounded-sm text-[11px] font-display tracking-[0.14em]"
                  data-testid="button-compose-text"
                >
                  <MessageSquare className="h-3.5 w-3.5 mr-1.5" /> TEXT
                </Button>
              )}
              {c.email && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setTextOpen(false);
                    setComposeOpen(true);
                  }}
                  disabled={!emailStatus?.ok}
                  className="rounded-sm text-[11px] font-display tracking-[0.14em]"
                  data-testid="button-compose-email"
                >
                  <Send className="h-3.5 w-3.5 mr-1.5" /> EMAIL
                </Button>
              )}
              <Button asChild variant="ghost" size="sm" className="rounded-sm text-[11px] font-display tracking-[0.14em]">
                <Link href={`/admin/inbox?contact=${encodeURIComponent(c.fubId)}`}>OPEN IN INBOX</Link>
              </Button>
            </div>
          )}
        </div>
      </header>

      {isError && !detail && (
        <p className="px-6 py-10 text-sm text-muted-foreground">
          This contact couldn't be loaded. It may have been merged or deleted.
        </p>
      )}

      {c && detail && (
        <div
          className="p-6 grid gap-5 items-start grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)] lg:grid-rows-[auto_1fr] xl:grid-cols-[270px_minmax(0,1fr)_320px] 2xl:grid-cols-[300px_minmax(0,1fr)_380px] xl:grid-rows-1"
          data-testid="contact-page-grid"
        >
          {/* ======== LEFT: who they are ======== */}
          <aside className="space-y-4 lg:col-start-1 lg:row-start-1" data-testid="contact-col-about">
            <Panel testId="contact-about">
              <div className="flex items-center justify-between mb-1">
                <SectionLabel>ABOUT</SectionLabel>
                {!editing && (
                  <button
                    onClick={() => setEditing(true)}
                    className="text-[12px] underline underline-offset-2 text-muted-foreground hover:text-foreground -mt-2"
                    data-testid="button-edit-contact"
                  >
                    Edit contact
                  </button>
                )}
              </div>
              {editing ? (
                <EditContactForm contact={c} onDone={() => setEditing(false)} />
              ) : (
                <>
                  <div className="space-y-1.5 mb-3 text-[13px]">
                    {c.email && (
                      <a href={`mailto:${c.email}`} className="flex items-center gap-2 hover:underline underline-offset-2 break-all">
                        <Mail className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        {c.email}
                      </a>
                    )}
                    {c.phone && (
                      <a href={`tel:${c.phone}`} className="flex items-center gap-2 hover:underline underline-offset-2">
                        <Phone className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        {c.phone}
                      </a>
                    )}
                    {!c.email && !c.phone && <p className="text-muted-foreground">No email or phone on file.</p>}
                  </div>
                  <div>
                    <Field label="Stage" value={c.stage ?? "—"} />
                    <Field label="Source" value={c.source ?? "—"} />
                    {c.assignedTo && <Field label="Assigned to" value={c.assignedTo} />}
                    <Field label="Added" value={when(c.fubCreatedAt)} />
                    <Field label="Last activity" value={when(c.lastActivityAt)} />
                  </div>
                  {c.origin !== "app" && (c.editedFields?.length ?? 0) > 0 && (
                    <div className="text-[12px] text-muted-foreground mt-2" data-testid="contact-edited-fields">
                      Edited here: {c.editedFields!.join(", ")}.
                    </div>
                  )}
                </>
              )}
            </Panel>
            <Panel>
              <ContactTagsEditor contactId={c.fubId} />
            </Panel>
            {c.email && (
              <Panel>
                <ContactEmailPreferences email={c.email} />
              </Panel>
            )}
          </aside>

          {/* ======== MIDDLE: the conversation ======== */}
          <div
            className="space-y-4 min-w-0 lg:col-start-2 lg:row-start-1 lg:row-span-2 xl:row-span-1"
            data-testid="contact-col-timeline"
          >
            <ContactNotesTasks contactId={c.fubId} />

            {c.phone && textOpen && (
              <ContactTextComposer
                contactId={c.fubId}
                phone={c.phone}
                onClose={() => setTextOpen(false)}
                onSent={() => {
                  setTextOpen(false);
                  qc.invalidateQueries({ queryKey: detailKey });
                  qc.invalidateQueries({ queryKey: ["/api/admin/inbox/conversations"] });
                  toast({ title: "Text sent", description: "It's in this contact's history and your inbox." });
                }}
              />
            )}

            {/* Sends from Spencer's own mailbox, so a reply threads against it. */}
            {c.email && (composeOpen || (emailStatus && !emailStatus.ok)) && (
              <div className="rounded-sm border border-border p-3.5">
                {composeOpen ? (
                  <div className="space-y-2.5">
                    <div className="text-[12px] text-muted-foreground">
                      To <span className="text-foreground">{c.email}</span>
                    </div>
                    <Input
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      placeholder="Subject"
                      data-testid="input-email-subject"
                      className="rounded-sm"
                      autoFocus
                    />
                    <textarea
                      value={emailBody}
                      onChange={(e) => setEmailBody(e.target.value)}
                      placeholder="Write your message…"
                      rows={7}
                      data-testid="input-email-body"
                      className="w-full text-[14px] leading-relaxed rounded-sm border border-border bg-transparent p-3 resize-y"
                      onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
                      onDrop={(e) => {
                        if (!e.dataTransfer.files.length) return;
                        e.preventDefault();
                        attachments.add(e.dataTransfer.files);
                      }}
                    />
                    <AttachmentChips files={attachments.files} onRemove={attachments.remove} />
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        onClick={() => sendEmail.mutate()}
                        disabled={
                          sendEmail.isPending ||
                          !subject.trim() ||
                          !emailBody.trim() ||
                          attachments.uploading ||
                          attachments.hasErrors
                        }
                        data-testid="button-send-email"
                        className="rounded-sm text-[11px] font-display tracking-[0.14em]"
                      >
                        {sendEmail.isPending ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin mr-2" /> SENDING…
                          </>
                        ) : (
                          <>
                            <Send className="h-3.5 w-3.5 mr-2" /> SEND
                          </>
                        )}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setComposeOpen(false)} className="rounded-sm text-[11px]">
                        CANCEL
                      </Button>
                      <AttachButton onFiles={attachments.add} />
                      <span className="text-[11.5px] text-muted-foreground">
                        Sends from your Gmail, so replies come back to you normally.
                      </span>
                    </div>
                  </div>
                ) : (
                  <span className="text-[12px] text-muted-foreground leading-relaxed" data-testid="email-status-reason">
                    Email is off: {emailStatus?.reason}
                  </span>
                )}
              </div>
            )}

            <Panel testId="contact-history">
              <SectionLabel>HISTORY</SectionLabel>
              {detail.activities.length === 0 ? (
                <p className="text-[13px] text-muted-foreground">Nothing recorded yet.</p>
              ) : (
                <ol className="relative border-l border-border ml-1.5 space-y-4 pt-1">
                  {detail.activities.map((a) => {
                    const Icon = KIND_ICON[a.kind] ?? Activity;
                    const dur = duration(a.durationSeconds);
                    return (
                      <li key={a.id} className="relative pl-6">
                        <span className="absolute -left-[11px] top-0 h-5 w-5 rounded-full border border-border bg-background flex items-center justify-center">
                          <Icon className="h-3 w-3 text-muted-foreground" />
                        </span>
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                          <span className="text-[13px] font-medium">
                            {a.title ?? a.kind}
                            {a.direction ? ` · ${a.direction}` : ""}
                            {dur ? ` · ${dur}` : ""}
                          </span>
                          <span className="text-[11.5px] text-muted-foreground shrink-0">
                            {when(a.occurredAt)}
                            {a.kind === "note" && a.uid && <NoteActions uid={a.uid} body={a.body} />}
                          </span>
                        </div>
                        {a.body && (
                          <p className="text-[13px] text-foreground/75 leading-relaxed whitespace-pre-line mt-0.5">{a.body}</p>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </Panel>

            {c.email && (
              <Panel>
                <WebActivityPanel email={c.email} />
              </Panel>
            )}
          </div>

          {/* ======== RIGHT: what's being done for them ======== */}
          <aside
            className="space-y-4 min-w-0 lg:col-start-1 lg:row-start-2 xl:col-start-3 xl:row-start-1"
            data-testid="contact-col-records"
          >
            {detail.deals.length > 0 && (
              <Panel>
                <SectionLabel>DEALS</SectionLabel>
                <div className="space-y-1.5">
                  {detail.deals.map((d) => (
                    <div key={d.fubId} className="flex items-center justify-between gap-3 px-3 py-2 rounded-sm bg-secondary/40">
                      <span className="text-[13px] truncate">{d.name ?? "Untitled"}</span>
                      <span className="text-[13px] text-muted-foreground shrink-0">
                        {d.stageName} · {money(d.value ?? 0)}
                      </span>
                    </div>
                  ))}
                </div>
              </Panel>
            )}
            <Panel>
              <ContactRecords
                contact={{ fubId: c.fubId, name: c.name, email: c.email, phone: c.phone, stage: c.stage }}
              />
            </Panel>
            <Panel>
              <ContactPropertyAlerts fubId={c.fubId} contactName={c.name} />
            </Panel>
            {c.email && (
              <Panel>
                <CommunityReportSubsPanel email={c.email} name={c.name ?? c.email} crmContactId={c.fubId} />
              </Panel>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

/**
 * Text the contact from the business line. Goes through the inbox's send
 * route, so merge fields, STOP opt-outs and the history entry all behave
 * exactly as they do when texting from the inbox.
 */
function ContactTextComposer({
  contactId,
  phone,
  onClose,
  onSent,
}: {
  contactId: string;
  phone: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const { toast } = useToast();
  const [body, setBody] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);

  const send = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", `/api/admin/inbox/contact/${encodeURIComponent(contactId)}/reply`, {
        channel: "text",
        body,
      });
    },
    onSuccess: () => {
      setBody("");
      onSent();
    },
    onError: (e) => toast({ title: "Text not sent", description: apiErrorMessage(e), variant: "destructive" }),
  });

  const insert = (text: string) => {
    const r = insertAtCursor(area.current, body, text, caret.current);
    setBody(r.value);
    caret.current = r.caret;
    setTimeout(() => {
      area.current?.focus();
      area.current?.setSelectionRange(r.caret, r.caret);
    }, 0);
  };

  const canSend = !!body.trim() && !send.isPending;
  const parts = body.length > 160 ? Math.ceil(body.length / 153) : 1;

  return (
    <div className="rounded-sm border border-border p-3.5 space-y-2.5" data-testid="contact-text-composer">
      <div className="flex flex-wrap items-center gap-2">
        <div className="text-[12px] text-muted-foreground">
          Text <span className="text-foreground">{phone}</span> from your business line
        </div>
        <div className="flex-1" />
        <TemplatePicker kind="text" onPick={(t) => insert(t.body)} />
        <MergeFieldPicker onPick={insert} />
      </div>
      <textarea
        ref={area}
        value={body}
        onChange={(e) => {
          setBody(e.target.value);
          caret.current = e.target.selectionStart;
        }}
        onSelect={() => (caret.current = area.current?.selectionStart ?? null)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSend) send.mutate();
          if (e.key === "Escape") onClose();
        }}
        placeholder="Text message…"
        rows={3}
        autoFocus
        data-testid="input-text-body"
        className="w-full text-[14px] leading-relaxed rounded-sm border border-border bg-transparent p-3 resize-y"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          onClick={() => send.mutate()}
          disabled={!canSend}
          data-testid="button-send-text"
          className="rounded-sm text-[11px] font-display tracking-[0.14em]"
        >
          {send.isPending ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin mr-2" /> SENDING…
            </>
          ) : (
            <>
              <Send className="h-3.5 w-3.5 mr-2" /> SEND TEXT
            </>
          )}
        </Button>
        <Button variant="ghost" size="sm" onClick={onClose} className="rounded-sm text-[11px]">
          CANCEL
        </Button>
        <span className="text-[11.5px] text-muted-foreground">
          {body.length} characters{parts > 1 ? `, sends as ${parts} texts` : ""}. ⌘+Enter to send.
        </span>
      </div>
    </div>
  );
}
