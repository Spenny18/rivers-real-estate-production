import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { apiErrorMessage, apiRequest } from "@/lib/queryClient";
import type { Cma, Candidate } from "../../../server/cma";

const number = (n: number) => Math.round(n).toLocaleString("en-CA");
const money = (n: number) => "$" + number(n);
const fraction = ({ sold, offered }: { sold: number; offered: number }) =>
  offered ? `${sold} of ${offered} (${Math.round((100 * sold) / offered)}%)` : "No sample";
const monthName = (n: number) => new Date(2000, n - 1, 1).toLocaleString("en-CA", { month: "long" });
const empty = {
  address: "",
  sqft: "",
  year: "",
  beds: "",
  city: "",
  community: "",
  id: "",
  priorPrice: null as number | null,
  min: "",
  max: "",
};
const fieldLabels = {
  address: "Subject address",
  city: "City",
  community: "Community",
  sqft: "Above-grade sq. ft.",
  year: "Year built",
  beds: "Bedrooms",
};

export function CmaBuilder({
  scope,
  onPick,
  onWest,
}: {
  scope: { name: string; kind: string; cls: string; filters: unknown; city: string | null } | null;
  onPick: (candidate: Candidate) => void;
  onWest: () => void;
}) {
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [fields, setFields] = useState<typeof empty | null>(null);
  const [report, setReport] = useState<Cma | null>(null);
  const results = useQuery<Candidate[]>({
    queryKey: [`/api/admin/market/cma/subjects?q=${encodeURIComponent(term)}`],
    enabled: term.length >= 3,
    staleTime: 0,
  });
  const generate = useMutation({
    mutationFn: async () => {
      if (!fields || !scope) throw new Error("Select a subject and comparison area first.");
      const subject = {
        ...fields,
        sizeBand:
          fields.min || fields.max
            ? [Number(fields.min.replace(/,/g, "")), Number(fields.max.replace(/,/g, ""))]
            : undefined,
        sqft: Number(fields.sqft.replace(/,/g, "")),
        year: fields.year ? Number(fields.year) : null,
        beds: fields.beds ? Number(fields.beds) : null,
      };
      const response = await apiRequest("POST", "/api/admin/market/cma", { ...scope, subject });
      return (await response.json()) as Cma;
    },
    onSuccess: setReport,
  });
  return (
    <section className="rounded-lg border p-5 space-y-4">
      <h2 className="text-xl font-semibold">Comparative market analysis</h2>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setTerm(search.trim());
        }}
      >
        <Input
          className="flex-1 min-w-48"
          aria-label="Subject MLS number or address"
          placeholder="Search by MLS number or street address"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setTerm("");
          }}
        />
        <Button disabled={search.trim().length < 3}>Find property</Button>
        <Button
          variant="outline"
          type="button"
          onClick={() => {
            setFields(empty);
            setTerm("");
          }}
        >
          Enter manually
        </Button>
      </form>
      {term && (
        <div className="max-h-56 overflow-auto divide-y text-sm">
          {results.isFetching && "Searching MLS history…"}
          {results.error && apiErrorMessage(results.error)}
          {results.data?.length === 0 && "No matching records. Try a shorter address or enter the home manually."}
          {results.data?.map((r) => (
            <button
              type="button"
              className="w-full text-left p-2 hover:bg-muted"
              key={r.id}
              onClick={() => {
                setFields({
                  address: r.address,
                  city: r.city ?? "",
                  community: r.community ?? "",
                  id: r.id,
                  priorPrice: r.sold,
                  min: "",
                  max: "",
                  sqft: String(r.sqft ?? ""),
                  year: String(r.year ?? ""),
                  beds: String(r.beds ?? ""),
                });
                setTerm("");
                setSearch("");
                onPick(r);
              }}
            >
              <strong>{r.address}</strong> · {r.city} · {r.id} · {r.status} {r.date} {r.sold ? money(r.sold) : ""}{" "}
              · {r.sqft ? number(r.sqft) + " sq ft" : "Size unknown"}
            </button>
          ))}
        </div>
      )}
      {fields && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            {(Object.keys(fieldLabels) as Array<keyof typeof fieldLabels>).map((k) => (
              <label key={k} className="text-sm">
                {fieldLabels[k]}
                <Input value={fields[k]} onChange={(e) => setFields({ ...fields, [k]: e.target.value })} />
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-end gap-3 text-sm">
            <label>
              Comparable size from (ft²)
              <Input
                value={fields.min}
                placeholder="Subject −20%"
                onChange={(e) => setFields({ ...fields, min: e.target.value })}
              />
            </label>
            <label>
              To (ft²)
              <Input
                value={fields.max}
                placeholder="Subject +20%"
                onChange={(e) => setFields({ ...fields, max: e.target.value })}
              />
            </label>
            <span className="pb-2 text-muted-foreground">Fill both limits or leave both blank.</span>
          </div>
          <p className="text-sm text-muted-foreground">
            {scope
              ? `Comparing with ${scope.name} · ${scope.cls.replace("_", " ")}.`
              : "Choose a comparison area below."}{" "}
            Adjust the report filters and included homes below before generating.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={generate.isPending || !scope || !fields.address || !fields.sqft}
              onClick={() => generate.mutate()}
            >
              {generate.isPending ? "Analysing…" : "Generate CMA"}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                onWest();
                const area = Number(fields.sqft.replace(/,/g, ""));
                if (area >= 3000 && area <= 4000) setFields({ ...fields, min: "3000", max: "4000" });
              }}
            >
              Use Upper West Side filters
            </Button>
          </div>
          {generate.error && (
            <p role="alert" className="text-destructive">
              {apiErrorMessage(generate.error)}
            </p>
          )}
        </>
      )}
      {report && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setReport(null);
          }}
        >
          <DialogContent className="cma-print max-w-4xl max-h-[92vh] overflow-y-auto" aria-describedby={undefined}>
            <CmaReport data={report} />
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

