// What the homes in a custom report say about value: what a third garage
// stall or a walkout seems to add, whether those homes sell closer to asking
// or faster, and where extra square footage stops paying. Worked out from the
// sales themselves (server/report-insights.ts), so it costs nothing to run.

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Lightbulb, Loader2 } from "lucide-react";
import { apiErrorMessage } from "@/lib/queryClient";

interface Insight {
  key: string;
  title: string;
  text: string;
  strength: "strong" | "moderate" | "weak";
  n: number;
  value: number | null;
}
interface InsightsResult {
  months: number;
  sales: number;
  medianPrice: number | null;
  withFeatureData: number;
  insights: Insight[];
  note: string | null;
}

const STRENGTH: Record<Insight["strength"], { label: string; tone: string; hint: string }> = {
  strong: { label: "Strong evidence", tone: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200", hint: "Plenty of sales and a consistent pattern." },
  moderate: { label: "Some evidence", tone: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200", hint: "A real pattern, but the sample is small or mixed." },
  weak: { label: "Weak evidence", tone: "bg-secondary text-muted-foreground", hint: "Could be chance. Treat as a hint, not a figure to quote." },
};

export function ReportInsights({ query }: { query: string }) {
  const [months, setMonths] = useState<12 | 24>(12);
  const [asked, setAsked] = useState(false);
  const res = useQuery<InsightsResult>({
    queryKey: [`/api/admin/market/reports/insights?${query}&months=${months}`],
    enabled: asked,
  });
  return (
    <div className="mt-3 rounded-sm border border-border" data-testid="report-insights">
      <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
        <Lightbulb className="w-4 h-4" />
        <span className="font-medium">Insights from these sales</span>
        <span className="text-muted-foreground">what each feature seems to add, and where size stops paying</span>
        <span className="ml-auto flex items-center gap-2 text-xs">
          <span className="flex gap-1">
            {([12, 24] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMonths(m)}
                className={`rounded-sm px-2 py-0.5 ${months === m ? "bg-foreground text-background" : "hover:bg-secondary"}`}
                data-testid={`button-insights-${m}`}
              >
                {m} months
              </button>
            ))}
          </span>
          <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => (asked ? res.refetch() : setAsked(true))} disabled={res.isFetching} data-testid="button-analyze">
            {res.isFetching ? <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" /> : <Lightbulb className="w-3.5 h-3.5 mr-1" />}
            {asked ? "Analyze again" : "Analyze these homes"}
          </Button>
        </span>
      </div>
      {asked && (
        <div className="border-t border-border px-4 py-3 text-sm">
          {res.error && <div className="text-destructive">{apiErrorMessage(res.error)}</div>}
          {res.data && (
            <>
              <div className="mb-2 text-xs text-muted-foreground">
                From {res.data.sales.toLocaleString()} sales in the last {res.data.months} months that this report counts
                {res.data.medianPrice ? `, median ${`$${Math.round(res.data.medianPrice).toLocaleString()}`}` : ""}. Dollar figures hold size, age, lot and the other
                features equal, so they estimate what the feature itself adds.
              </div>
              {res.data.note && <div className="mb-2 rounded-sm bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">{res.data.note}</div>}
              {res.data.insights.length === 0 && !res.data.note && <div className="text-muted-foreground">Nothing stands out in these sales.</div>}
              <ul className="grid gap-2 md:grid-cols-2">
                {res.data.insights.map((i) => (
                  <li key={i.key} className="rounded-sm border border-border px-3 py-2" data-testid={`insight-${i.key}`}>
                    <div className="mb-1 flex items-center gap-2">
                      <span className="font-medium">{i.title}</span>
                      <span className={`ml-auto rounded-sm px-1.5 py-px text-[10px] uppercase tracking-wide ${STRENGTH[i.strength].tone}`} title={STRENGTH[i.strength].hint}>
                        {STRENGTH[i.strength].label}
                      </span>
                    </div>
                    <div className="text-[13px] leading-relaxed text-muted-foreground">{i.text}</div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
