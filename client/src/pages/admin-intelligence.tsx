import { parsePriceRange } from "@shared/market-price";
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  ArrowUpRight,
  RefreshCw,
  LockKeyhole,
  House,
  Users,
  BriefcaseBusiness,
  ScanSearch,
} from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { formatPrice as money } from "@/lib/format";
import {
  ContactActions,
  TaskActions,
  type ActionTarget,
} from "@/components/intelligence-actions";
import type { intelligence, market } from "../../../server/intelligence-data";
type Report = ReturnType<typeof intelligence>;
type Person = Report["queue"][number];
type Property = Report["newest"][number];
const url = "/api/admin/intelligence";
const saleTypes = [
  ["apartment", "Apartment"],
  ["row", "Townhouse"],
  ["semi_detached", "Semi-detached"],
  ["detached", "Detached"],

  ["n", "Residential total"],
] as const;
const additionalTypes = [
  ["mobile", "Mobile homes"],
  ["multiFamily", "Multi-family"],
  ["land", "Land"],
  ["commercial", "Commercial"],
  ["rental", "Rentals"],
  ["agriculture", "Agricultural"],
  ["unclassified", "Unclassified"],
] as const;
type SaleType = (typeof saleTypes)[number][0];

const districtNames: Record<string, string> = {
  "CAL Zone CC": "City Centre",
  "CAL Zone N": "North",
  "CAL Zone NE": "North East",
  "CAL Zone NW": "North West",
  "CAL Zone S": "South",
  "CAL Zone SE": "South East",
  "CAL Zone E": "East",
  "CAL Zone W": "West",
};
const districtName = (code: string) => districtNames[code] ?? code;

const tabs = [
  "Morning briefing",
  "Lead intelligence",
  "Buyer matching",
  "Market intelligence",
  "Deal intelligence",
];
const date = (v: string, time = false) =>
  v
    ? new Date(v.length === 10 ? v + "T12:00:00Z" : v).toLocaleString("en-CA", {
        timeZone: "America/Edmonton",
        month: "short",
        day: "numeric",
        year: "numeric",
        ...(time ? { hour: "numeric", minute: "2-digit" } : {}),
      })
    : "No date";
const group = (p: Person) =>
  p.direction === "inbound" && p.days < 7
    ? "Recent inbound"
    : p.stage?.toLowerCase() === "active client"
      ? "Active clients"
      : p.stage.startsWith("B -")
        ? "Warm"
        : "Hot";