function SoldChart({ data, target }: { data: Cma; target: number | null }) {
  const { comps, subject, fit } = data;
  const scenario = target ? target / subject.sqft : null;
  const rate = fit && fit.subject.rate > 0 ? fit.subject.rate : null;
  const xs = [subject.sqft, ...comps.map((c) => c.sqft)];
  const ys = comps.map((c) => c.rate);
  if (fit) ys.push(fit.left.rate, fit.right.rate);
  if (rate) ys.push(rate);
  if (scenario) ys.push(scenario);
  const domain = (values: number[]) => {
    const lo = Math.min(...values),
      hi = Math.max(...values);
    const margin = Math.max(5, (hi - lo) * 0.18, hi * 0.025);
    return [lo < 0 ? lo - margin : Math.max(0, lo - margin), hi + margin];
  };
  const [left, right] = domain(xs);
  const [bottom, top] = domain(ys);
  const x = (n: number) => 74 + ((n - left) / (right - left)) * 646;
  const y = (n: number) => 258 - ((n - bottom) / (top - bottom)) * 220;
  const sx = x(subject.sqft);
  const sy = rate ? y(rate) : 38;
  const edge = fit && (subject.sqft < fit.left.sqft ? fit.left : fit.right);
  return (
    <svg
      viewBox="0 0 760 314"
      className="w-full min-w-[540px] print:max-h-[260px]"
      role="img"
      aria-label="Sold price per square foot by above-grade size. The solid line fits only sold homes. Dotted guides locate the subject at the fitted rate."
    >
      <text x="14" y="19" fill="currentColor" fontSize="13">
        Sold $ / sq. ft.
      </text>
      {[0, 1, 2, 3, 4].map((i) => {
        const a = bottom + ((top - bottom) * i) / 4,
          b = left + ((right - left) * i) / 4;
        return (
          <g key={i} fill="currentColor" fontSize="12">
            <line x1="74" x2="720" y1={y(a)} y2={y(a)} stroke="currentColor" opacity=".14" />
            <text x="64" y={y(a) + 4} textAnchor="end">
              {money(a)}
            </text>
            <text x={x(b)} y="278" textAnchor="middle">
              {number(b)}
            </text>
          </g>
        );
      })}
      <text x="395" y="304" textAnchor="middle" fill="currentColor" fontSize="13">
        Above-grade area (sq. ft.)
      </text>
      {fit && (
        <line
          x1={x(fit.left.sqft)}
          y1={y(fit.left.rate)}
          x2={x(fit.right.sqft)}
          y2={y(fit.right.rate)}
          stroke="#147a70"
          strokeWidth="2.5"
        />
      )}
      {fit?.outside && edge && rate && (
        <line
          x1={x(edge.sqft)}
          y1={y(edge.rate)}
          x2={sx}
          y2={sy}
          stroke="#147a70"
          strokeWidth="2"
          strokeDasharray="6 4"
        />
      )}
      <g stroke="#d36b22" strokeWidth="2.5" strokeDasharray="1 6" strokeLinecap="round">
        <line x1={sx} x2={sx} y1="38" y2="258" />
        {rate && <line x1="74" x2="720" y1={sy} y2={sy} />}
      </g>
      {comps.map((c, i) => (
        <g key={c.id}>
          <title>
            {c.address} · {money(c.sale)} · {money(c.rate)}/sq. ft.
          </title>
          <circle cx={x(c.sqft)} cy={y(c.rate)} r="11" fill="#09695e" stroke="white" />
          <text x={x(c.sqft)} y={y(c.rate) + 4} textAnchor="middle" fontSize="12" fill="white">
            {i + 1}
          </text>
        </g>
      ))}
      {rate && (
        <path d={`M${sx} ${sy - 10}l10 10 -10 10 -10 -10Z`} fill="#d36b22" stroke="white" strokeWidth="2" />
      )}
      {scenario && (
        <circle cx={sx} cy={y(scenario)} r="13" stroke="#64748b" fill="none" strokeWidth="2.5">
          <title>Test sale price · {money(scenario)}/ft²</title>
        </circle>
      )}
      <text
        x={Math.max(145, sx)}
        y="19"
        fill="#bf6020"
        textAnchor={sx > 610 ? "end" : sx < 240 ? "start" : "middle"}
        fontSize="13"
        fontWeight="bold"
      >
        Subject · {number(subject.sqft)} ft² {rate && "· " + money(rate) + "/ft²"}
      </text>
    </svg>
  );
}

