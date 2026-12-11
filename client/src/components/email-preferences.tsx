// Which kinds of email a contact gets: community market reports, the
// newsletter, property alerts and appointment reminders, each on or off on its
// own. Shown in the CRM contact drawer. The contact changes the same switches
// themselves from the links in each email. Server: server/email-prefs.ts.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { apiErrorMessage, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

interface CategoryPref {
  key: string;
  label: string;
  description: string;
  subscribed: boolean;
  unsubscribedAt: string | null;
  blocked: string | null;
  notOnList?: boolean;
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" });
}

export function ContactEmailPreferences({ email }: { email: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = ["/api/admin/email-prefs", email.toLowerCase()];
  const { data, isLoading } = useQuery<{ categories: CategoryPref[] }>({
    queryKey: key,
    queryFn: async () => (await apiRequest("GET", `/api/admin/email-prefs?email=${encodeURIComponent(email)}`)).json(),
  });

  const set = useMutation({
    mutationFn: async (v: { category: string; subscribed: boolean }) =>
      (await apiRequest("PUT", "/api/admin/email-prefs", { email, ...v })).json(),
    onSuccess: (r: { categories: CategoryPref[] }) => {
      qc.setQueryData(key, r);
      // Alerts and reports show whether they'll send.
      qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).includes("/alerts") });
      qc.invalidateQueries({ queryKey: ["/api/admin/community-report-subs"] });
    },
    onError: (e) => toast({ title: "Couldn't change that", description: apiErrorMessage(e), variant: "destructive" }),
  });

  const toggle = (p: CategoryPref, on: boolean) => {
    // Turning something back on that they turned off, or adding them to the
    // newsletter, needs their say-so: ask first.
    if (on && p.unsubscribedAt && !confirm(`They unsubscribed from ${p.label.toLowerCase()} on ${day(p.unsubscribedAt)}. Only turn it back on if they've asked you to.`)) return;
    if (on && p.notOnList && !confirm(`Add ${email} to the ${p.label}? Only do this if they've agreed to get it.`)) return;
    set.mutate({ category: p.key, subscribed: on });
  };

  return (
    <div data-testid="contact-email-preferences">
      <div className="font-display text-[10px] tracking-[0.18em] text-muted-foreground mb-2">EMAIL PREFERENCES</div>
      {isLoading || !data ? (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      ) : (
        <div className="divide-y divide-border rounded-sm border border-border">
          {data.categories.map((p) => (
            <div key={p.key} className="flex items-center justify-between gap-3 px-3 py-2" data-testid={`email-pref-${p.key}`}>
              <div className="min-w-0">
                <div className="text-[13px]">{p.label}</div>
                <div className="text-[11px] text-muted-foreground">
                  {p.blocked
                    ? p.blocked
                    : p.subscribed
                      ? "Getting these"
                      : p.notOnList
                        ? "Not on the list"
                        : p.unsubscribedAt
                          ? `Unsubscribed ${day(p.unsubscribedAt)}`
                          : "Off"}
                </div>
              </div>
              <Switch
                checked={p.subscribed}
                disabled={!!p.blocked || set.isPending}
                onCheckedChange={(on) => toggle(p, on)}
                aria-label={`${p.label}: ${p.subscribed ? "on" : "off"}`}
              />
            </div>
          ))}
        </div>
      )}
      <p className="text-[11px] text-muted-foreground mt-1.5">
        Each email they get has a link to unsubscribe from that kind only, and to these preferences.
      </p>
    </div>
  );
}
