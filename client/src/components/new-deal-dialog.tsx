// "New deal" — one per transaction. Used on /admin/deals and from a contact's
// screen in the inbox, where the deal is linked to that contact
// (deals.crm_contact_fub_id) so it shows under their transactions.

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiErrorMessage, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { DealView } from "@/lib/esign-types";
import { ListingCard, ListingMatches, ListingSearch, useListingMatches, type PickedListing } from "@/components/listing-picker";

export const DEAL_KIND_LABELS: Record<DealView["kind"], string> = {
  purchase: "Purchase",
  listing: "Listing",
  lease: "Lease",
  other: "Other",
};

const EMPTY = { title: "", address: "", kind: "purchase" as DealView["kind"], mlsNumber: "", notes: "" };

export function NewDealDialog({
  open,
  onOpenChange,
  contact,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Link the deal to this CRM contact. */
  contact?: { fubId: string; name: string | null } | null;
  onCreated?: (deal: DealView) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState(EMPTY);
  const [listing, setListing] = useState<PickedListing | null>(null);
  // While no property is picked, the deal name ("48 Glamis Green SW #134")
  // is searched too, so the listing is one click away.
  const fromTitle = useListingMatches(draft.title, open && !listing && draft.title.trim().length >= 6);
  const pick = (l: PickedListing) => {
    setListing(l);
    setDraft((d) => ({ ...d, mlsNumber: l.mlsNumber ?? "", address: l.address, title: d.title.trim() ? d.title : dealName(contact?.name, d.kind, l.address) }));
  };
  const close = () => {
    onOpenChange(false);
    setListing(null);
    setDraft(EMPTY);
  };

  const create = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/deals", {
        title: draft.title,
        address: draft.address || undefined,
        kind: draft.kind,
        mlsNumber: draft.mlsNumber || null,
        listingId: listing?.mlsNumber ?? null,
        notes: draft.notes || null,
        crmContactFubId: contact?.fubId ?? null,
      });
      return (await res.json()) as DealView;
    },
    onSuccess: (d) => {
      qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith("/api/admin/deals") });
      close();
      onCreated?.(d);
    },
    onError: (e) => toast({ title: "Didn't save", description: apiErrorMessage(e), variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New deal{contact?.name ? ` for ${contact.name}` : ""}</DialogTitle>
          <DialogDescription>One per transaction. You can add documents once it exists.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Deal name</Label>
            <Input
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              placeholder={contact?.name ? `e.g. ${lastName(contact.name)} purchase — 123 Elbow Dr SW` : "e.g. Smith purchase — 123 Elbow Dr SW"}
              autoFocus
              data-testid="input-deal-title"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5 col-span-1">
              <Label>Type</Label>
              <Select value={draft.kind} onValueChange={(v) => setDraft({ ...draft, kind: v as DealView["kind"] })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(DEAL_KIND_LABELS) as DealView["kind"][]).map((k) => (
                    <SelectItem key={k} value={k}>
                      {DEAL_KIND_LABELS[k]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Property</Label>
            {listing ? (
              <ListingCard
                listing={listing}
                onClear={() => {
                  setListing(null);
                  setDraft((d) => ({ ...d, mlsNumber: "", address: "" }));
                }}
              />
            ) : (
              <>
                {fromTitle.matches.length ? (
                  <div className="space-y-1">
                    <div className="text-[12px] text-muted-foreground">Matches for the deal name — pick one to link the listing:</div>
                    <ListingMatches matches={fromTitle.matches.slice(0, 3)} onPick={pick} />
                  </div>
                ) : null}
                <ListingSearch onPick={pick} />
              </>
            )}
            <div className="text-[11px] text-muted-foreground">
              Linking the MLS® listing fills the address, legal plan, inclusions and listing agent on every form for this deal.
            </div>
          </div>
          {!listing ? (
            <div className="space-y-1.5">
              <Label>Property address (if it isn't on MLS®)</Label>
              <Input value={draft.address} onChange={(e) => setDraft({ ...draft, address: e.target.value })} placeholder="Optional" />
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label>Notes</Label>
            <Textarea value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} rows={3} placeholder="Private to you" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button onClick={() => create.mutate()} disabled={!draft.title.trim() || create.isPending} data-testid="button-create-deal">
            {create.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null}
            Create deal
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function lastName(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts[parts.length - 1] || name;
}

/** "Lee purchase — 48 Glamis Green SW", or just the address without a contact. */
function dealName(contactName: string | null | undefined, kind: DealView["kind"], address: string): string {
  if (!contactName?.trim()) return address;
  return `${lastName(contactName)} ${DEAL_KIND_LABELS[kind].toLowerCase()} — ${address.split(",")[0]}`;
}
