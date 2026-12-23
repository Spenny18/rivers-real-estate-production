// The CRM contact drawer's "do something for this person" sections: their
// showings and transactions, each with an add button, their action plans and
// their custom fields. The inbox side panel has the same actions inline.

import { useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { showingStreetLine } from "@shared/showing-address";
import type { CrmContactLite, DealView } from "@/lib/esign-types";
import { NewShowingDialog, type ShowingView } from "@/components/showings";
import { DEAL_KIND_LABELS, NewDealDialog } from "@/components/new-deal-dialog";
import { ContactAutomations } from "@/components/contact-automations";
import { ContactCustomFields } from "@/components/contact-custom-fields";

function Heading({ title, action }: { title: string; action?: { label: string; onClick: () => void; testId: string } }) {
  return (
    <div className="font-display text-[10px] tracking-[0.18em] text-muted-foreground mb-2 flex items-center gap-2">
      {title}
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="ml-auto flex items-center gap-0.5 font-sans text-[12px] tracking-normal text-foreground underline underline-offset-2 hover:opacity-70"
          data-testid={action.testId}
        >
          <Plus className="h-3 w-3" /> {action.label}
        </button>
      )}
    </div>
  );
}

const muted = "text-[13px] text-muted-foreground";

export function ContactRecords({ contact }: { contact: CrmContactLite }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [booking, setBooking] = useState(false);
  const [newDeal, setNewDeal] = useState(false);
  const showingsKey = [`/api/admin/showings?contact=${encodeURIComponent(contact.fubId)}`];
  const dealsKey = [`/api/admin/deals?contact=${encodeURIComponent(contact.fubId)}`];
  const { data: showings = [] } = useQuery<ShowingView[]>({ queryKey: showingsKey });
  const { data: deals = [] } = useQuery<DealView[]>({ queryKey: dealsKey });
  const upcoming = showings
    .filter((s) => s.status !== "cancelled")
    .sort((a, b) => b.scheduledFor.localeCompare(a.scheduledFor))
    .slice(0, 6);

  return (
    <div className="space-y-5" data-testid="contact-records">
      <div>
        <Heading title={`APPOINTMENTS${upcoming.length ? ` (${upcoming.length})` : ""}`} action={{ label: "Book appointment", onClick: () => setBooking(true), testId: "crm-book-showing" }} />
        {upcoming.length === 0 ? (
          <p className={muted}>No appointments.</p>
        ) : (
          <div className="space-y-1">
            {upcoming.map((s) => (
              <div key={s.id} className="flex justify-between gap-3 text-[13px]">
                <span className="truncate">{s.listing.source === "google" ? "Listing appointment · " : "Showing · "}{showingStreetLine(s.listing.address)}</span>
                <span className="text-muted-foreground shrink-0">
                  {new Date(s.scheduledFor).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · {s.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div>
        <Heading title={`TRANSACTIONS${deals.length ? ` (${deals.length})` : ""}`} action={{ label: "New deal", onClick: () => setNewDeal(true), testId: "crm-new-deal" }} />
        {deals.length === 0 ? (
          <p className={muted}>No transactions.</p>
        ) : (
          <div className="space-y-1">
            {deals.map((d) => (
              <Link key={d.id} href={`/admin/deals/${d.id}`} className="block text-[13px] hover:underline underline-offset-2">
                {d.title} <span className="text-muted-foreground">· {DEAL_KIND_LABELS[d.kind]} · {d.status}</span>
              </Link>
            ))}
          </div>
        )}
      </div>

      <div>
        <Heading title="ACTION PLANS" />
        <ContactAutomations fubId={contact.fubId} contactName={contact.name} />
      </div>

      <div>
        <Heading title="DETAILS & CUSTOM FIELDS" />
        <ContactCustomFields fubId={contact.fubId} />
      </div>

      <div>
        <Heading title="EMAILS SENT" />
        <Link
          href={`/admin/email-log?contact=${encodeURIComponent(contact.fubId)}`}
          className="text-[13px] hover:underline underline-offset-2"
          data-testid="crm-email-log-link"
        >
          See every email sent to {contact.name?.split(" ")[0] || "this contact"} →
        </Link>
      </div>

      <NewShowingDialog
        open={booking}
        onOpenChange={setBooking}
        forContact={contact}
        onCreated={() => qc.invalidateQueries({ queryKey: showingsKey })}
      />
      <NewDealDialog
        open={newDeal}
        onOpenChange={setNewDeal}
        contact={{ fubId: contact.fubId, name: contact.name }}
        onCreated={(d) => {
          qc.invalidateQueries({ queryKey: dealsKey });
          toast({ title: "Deal created", description: `${d.title}. Open it to add documents.` });
        }}
      />
    </div>
  );
}
