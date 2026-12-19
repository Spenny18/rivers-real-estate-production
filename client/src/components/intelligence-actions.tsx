import { useState } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { apiRequest, apiErrorMessage } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { CONTACT_STAGES } from "@/components/contact-forms";
import { formatPrice } from "@/lib/format";

export type ActionTarget = {
  contact?: string;
  homes?: { mls: string; address: string; price: number }[];
};
type Contact = {
  fubId: string;
  name: string;
  stage: string;
  email: string | null;
  phone: string | null;
};
const crm = "/api/admin/crm";
function useAction(close?: () => void) {
  const qc = useQueryClient(),
    { toast } = useToast();
  return useMutation({
    retry: false,
    mutationFn: async ({
      method,
      path,
      data,
    }: {
      method: string;
      path: string;
      data?: unknown;
      success: string;
    }) => {
      await apiRequest(method, path, data);
    },
    onSuccess: (_, v) => {
      close?.();
      toast({ title: v.success });
      qc.invalidateQueries({
        predicate: (q) =>
          /^\/api\/(admin\/(intelligence|crm|inbox)|saved-searches)/.test(
            String(q.queryKey[0]),
          ),
      });
    },
    onError: (e) =>
      toast({
        title: "Action not confirmed",
        description: apiErrorMessage(e),
        variant: "destructive",
      }),
  });
}
export function TaskActions({
  task,
}: {
  task: { uid: string; title: string; name: string };
}) {
  const a = useAction();
  return (
    <div className="flex flex-wrap justify-end gap-2 mt-2">
      <button
        className="underline"
        disabled={a.isPending}
        onClick={() =>
          a.mutate({
            path: crm + "/tasks",
            method: "PATCH",
            data: { uid: task.uid, completed: true },
            success: "Task completed",
          })
        }
      >
        Complete
      </button>
      {task.uid.startsWith("task:app-task-") && (
        <button
          className="text-destructive underline"
          disabled={a.isPending}
          onClick={() => {
            if (
              window.confirm(
                "Delete this task permanently?\n" +
                  task.title +
                  "\n" +
                  (task.name || ""),
              )
            )
              a.mutate({
                method: "DELETE",
                path: crm + "/tasks?uid=" + encodeURIComponent(task.uid),
                success: "Task deleted",
              });
          }}
        >
          Delete
        </button>
      )}
    </div>
  );
}
export function ContactActions({
  target,
  close,
}: {
  target: ActionTarget;
  close: () => void;
}) {
  const [id, setId] = useState(target.contact || ""),
    [q, setQ] = useState(""),
    [term, setTerm] = useState("");
  const [mode, setMode] = useState(target.homes ? "Email" : "");
  const [body, setBody] = useState(
    target.homes
      ? "Here are a few homes that match your search. Which would you like to see?\n\n" +
          target.homes
            .map(
              (h) =>
                h.address +
                " · " +
                formatPrice(h.price) +
                "\nhttps://riversrealestate.ca/mls/" +
                encodeURIComponent(h.mls),
            )
            .join("\n\n")
      : "",
  );
  const [subject, setSubject] = useState(
    target.homes ? "Homes matching your search" : "",
  );
  const [review, setReview] = useState(false);
  const a = useAction(close);
  const path = crm + "/contacts/" + encodeURIComponent(id);
  const search = useQuery<Contact[]>({
    queryKey: [crm + "/contacts?q=" + encodeURIComponent(term) + "&limit=20"],
    enabled: !!term && !id,
    gcTime: 0,
  });
  const detail = useQuery<{ contact: Contact }>({
    queryKey: [path],
    enabled: !!id,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const c = detail.data?.contact;
  const sms = mode === "Text",
    msg = sms || mode === "Email",
    recipient = sms ? c?.phone : c?.email;
  function dismiss() {
    if (
      !a.isPending &&
      (!msg || !body || window.confirm("Discard your unsent draft?"))
    )
      close();
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) dismiss();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>
          {review ? "Review before sending" : mode || "Contact actions"}
        </DialogTitle>
        <DialogDescription>
          {id
            ? c?.name || "CRM contact"
            : "Choose the CRM contact for this action."}
        </DialogDescription>
        {!id ? (
          <>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setTerm(q.trim());
              }}
            >
              <Input
                required
                placeholder="Name, phone or email"
                aria-label="Search CRM"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <Button disabled={!q.trim()}>Search</Button>
            </form>
            {search.isFetching
              ? "Searching…"
              : search.isError
                ? "Search failed. Try again."
                : search.data?.length === 0
                  ? "No contacts found."
                  : search.data?.map((x) => (
                      <button
                        className="text-left border-t pt-2 text-sm break-all"
                        key={x.fubId}
                        onClick={() => setId(x.fubId)}
                      >
                        {x.name} · {x.email || x.phone || x.stage}
                      </button>
                    ))}
          </>
        ) : detail.isError ? (
          "Unable to load this contact."
        ) : !c || detail.isFetching ? (
          "Loading contact…"
        ) : !mode ? (
          <div className="grid grid-cols-2 gap-2">
            {c.phone && (
              <Button asChild variant="outline">
                <a href={"tel:" + c.phone.replace(/[^0-9+]/g, "")}>Call</a>
              </Button>
            )}
            {[
              "Text",
              "Email",
              "Add note",
              "Create task",
              "Change stage",
              "Buyer search",
            ].map((x) => (
              <Button
                key={x}
                variant="outline"
                disabled={
                  (x === "Text" && !c.phone) || (x === "Email" && !c.email)
                }
                onClick={() => setMode(x)}
              >
                {x}
              </Button>
            ))}
            <p className="col-span-2 text-xs text-muted-foreground break-all">
              {[c.phone, c.email, c.stage].filter(Boolean).join(" · ")}
            </p>
          </div>
        ) : msg ? (
          <>
            <div className="break-all text-sm">
              To {recipient || "— missing recipient"}
            </div>
            {review ? (
              <>
                <div className="rounded-md border p-3 text-sm whitespace-pre-wrap break-words">
                  {!sms && (
                    <strong>
                      {subject}
                      {"\n\n"}
                    </strong>
                  )}
                  {body}
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={a.isPending}
                    onClick={() => setReview(false)}
                  >
                    Edit
                  </Button>
                  <Button
                    disabled={a.isPending || !recipient}
                    onClick={() =>
                      a.mutate({
                        method: "POST",
                        path: sms
                          ? "/api/admin/inbox/contact/" +
                            encodeURIComponent(id) +
                            "/reply"
                          : path + "/email",
                        data: {
                          expectedRecipient: recipient,
                          body: body.trim(),
                          ...(sms
                            ? { channel: "text" }
                            : { subject: subject.trim() }),
                        },
                        success: mode + " sent",
                      })
                    }
                  >
                    {a.isPending
                      ? "Sending…"
                      : "Approve and send " + mode.toLowerCase()}
                  </Button>
                </div>
              </>
            ) : (
              <>
                {!sms && (
                  <Input
                    placeholder="Subject"
                    aria-label="Subject"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                  />
                )}
                <Textarea
                  rows={7}
                  placeholder="Write a draft"
                  aria-label="Message"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Check consent and listing availability. The draft lasts while
                  this window is open.
                </p>
                <Button
                  disabled={
                    !body.trim() || !recipient || (!sms && !subject.trim())
                  }
                  onClick={() => setReview(true)}
                >
                  Review {mode.toLowerCase()}
                </Button>
              </>
            )}
          </>
        ) : (
          <form
            className="space-y-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              if (a.isPending) return;
              const form = new FormData(e.currentTarget);
              const value = (k: string) => String(form.get(k) || "").trim();
              const send = (
                endpoint: string,
                data: unknown,
                success: string,
                method = "POST",
              ) => a.mutate({ method, path: endpoint, data, success });
              if (mode === "Add note")
                send(path + "/notes", { body: value("note") }, "Note saved");
              if (mode === "Change stage")
                send(path, { stage: value("stage") }, "Stage updated", "PATCH");
              if (mode === "Create task")
                send(
                  crm + "/tasks",
                  {
                    contactId: id,
                    title: value("title"),
                    dueAt: new Date(value("due")).toISOString(),
                  },
                  "Task created",
                );
              if (mode === "Buyer search")
                send(
                  path + "/paused-searches",
                  {
                    name: value("title"),
                    filters: {
                      cities: value("city"),
                      subdivisions: value("area") || undefined,
                      minPrice: Number(value("min")) || undefined,
                      maxPrice: Number(value("max")) || undefined,
                      beds: Number(value("beds")) || undefined,
                    },
                  },
                  "Buyer search saved with alerts off",
                );
            }}
          >
            {mode === "Add note" && (
              <Textarea
                required
                maxLength={10000}
                name="note"
                placeholder="Contact note"
                aria-label="Contact note"
              />
            )}
            {mode === "Change stage" && (
              <label>
                Stage
                <select
                  className="w-full border rounded-md bg-background p-2"
                  name="stage"
                  defaultValue={c.stage}
                >
                  {Array.from(
                    new Set(
                      [
                        c.stage,
                        ...CONTACT_STAGES,
                        "A - Hot (<90 days)",
                        "B - Warm (90-180 days)",
                        "C - Cold (180+ days)",
                      ].filter(Boolean),
                    ),
                  ).map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
            )}
            {mode === "Create task" && (
              <>
                <Input
                  name="title"
                  aria-label="Task title"
                  required
                  maxLength={300}
                  placeholder="Task title"
                />
                <label className="block">
                  Due in your device time zone
                  <Input name="due" required type="datetime-local" />
                </label>
              </>
            )}
            {mode === "Buyer search" && (
              <>
                <Input
                  required
                  name="title"
                  maxLength={120}
                  aria-label="Search name"
                  placeholder="Search name"
                />
                <label className="block">
                  City
                  <Input name="city" required defaultValue="Calgary" />
                </label>
                <Input
                  name="area"
                  aria-label="Community"
                  placeholder="Community (exact name)"
                />
                <div className="flex gap-2">
                  <Input
                    type="number"
                    min="1"
                    name="min"
                    placeholder="Min CAD"
                    aria-label="Minimum price"
                  />
                  <Input
                    type="number"
                    min="1"
                    name="max"
                    placeholder="Max CAD"
                    aria-label="Maximum price"
                  />
                </div>
                <Input
                  type="number"
                  min="1"
                  name="beds"
                  placeholder="Minimum bedrooms"
                  aria-label="Minimum bedrooms"
                />
                <p>
                  Matches will appear in Buyer matching. Automatic emails stay
                  off.
                </p>
              </>
            )}
            <Button disabled={a.isPending}>
              {a.isPending
                ? "Saving…"
                : mode === "Buyer search"
                  ? "Save search without alerts"
                  : "Save"}
            </Button>
          </form>
        )}
        {a.isError && (
          <p role="alert" className="text-sm text-destructive">
            {apiErrorMessage(a.error)}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
