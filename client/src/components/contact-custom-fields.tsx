// A contact's custom field values, editable in place, plus "New custom field".
// On the inbox side panel and the CRM contact drawer.

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { CustomFieldsDialog } from "@/components/merge-field-picker";

interface ContactField {
  key: string;
  label: string;
  type: string;
  source: "fub" | "app";
  value: string | null;
  fubValue: string | null;
  appValue: string | null;
}

/**
 * The contact's custom fields (Birthday, Spouse name, ones added in the app),
 * the values behind {custom_…} merge fields. Filled-in ones show; Edit shows
 * them all. A value typed here wins over Follow Up Boss's. "New custom field"
 * adds a field for every contact, then opens the fields to fill it in.
 */
export function ContactCustomFields({ fubId }: { fubId: string }) {
  const qc = useQueryClient();
  const key = [`/api/admin/contacts/${fubId}/fields`];
  const { data = [] } = useQuery<ContactField[]>({ queryKey: key });
  const [editing, setEditing] = useState(false);
  const [managing, setManaging] = useState(false);
  const save = useMutation({
    mutationFn: async ({ field, value }: { field: string; value: string }) =>
      (await apiRequest("PUT", `/api/admin/contacts/${fubId}/fields/${encodeURIComponent(field)}`, { value })).json(),
    onSuccess: (rows: ContactField[]) => qc.setQueryData(key, rows),
  });
  const filled = data.filter((f) => f.value);
  const shown = editing ? data : filled;
  return (
    <div data-testid="contact-custom-fields">
      {shown.length === 0 && !editing ? (
        <div className="text-[12.5px] text-muted-foreground">Nothing filled in yet.</div>
      ) : (
        <div className="space-y-1.5">
          {shown.map((f) => (
            <div key={f.key} className="text-[12px]">
              <div className="text-muted-foreground flex items-center justify-between gap-2">
                <span className="truncate">{f.label}</span>
                {f.appValue && f.fubValue && <span className="text-[10px] shrink-0">edited here</span>}
              </div>
              {editing ? (
                <input
                  type={f.type === "date" ? "date" : f.type === "number" ? "number" : "text"}
                  defaultValue={f.value ?? ""}
                  onBlur={(e) => {
                    if (e.target.value !== (f.value ?? "")) save.mutate({ field: f.key, value: e.target.value });
                  }}
                  className="w-full h-7 rounded-sm border border-border bg-transparent px-2 text-[12px]"
                  data-testid={`contact-field-${f.key}`}
                />
              ) : (
                <div className="break-words">{f.type === "date" && f.value ? new Date(`${f.value.slice(0, 10)}T12:00:00`).toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" }) : f.value}</div>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="mt-2 flex gap-3 text-[11.5px]">
        <button type="button" onClick={() => setEditing(!editing)} className="flex items-center gap-1 underline underline-offset-2">
          <Pencil className="h-3 w-3" /> {editing ? "Done" : "Edit fields"}
        </button>
        <button type="button" onClick={() => setManaging(true)} className="flex items-center gap-0.5 underline underline-offset-2 text-muted-foreground" data-testid="new-custom-field">
          <Plus className="h-3 w-3" /> New custom field
        </button>
      </div>
      {managing && (
        <CustomFieldsDialog
          onClose={() => {
            setManaging(false);
            setEditing(true);
            qc.invalidateQueries({ queryKey: key });
          }}
        />
      )}
    </div>
  );
}
