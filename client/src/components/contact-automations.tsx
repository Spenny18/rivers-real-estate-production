// One contact's action plans (server/automations.ts): the ones they're in,
// with a stop button, and a picker to start them on any plan that's switched on.

import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Workflow } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

interface Run {
  id: number;
  automationId: number;
  automationName: string;
  status: string; // active | approval | completed | stopped
  nextAt: string | null;
  stoppedReason: string | null;
  startedAt: string;
  lastDetail: string | null;
}

interface Plan {
  id: number;
  name: string;
  description: string | null;
  mode: "review" | "auto";
  steps: number;
  running: boolean;
}

const STATUS_LABEL: Record<string, string> = {
  active: "running",
  approval: "waiting for your approval",
  completed: "finished",
  stopped: "stopped",
};

function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { month: "short", day: "numeric" });
}

export function ContactAutomations({ fubId, contactName }: { fubId: string; contactName: string | null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = [`/api/admin/crm/contacts/${fubId}/automations`];
  const { data, isLoading } = useQuery<{ runs: Run[]; plans: Plan[] }>({ queryKey: key });
  const [picked, setPicked] = useState<string>("");
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ["/api/admin/automations"] });
  };

  const start = useMutation({
    mutationFn: async (id: number) => (await apiRequest("POST", `/api/admin/automations/${id}/enroll`, { contactFubId: fubId })).json(),
    onSuccess: (_r, id) => {
      const plan = data?.plans.find((p) => p.id === id);
      toast({
        title: `${contactName ?? "They"} ${contactName ? "is" : "are"} in “${plan?.name ?? "the plan"}”`,
        description: plan?.mode === "review" ? "Each message waits for your approval before it sends." : "Its steps run on their own.",
      });
      setPicked("");
      refresh();
    },
    onError: (e) => toast({ title: "Couldn't start the plan", description: apiErrorMessage(e), variant: "destructive" }),
  });
  const stop = useMutation({
    mutationFn: async (runId: number) => (await apiRequest("POST", `/api/admin/automation-runs/${runId}/stop`)).json(),
    onSuccess: refresh,
    onError: (e) => toast({ title: "Couldn't stop it", description: apiErrorMessage(e), variant: "destructive" }),
  });

  const runs = data?.runs ?? [];
  const live = runs.filter((r) => r.status === "active" || r.status === "approval");
  const past = runs.filter((r) => !(r.status === "active" || r.status === "approval")).slice(0, 3);
  const startable = (data?.plans ?? []).filter((p) => !p.running);
  const plan = startable.find((p) => String(p.id) === picked);

  return (
    <div className="space-y-2" data-testid="contact-automations">
      {isLoading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
      ) : live.length === 0 && past.length === 0 ? (
        <div className="text-[12.5px] text-muted-foreground">Not in any action plan.</div>
      ) : (
        <div className="space-y-1.5">
          {[...live, ...past].map((r) => (
            <div key={r.id} className="text-[12px] flex items-start justify-between gap-2">
              <div className="min-w-0">
                <Link href={`/admin/automations/${r.automationId}`} className="hover:underline underline-offset-2 truncate block">
                  {r.automationName}
                </Link>
                <div className="text-muted-foreground">
                  {STATUS_LABEL[r.status] ?? r.status} · since {day(r.startedAt)}
                  {r.status === "active" && r.nextAt ? ` · next step ${day(r.nextAt)}` : ""}
                  {r.status === "stopped" && r.stoppedReason ? ` · ${r.stoppedReason}` : ""}
                </div>
              </div>
              {(r.status === "active" || r.status === "approval") && (
                <button
                  type="button"
                  onClick={() => stop.mutate(r.id)}
                  disabled={stop.isPending}
                  className="text-[11px] underline underline-offset-2 text-muted-foreground hover:text-foreground shrink-0"
                  data-testid={`stop-run-${r.id}`}
                >
                  Stop
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {data && (data.plans.length === 0 ? (
        <div className="text-[11.5px] text-muted-foreground">
          No action plans are switched on.{" "}
          <Link href="/admin/automations" className="underline underline-offset-2">
            Set one up
          </Link>
        </div>
      ) : startable.length === 0 ? null : (
        <div className="space-y-1">
          <div className="flex gap-1.5">
            <select
              value={picked}
              onChange={(e) => setPicked(e.target.value)}
              className="flex-1 min-w-0 h-8 rounded-sm border border-border bg-background px-2 text-[12px]"
              data-testid="select-automation"
            >
              <option value="">Start an action plan…</option>
              {startable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              className="h-8 rounded-sm text-[11px]"
              disabled={!plan || start.isPending}
              onClick={() => plan && start.mutate(plan.id)}
              data-testid="button-start-automation"
            >
              {start.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : "Start"}
            </Button>
          </div>
          {plan && (
            <div className="text-[11px] text-muted-foreground flex gap-1">
              <Workflow className="h-3 w-3 mt-0.5 shrink-0" />
              <span>
                {plan.steps} step{plan.steps === 1 ? "" : "s"}.{" "}
                {plan.mode === "review" ? "Each message waits for your approval before it sends." : "Messages send on their own."}
                {plan.description ? ` ${plan.description}` : ""}
              </span>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