export function CmaReport({ data: d }: { data: Cma }) {
  const [price, setPrice] = useState("");
  const value = Number(price.replace(/[$,\s]/g, ""));
  const scenario = value > 0 && value <= 100000000 ? value : null;
  const fittedPrice = d.fit && d.fit.subject.rate > 0 ? d.fit.subject.rate * d.subject.sqft : null;
  const target = price.trim() ? scenario : d.estimate;
  const peak = Math.max(1, ...d.months.map((m) => m.count));
  const years = [d.months.slice(0, 12), d.months.slice(12)];
  const rates = d.comps.map((c) => c.rate).sort((a, b) => a - b);
  const quantile = (p: number) => {
    const i = p * (rates.length - 1),
      lo = Math.floor(i);
    return money((rates[lo] + (i - lo) * (rates[Math.ceil(i)] - rates[lo])) * d.subject.sqft);
  };
  const supported = d.upcoming.filter((m) => m.offered >= 5);
  const best = [...supported].sort((a, b) => b.sold / b.offered - a.sold / a.offered)[0];
  return (
    <article className="space-y-4 text-sm min-w-0">
      <style>{`
      .cma-print table{width:100%;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
      .cma-print :is(td,th){padding:6px 4px;border-bottom:1px solid #8998a733}
      .cma-print :is(td,th):first-child{text-align:left}
      @media print {
        body:has(.cma-print) > :not(.cma-print) {display:none!important}
        body:has(.cma-print){overflow:visible!important;height:auto!important}
        .cma-print{position:static!important;transform:none!important;display:block!important;overflow:visible!important;max-height:none!important;border:none!important;box-shadow:none!important;padding:0!important;color:black;background:white;font-size:10pt;print-color-adjust:exact}
        .cma-print button{display:none!important}
        .cma-print .overflow-auto{overflow:visible}
        .cma-print article{font-size:10pt}
        .cma-print .cma-next{break-before:page}
        .cma-print table{font-size:8.5pt;white-space:normal}
        .cma-print :is(td,th){padding:3px}
        .cma-print .space-y-4 > *+*{margin-top:9px}
        .cma-print .cma-next{margin-top:0}
        .cma-print svg{min-width:0}
      }`}</style>
      <div className="flex justify-between items-center mr-6">
        <span className="uppercase text-xs tracking-widest">Comparative market analysis · {d.end}</span>
        <Button variant="outline" onClick={() => window.print()}>
          Print / Save PDF
        </Button>
      </div>
      <DialogTitle className="text-2xl font-display">
        {d.subject.address} {d.subject.city}
      </DialogTitle>
      <p>
        {[
          d.subject.id,
          number(d.subject.sqft) + " sq. ft.",
          d.subject.year && "Built " + d.subject.year,
          d.subject.beds && d.subject.beds + " beds",
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <div className="border-y py-3 grid sm:grid-cols-2 gap-3">
        <div>
          <p className="text-muted-foreground">Median $/ft² applied to subject</p>
          <strong className="text-2xl">{d.estimate ? money(d.estimate) : "Under 3 sales"}</strong>
          {d.estimate && (
            <p>
              Middle 50% of rates applied to subject · {quantile(0.25)} to {quantile(0.75)}
            </p>
          )}
        </div>
        <div>
          <label className="print:hidden">
            Test a sale price (CAD)
            <Input
              placeholder={d.estimate ? money(d.estimate) : "Enter target price"}
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
          </label>
          {d.subject.priorPrice && (
            <button
              type="button"
              className="underline text-xs"
              onClick={() => setPrice(String(d.subject.priorPrice))}
            >
              Use previous sale · {money(d.subject.priorPrice)}
            </button>
          )}
          {target ? (
            <p className="font-semibold">
              {price.trim() ? "Target" : "Median estimate"} · {money(target)} · {money(target / d.subject.sqft)}
              /ft²
            </p>
          ) : (
            <p className="print:hidden">Enter a positive price up to $100 million to plot a scenario.</p>
          )}
        </div>
      </div>
      {target && d.saleToList && (
        <p>
          At the comparable sales’ median of {(100 * d.saleToList).toFixed(1)}% of final asking price, a{" "}
          {money(target)} sale implies an asking price near{" "}
          <strong>{money(Math.round(target / d.saleToList / 1000) * 1000)}</strong>.
        </p>
      )}
      <h3 className="text-lg font-semibold">
        Best comparable sales · {d.six} to {d.end}
      </h3>
      <p className="text-muted-foreground">{[d.area, d.propertyType, ...d.filters].join(" · ")}</p>
      {d.comps.length ? (
        <div className="overflow-auto">
          <div className="mb-2">
            {d.fit ? (
              <>
                <strong className="text-teal-700 dark:text-teal-300">
                  Line of best fit · {d.comps.length} sales
                </strong>
                {fittedPrice ? (
                  <>
                    {" "}
                    · At {number(d.subject.sqft)} ft²,{" "}
                    <strong>
                      {money(d.fit.subject.rate)}/ft² · {money(fittedPrice)}
                    </strong>
                  </>
                ) : (
                  " · No positive fitted value at this size."
                )}
                {d.fit.outside &&
                  " The subject is outside the sold size range. The dashed extension is an extrapolation."}
                {d.comps.length < 5 && " Small sample. A single sale can shift this line substantially."}
              </>
            ) : (
              "The line requires sales at two or more different sizes."
            )}
            {scenario && (
              <p>
                Open circle · Test price {money(scenario)}
                {fittedPrice &&
                  ` (${(Math.abs(scenario / fittedPrice - 1) * 100).toFixed(1)}% ${scenario >= fittedPrice ? "above" : "below"} the fit)`}
              </p>
            )}
          </div>
          <SoldChart data={d} target={scenario} />
          <table>
            <thead>
              <tr>
                {["Sold home", "MLS", "Sale date", "Sq. ft.", "Beds", "Built", "Sale price", "$/ft²"].map((v) => (
                  <th key={v}>{v}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.comps.map((r, i) => (
                <tr key={r.id}>
                  <td>
                    {i + 1}. {r.address || r.community}
                  </td>
                  <td>{r.id}</td>
                  <td>{r.end}</td>
                  <td>{number(r.sqft)}</td>
                  <td>{r.beds ?? "–"}</td>
                  <td>{r.year ?? "–"}</td>
                  <td>{money(r.sale)}</td>
                  <td>{money(r.rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>
          No qualifying six-month sales with usable area. Broaden the report filters or include another sold home.
        </p>
      )}
      <p className="text-muted-foreground text-xs">
        Up to eight distinct sales from {number(d.minSize)} to {number(d.maxSize)} sq. ft., ranked by area,
        community, age, bedrooms and recency. Manually added sales take priority and may fall outside the size
        band. Dotted guides show the subject. Review views, condition and lot differences before setting a price.
      </p>
      <section className="cma-next space-y-4">
        {d.featureData && d.featureData.known < d.featureData.total && (
          <p className="font-medium">
            Partial feature history · {d.featureData.known} of {d.featureData.total} otherwise eligible sales have
            recorded feature details. Filters can undercount older sales.
          </p>
        )}
        <h3 className="text-xl font-semibold">Sales volume · {d.subject.address}</h3>
        <p>
          {d.start} through {d.end} · {d.active} active homes of similar size · Pillar 9
        </p>
        {(!d.history.earliest || d.history.earliest > d.start) && (
          <p>Partial history. Earliest available sale {d.history.earliest ?? "unknown"}.</p>
        )}
        {years.map((year) => (
          <div key={year[0].from}>
            <p className="font-semibold">
              {year[0].from} to {year[11].through} · {year.reduce((n, m) => n + m.count, 0)} sold ·{" "}
              {money(year.reduce((n, m) => n + m.dollars, 0))}
            </p>
            <div className="grid grid-cols-12 gap-1 text-center text-xs">
              {year.map((m) => (
                <div key={m.from} title={`${m.from} to ${m.through} · ${m.similar} similar · ${money(m.dollars)}`}>
                  <div className="h-24 flex flex-col justify-end items-center">
                    {m.count}
                    <div
                      className="w-3/4 bg-slate-300 flex flex-col justify-end"
                      style={{ height: (70 * m.count) / peak }}
                    >
                      <div className="bg-teal-700" style={{ height: (70 * m.similar) / peak }} />
                    </div>
                  </div>
                  {m.through.slice(5, 7)}/{m.through.slice(2, 4)}
                </div>
              ))}
            </div>
          </div>
        ))}
        <p className="text-xs">
          Rolling months labelled by end month. Teal shows sales from {number(d.minSize)} to {number(d.maxSize)}{" "}
          sq. ft.. Grey shows other sales.
        </p>
        <h3 className="text-lg font-semibold">Share of homes offered that sold</h3>
        <table>
          <thead>
            <tr>
              <th>Period</th>
              <th>All matches</th>
              <th>Similar size</th>
            </tr>
          </thead>
          <tbody>
            {d.windows.map((w) => (
              <tr key={w.from}>
                <td>{w.months ? w.months + " months" : "30 days"}</td>
                <td>{fraction(w.all)}</td>
                <td>{fraction(w.similar)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-xs">
          Each address counts once per period, including active homes and recent removals with unconfirmed
          outcomes. The subject is excluded. Earlier listing attempts outside the available history may be missing.
        </p>
        <h3 className="text-lg font-semibold">Time to sell after first listing</h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {d.horizons.map((h) => (
            <div key={h.days}>
              By day {h.days}
              <br />
              <strong>{fraction(h)}</strong>
            </div>
          ))}
        </div>
        <p className="text-xs">
          Similar-sized homes first seen in this window with a full year of follow-up. Counts elapsed calendar days
          across relistings.
        </p>
        <h3 className="text-lg font-semibold">Listing timing · sold within 90 days</h3>
        <div className="grid grid-cols-3 gap-2">
          {d.upcoming.map((m) => (
            <div key={m.month}>
              {monthName(m.month)}
              <br />
              <strong>{fraction(m)}</strong>
            </div>
          ))}
        </div>
        <p>
          {supported.length >= 2 &&
          best.sold &&
          supported.filter((m) => m.sold / m.offered === best.sold / best.offered).length === 1
            ? monthName(best.month) + " had the highest observed rate among months with at least five launches."
            : "Too little evidence to favour a single launch month."}{" "}
          Based on past launches of similar-sized homes with 90 days of follow-up.
        </p>
        <p className="text-xs text-muted-foreground">
          Sold history last synced {d.history.sync ?? "unknown"} · Calgary dates · CAD
        </p>
      </section>
    </article>
  );
}