function Panel({
  title,
  sub,
  children,
  action,
}: {
  title: string;
  sub: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Card className="p-5 min-w-0">
      <div className="flex justify-between items-start gap-2">
        <h2 className="font-semibold text-lg">{title}</h2>
        {action}
      </div>
      <p className="text-xs text-muted-foreground mt-1 mb-4">{sub}</p>
      {Array.isArray(children) && !children.length ? (
        <p className="text-sm text-muted-foreground">
          No records in this view.
        </p>
      ) : (
        children
      )}
    </Card>
  );
}
function Row({
  title,
  sub,
  detail,
}: {
  title: ReactNode;
  sub: ReactNode;
  detail: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-t py-3 text-sm">
      <div className="min-w-0 break-words">
        <div className="font-medium">{title}</div>
        <div className="text-xs text-muted-foreground mt-1">{sub}</div>
      </div>
      <div className="text-right text-xs shrink-0 max-w-[44%]">{detail}</div>
    </div>
  );
}
function Check({ id, close }: { id: string; close: () => void }) {
  const {
    data: x,
    isFetching,
    error,
  } = useQuery<Record<string, string>>({
    queryKey: [url, "listing", id],
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogTitle>Pillar 9 · {id}</DialogTitle>
        <DialogDescription>Direct MLS verification</DialogDescription>
        {isFetching ? (
          "Checking live status…"
        ) : error || !x ? (
          "No verified result. Check the MLS number or try again later."
        ) : (
          <>
            <Row
              title={x.UnparsedAddress}
              sub="Current status"
              detail={x.StandardStatus}
            />
            <Row title="List price" sub="CAD" detail={money(+x.ListPrice)} />
            {x.CloseDate && (
              <Row
                title="Sale"
                sub={date(x.CloseDate)}
                detail={
                  Number(x.ClosePrice) > 0
                    ? money(+x.ClosePrice)
                    : "Unavailable"
                }
              />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
export default function Intelligence() {
  const [saleType, setSaleType] = useState<SaleType>("n");
  const [target, setTarget] = useState<ActionTarget | null>(null);
  const [tab, setTab] = useState(0),
    [filter, setFilter] = useState("All"),
    [term, setTerm] = useState(""),
    [id, setId] = useState(""),
    [lookup, setLookup] = useState("");
  const {
    data: d,
    isFetching,
    error,
    refetch,
  } = useQuery<Report>({
    queryKey: [url],
    retry: false,
    staleTime: 60000,
    gcTime: 0,
  });
  const [district, setDistrict] = useState("");
  const [community, setCommunity] = useState("");
  const [low, setLow] = useState("");
  const [high, setHigh] = useState("");
  const [prices, setPrices] = useState({ minPrice: "", maxPrice: "" });
  const range = parsePriceRange(low.trim(), high.trim());
  const priced = Boolean(prices.minPrice || prices.maxPrice);
  const filtered = tab === 3 && Boolean(district || community || priced);
  const priceLabel = [
    prices.minPrice && "from " + money(Number(prices.minPrice)),
    prices.maxPrice && "up to " + money(Number(prices.maxPrice)),
  ]
    .filter(Boolean)
    .join(" ");

  const area = filtered ? community || districtName(district) : "Calgary";
  const local = useQuery<ReturnType<typeof market>>({
    queryKey: [
      url +
        "/market?" +
        new URLSearchParams({ district, community, ...prices }),
    ],
    enabled: filtered,
    staleTime: 60000,
    retry: false,
  });
  const areas = d?.areas ?? [];
  const districts = Array.from(
    new Set(areas.map((a) => a.district).filter(Boolean)),
  ).sort((a, b) => districtName(a).localeCompare(districtName(b)));
  const communities = Array.from(
    new Set(
      areas
        .filter((a) => !district || a.district === district)
        .map((a) => a.community)
        .filter(Boolean),
    ),
  ).sort((a, b) => a.localeCompare(b));
  const busy = isFetching || local.isFetching;
  const change = (i: number) => {
    setTab(i);
    document.querySelector("main")?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  };
  const jump = (i: number, label: string) => (
    <button
      className="text-xs font-semibold hover:underline flex items-center gap-1"
      onClick={() => change(i)}
    >
      {label}
      <ArrowUpRight size={14} />
    </button>
  );
  const verify = (m: string) =>
    m && (
      <button
        className="mt-1 underline underline-offset-2"
        onClick={() => setId(m)}
      >
        Check {m}
      </button>
    );
  const properties = (rows: Property[], cut = false) =>
    rows.map((x) => (
      <Row
        key={x.mls}
        title={x.address || x.mls}
        sub={[x.area, x.type, x.beds + " bd", x.baths + " ba", x.listed]
          .filter(Boolean)
          .join(" · ")}
        detail={
          <>
            <strong>{money(x.price)}</strong>
            {cut && <div>↓ {money((x.was || 0) - x.price)}</div>}
            <div>{verify(x.mls)}</div>
          </>
        }
      />
    ));
  const person = (p: Person) => (
    <Row
      key={p.id}
      title={
        <Link
          className="hover:underline"
          href={"/admin/crm?contact=" + encodeURIComponent(p.contact)}
        >
          {p.name || "Contact " + p.id} ↗
        </Link>
      }
      sub={[p.stage, p.direction, p.kind].filter(Boolean).join(" · ")}
      detail={
        <>
          <span className="bg-muted rounded-full py-1 px-2">{group(p)}</span>
          <div className="mt-2 text-muted-foreground">{date(p.atime)}</div>
          <button
            className="font-semibold underline mt-1"
            onClick={() => setTarget({ contact: p.contact })}
          >
            Actions
          </button>
        </>
      }
    />
  );
  const direct = (
    <Panel
      title="Verify an MLS number"
      sub="Check current status directly with Pillar 9."
    >
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setId(lookup.toUpperCase());
        }}
      >
        <Input
          aria-label="MLS number"
          required
          pattern="[a-zA-Z0-9]{4,18}"
          placeholder="MLS number"
          value={lookup}
          onChange={(e) => setLookup(e.target.value.trim())}
        />
        <Button>Verify</Button>
      </form>
    </Panel>
  );
  function content(r: Report) {
    const inbound = r.queue.filter((p) => group(p) === "Recent inbound").length;
    const metrics = [
      {
        label: "Recent inbound",
        value: inbound,
        sub: "Latest contact in 7 days",
        icon: Users,
      },
      {
        label: "Saved searches",
        value: r.searches.length,
        sub: "Review matching homes",
        icon: ScanSearch,
      },
      {
        label: "Active Calgary homes",
        value: r.inventory.n,
        sub: (r.inventory.fresh || 0) + " listed in 7 days",
        icon: House,
      },
      {
        label: "Active deals",
        value: r.deals.length,
        sub: r.tasks.length + " open CRM tasks / appointments",
        icon: BriefcaseBusiness,
      },
    ];
    const byDay = new Map(r.series.map((x) => [x.day, x]));
    const days = Array.from({ length: 28 }, (_, i) => {
      const day = new Date(Date.parse(r.today) - (27 - i) * 86400000)
        .toISOString()
        .slice(0, 10);
      return { day, counts: byDay.get(day) };
    });
    const total = (key: SaleType, start = 0, end = 28) =>
      days
        .slice(start, end)
        .reduce((sum, d) => sum + (d.counts?.[key] ?? 0), 0);
    const hasBreakdown = r.series.every((d) => d.apartment !== undefined);
    const rows = saleTypes;
    const active =
      tab === 3 && hasBreakdown
        ? rows.find(([key]) => key === saleType)
        : undefined;
    const selected = active?.[0] ?? "n";
    const bars = days.map(({ day, counts }) => ({
      day,
      n: counts?.[selected] ?? 0,
    }));
    const max = Math.max(...bars.map((x) => x.n));
    const inventoryTable = (
      types: typeof saleTypes | typeof additionalTypes,
      caption: string,
    ) => (
      <>
        <table
          aria-label={caption}
          className="w-full text-right text-xs sm:text-sm tabular-nums"
        >
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="text-left pl-2 pb-2 font-medium">
                Type
              </th>
              <th scope="col" className="pb-2 font-medium">
                Active
                <br />
                listings
              </th>
              <th scope="col" className="pb-2 font-medium">
                Sales
                <br />
                30 days
              </th>
              <th scope="col" className="pb-2 pr-2 font-medium">
                Months
                <br />
                of supply
              </th>
            </tr>
          </thead>
          <tbody>
            {types.map(([key, label]) => {
              const activeCount = r.inventory[key];
              const sales = r.sales30[key];
              if (key === "unclassified" && !activeCount && !sales) return null;
              const city = key === "n";
              return (
                <tr
                  key={key}
                  className={
                    city ? "border-t bg-muted font-semibold" : "border-t"
                  }
                >
                  <th
                    scope="row"
                    className={`py-3 pl-2 text-left ${city ? "font-semibold" : "font-medium"}`}
                  >
                    {label}
                  </th>
                  <td>{activeCount.toLocaleString("en-CA")}</td>
                  <td>{sales.toLocaleString("en-CA")}</td>
                  <td className="pr-2 font-semibold">
                    {sales ? (activeCount / sales).toFixed(1) : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {types.some(
          ([key]) =>
            r.sales30[key] === 0 &&
            (key !== "unclassified" || r.inventory.unclassified > 0),
        ) && (
          <p className="mt-3 text-xs text-muted-foreground">
            — No closed sales in this period.
          </p>
        )}
      </>
    );
    const chart = (
      <Panel
        title={area + " residential sales"}
        sub={`${selected === "n" ? "Closed sales" : active?.[1] + " sales"} by day · 28 days including today`}
        action={!tab && jump(3, "Market")}
      >
        <div className="text-3xl font-serif">
          {total(selected, 21)}{" "}
          <span className="text-xs font-sans text-muted-foreground">
            last 7 days · {total(selected, 14, 21)} prior week
          </span>
        </div>
        <div className="flex h-32 gap-1 items-end mt-4 border-b">
          {bars.map((x, i) => (
            <div
              key={x.day}
              title={x.day + " · " + x.n + " sales"}
              className={
                "flex-1 rounded-t-sm " +
                (i < 21 ? "bg-foreground/25" : "bg-foreground")
              }
              style={{ height: (max ? (x.n / max) * 100 : 0) + "%" }}
            />
          ))}
        </div>
        <div className="flex justify-between text-xs text-muted-foreground mt-2">
          <span>{days[0].day}</span>
          <span>Peak {max}</span>
          <span>{r.today}</span>
        </div>
        {tab === 3 && hasBreakdown && (
          <div className="mt-5 border-t pt-4">
            <h3 className="text-sm font-semibold">Sales by property type</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Select a row to chart its daily sales.
            </p>
            <table
              className="mt-3 w-full text-right text-xs sm:text-sm tabular-nums"
              aria-label="City of Calgary closed sales"
            >
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="text-left py-2 pl-2 font-medium">
                    Type
                  </th>
                  <th scope="col" className="font-medium">
                    Last 7 days
                  </th>
                  <th scope="col" className="font-medium">
                    Prior week
                  </th>
                  <th scope="col" className="pr-2 font-medium">
                    28 days
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([key, label]) => (
                  <tr
                    key={key}
                    onClick={() => setSaleType(key)}
                    className={`cursor-pointer border-t hover:bg-muted ${selected === key ? "bg-muted" : ""} ${key === "n" ? "font-semibold" : ""}`}
                  >
                    <th scope="row" className="text-left font-medium">
                      <button
                        type="button"
                        aria-pressed={selected === key}
                        onClick={() => setSaleType(key)}
                        className="flex items-center gap-2 py-3 pl-2 text-left"
                      >
                        <span
                          aria-hidden
                          className={`size-2 shrink-0 rounded-full border border-foreground/40 ${selected === key ? "bg-foreground" : ""}`}
                        />
                        {label}
                      </button>
                    </th>
                    <td>{total(key, 21)}</td>
                    <td>{total(key, 14, 21)}</td>
                    <td className="pr-2">{total(key)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-4 text-xs">
          Today is partial · Latest sold record sync{" "}
          {date(r.sold.updated, true)}
        </div>
      </Panel>
    );
    const tasks = (
      <Panel
        title="Tasks and appointments"
        sub="Open CRM items, earliest due first."
      >
        {r.tasks.map((x, i) => (
          <Row
            key={i}
            title={x.title}
            sub={x.name}
            detail={
              <>
                {date(x.due_at, true)}
                {x.kind === "task" && <TaskActions task={x} />}
              </>
            }
          />
        ))}
      </Panel>
    );
    const deals = (
      <Panel
        title="Active transactions"
        sub="Ordered by last update. Confirm contractual deadlines in the deal documents."
        action={!tab && jump(4, "Deals")}
      >
        {r.deals.map((x) => (
          <Row
            key={x.id}
            title={
              <Link className="hover:underline" href={"/admin/deals/" + x.id}>
                {x.title} ↗
              </Link>
            }
            sub={[x.kind, x.address].filter(Boolean).join(" · ")}
            detail={
              <>
                Updated {date(x.updated_at)}
                <div>{verify(x.mls)}</div>
              </>
            }
          />
        ))}
      </Panel>
    );
    const searches = r.searches.map((s) => {
      const criteria = Object.entries(JSON.parse(s.filters))
        .filter(([, v]) => v && v !== "any")
        .map(
          ([k, v]) =>
            k.replace(/([A-Z])/g, " $1") +
            " " +
            (k.includes("Price") ? money(Number(v)) : String(v)),
        )
        .join(" · ");
      return (
        <Panel
          key={s.id}
          title={(s.name || "Account") + " · Search " + s.id}
          sub={criteria || "Saved criteria"}
          action={
            "rows" in s ? (
              <strong className="text-sm whitespace-nowrap">
                {s.n} matches
              </strong>
            ) : null
          }
        >
          {"rows" in s ? (
            <>
              {s.rows.length > 0 ? (
                <Button
                  className="mb-3"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setTarget({
                      contact: s.contact || undefined,
                      homes: s.rows.slice(0, 5),
                    })
                  }
                >
                  Draft email · {Math.min(5, s.rows.length)} newest
                </Button>
              ) : (
                <p>No active matches.</p>
              )}
              {properties(s.rows)}
            </>
          ) : (
            "Review unsupported filters in Saved Searches."
          )}
        </Panel>
      );
    });
    const grid = "grid gap-5 lg:grid-cols-2 items-start";
    if (tab === 1)
      return (
        <div className={grid}>
          <Panel
            title="Follow-up review"
            sub="Latest logged call, email or text. Inbound within 7 days, hot or active after 7 days, warm after 30 days. Check the conversation and consent before reaching out."
          >
            <div className="flex flex-wrap gap-2 mb-3">
              <Input
                className="flex-1 min-w-32"
                placeholder="Find a contact"
                aria-label="Find a contact"
                value={term}
                onChange={(e) => setTerm(e.target.value)}
              />
              <select
                className="rounded-md border bg-background text-sm px-2"
                aria-label="Priority"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                {["All", "Recent inbound", "Active clients", "Hot", "Warm"].map(
                  (g) => (
                    <option key={g}>{g}</option>
                  ),
                )}
              </select>
            </div>
            {r.queue
              .filter(
                (p) =>
                  (filter === "All" || group(p) === filter) &&
                  (p.name || "").toLowerCase().includes(term.toLowerCase()),
              )
              .map(person)}
          </Panel>
          <div className="space-y-5">
            {tasks}
            <Panel
              title="Website leads"
              sub="Received in the past 7 days. Contacts may overlap."
            >
              {r.leads.map((x, i) => (
                <Row
                  key={i}
                  title={x.name}
                  sub={x.source}
                  detail={x.status + " · " + date(x.created_at)}
                />
              ))}
            </Panel>
          </div>
        </div>
      );
    if (tab === 2)
      return (
        <>
          <p className="mb-4 text-sm">
            Newest 50 per saved search. The same home can match more than one
            search.
          </p>
          <div className={grid}>
            {searches.length ? searches : "No saved searches yet."}
          </div>
        </>
      );
    if (tab === 3)
      return (
        <div className={grid}>
          <div className="space-y-5">
            {chart}
            <Panel
              title={"Recent residential sales · " + area}
              sub="Latest 50 closings within 28 days. Verify comparability before using a sale."
            >
              {r.recent.map((x) => (
                <Row
                  key={x.mls}
                  title={x.address}
                  sub={[x.area, x.type, x.closed].join(" · ")}
                  detail={
                    <>
                      Sold {money(x.sale)}
                      <div>List {money(x.price)}</div>
                      {verify(x.mls)}
                    </>
                  }
                />
              ))}
            </Panel>
          </div>
          <div className="space-y-5">
            {direct}
            <Panel
              title={area + " residential inventory"}
              sub="Months of supply equals active listings divided by closed sales in the last 30 calendar days, including today."
            >
              {inventoryTable(saleTypes, "Calgary residential inventory")}
              <details className="mt-4 border-t pt-3">
                <summary className="cursor-pointer font-medium">
                  Additional property categories
                </summary>
                <p className="my-3 text-xs text-muted-foreground">
                  Excluded from residential totals. Sales cover the same 30
                  days.
                </p>
                {inventoryTable(
                  additionalTypes,
                  "Additional Calgary inventory",
                )}
              </details>
            </Panel>
            <Panel
              title="Price reductions"
              sub="Latest 50 home price reductions in 7 days."
            >
              {properties(r.cuts, true)}
            </Panel>
            <Panel
              title="New inventory"
              sub="Latest 50 active homes in 7 days."
            >
              {properties(r.newest)}
            </Panel>
          </div>
        </div>
      );
    if (tab === 4)
      return (
        <div className={grid}>
          {deals}
          {tasks}
        </div>
      );
    return (
      <>
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 mb-5">
          {metrics.map((m, i) => (
            <button
              key={m.label}
              onClick={() => change(i + 1)}
              className={
                "text-left rounded-xl p-4 border transition hover:shadow-md " +
                (i ? "bg-card" : "bg-foreground text-background")
              }
            >
              <div className="flex items-center justify-between text-sm font-medium">
                {m.label}
                <m.icon size={17} />
              </div>
              <div className="text-4xl font-serif my-2">
                {m.value.toLocaleString("en-CA")}
              </div>
              <div className="text-xs opacity-80">{m.sub}</div>
            </button>
          ))}
        </div>
        <div className={grid}>
          <div className="space-y-5">
            <Panel
              title="Review next"
              sub="Recent inbound first, then active clients, hot and warm contacts."
              action={jump(1, "Full queue")}
            >
              {r.queue.slice(0, 5).map(person)}
            </Panel>
            {deals}
          </div>
          <div className="space-y-5">
            {chart}
            {direct}
            <Panel
              title="Buyer matches"
              sub="Searches may overlap."
              action={jump(2, "View homes")}
            >
              {r.searches.map((s) => (
                <Row
                  key={s.id}
                  title={s.name || "Search " + s.id}
                  sub={"Saved search " + s.id}
                  detail={"n" in s ? s.n + " matches" : "Review filters"}
                />
              ))}
            </Panel>
          </div>
        </div>
      </>
    );
  }
  return (
    <AppShell pageTitle="Intelligence">
      <div className="max-w-[1400px] mx-auto p-4 md:p-6">
        <div className="flex flex-wrap justify-between items-center gap-3 mb-5">
          <div>
            <div className="text-xs uppercase tracking-widest text-muted-foreground flex items-center gap-2">
              <LockKeyhole size={13} /> Calgary · MLS read only
            </div>
            <h1 className="text-3xl font-serif mt-2">{tabs[tab]}</h1>
          </div>
          <div className="flex gap-2 flex-wrap">
            <Button onClick={() => setTarget({})}>Contact actions</Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                void refetch();
                if (filtered) void local.refetch();
              }}
            >
              <RefreshCw className={busy ? "animate-spin" : ""} size={15} />{" "}
              Refresh
            </Button>
          </div>
        </div>
        <div className="flex gap-5 overflow-x-auto border-b mb-4">
          {tabs.map((t, i) => (
            <button
              key={t}
              aria-current={tab === i}
              onClick={() => change(i)}
              className={
                "whitespace-nowrap text-sm pb-3 border-b-2 " +
                (tab === i
                  ? "border-foreground font-semibold"
                  : "border-transparent text-muted-foreground")
              }
            >
              {t}
            </button>
          ))}
        </div>
        {error && (
          <p role="alert">
            Unable to refresh.{" "}
            {d ? "Showing the previous snapshot." : "Please retry."}
          </p>
        )}
        {d ? (
          <>
            <p className="text-xs text-muted-foreground mb-5">
              CRM read {date(d.now, true)} · Latest active MLS sync{" "}
              {date(d.inventory.updated, true)} · Calgary time · CAD
            </p>
            {tab === 3 && (
              <div className="flex flex-wrap items-end gap-4 mb-5">
                <label className="grid gap-1 text-sm font-medium flex-1 min-w-48">
                  District
                  <select
                    className="rounded-md border bg-background px-3 h-10"
                    value={district}
                    onChange={(e) => {
                      setDistrict(e.target.value);
                      setCommunity("");
                    }}
                  >
                    <option value="">All Calgary districts</option>
                    {districts.map((code) => (
                      <option key={code} value={code}>
                        {districtName(code)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1 text-sm font-medium flex-1 min-w-48">
                  Community
                  <select
                    className="rounded-md border bg-background px-3 h-10 min-w-0"
                    value={community}
                    onChange={(e) => setCommunity(e.target.value)}
                  >
                    <option value="">All communities</option>
                    {communities.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </label>
                <form
                  className="flex flex-wrap items-end gap-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (range)
                      setPrices({
                        minPrice: range.min?.toString() ?? "",
                        maxPrice: range.max?.toString() ?? "",
                      });
                  }}
                >
                  <label className="grid gap-1 text-sm font-medium w-32">
                    Min price ($)
                    <Input
                      inputMode="numeric"
                      placeholder="No minimum"
                      value={low}
                      onChange={(e) => setLow(e.target.value)}
                    />
                  </label>
                  <label className="grid gap-1 text-sm font-medium w-32">
                    Max price ($)
                    <Input
                      inputMode="numeric"
                      placeholder="No maximum"
                      value={high}
                      onChange={(e) => setHigh(e.target.value)}
                    />
                  </label>
                  <Button type="submit" disabled={!range}>
                    Apply price
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!filtered && !low && !high}
                    onClick={() => {
                      setDistrict("");
                      setCommunity("");
                      setLow("");
                      setHigh("");
                      setPrices({ minPrice: "", maxPrice: "" });
                    }}
                  >
                    Reset filters
                  </Button>
                </form>
                <div className="w-full text-xs text-muted-foreground">
                  {!range && (
                    <p role="alert" className="text-destructive mb-1">
                      Enter whole dollars with the minimum at or below the
                      maximum.
                    </p>
                  )}
                  <strong aria-live="polite">
                    {priced
                      ? "Applied price range · " + priceLabel
                      : "All prices"}
                  </strong>{" "}
                  · Asking price for active listings and final sale price for
                  closed sales. Both limits included.
                </div>
              </div>
            )}
            {!filtered ? (
              content(d)
            ) : local.error ? (
              <p role="alert">
                Unable to load this area. Refresh or reset the filters.
              </p>
            ) : local.data ? (
              content({ ...d, ...local.data })
            ) : (
              <p role="status">Reading MLS data for {area}…</p>
            )}
          </>
        ) : (
          isFetching && "Reading CRM and MLS data…"
        )}
        {target && (
          <ContactActions target={target} close={() => setTarget(null)} />
        )}
        {id && <Check id={id} close={() => setId("")} />}
      </div>
    </AppShell>
  );
}
