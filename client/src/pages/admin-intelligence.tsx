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
import type { intelligence } from "../../../server/intelligence-data";
type Report = ReturnType<typeof intelligence>;
type Person = Report["queue"][number];
type Property = Report["newest"][number];
const url = "/api/admin/intelligence";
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
        label: "Active in Calgary",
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
    const days = Array.from({ length: 28 }, (_, i) => {
      const day = new Date(Date.parse(r.today) - (27 - i) * 86400000)
        .toISOString()
        .slice(0, 10);
      return { day, n: r.series.find((x) => x.day === day)?.n || 0 };
    });
    const total = (i: number) =>
      days.slice(i, i + 7).reduce((a, b) => a + b.n, 0);
    const max = Math.max(1, ...days.map((x) => x.n));
    const chart = (
      <Panel
        title="Calgary sales"
        sub="Closed sales by day · 28 days including today"
        action={!tab && jump(3, "Market")}
      >
        <div className="text-3xl font-serif">
          {total(21)}{" "}
          <span className="text-xs font-sans text-muted-foreground">
            last 7 days · {total(14)} prior week
          </span>
        </div>
        <div className="flex h-32 gap-1 items-end mt-4 border-b">
          {days.map((x, i) => (
            <div
              key={x.day}
              title={x.day + " · " + x.n + " sales"}
              className={
                "flex-1 rounded-t-sm " +
                (i < 21 ? "bg-foreground/25" : "bg-foreground")
              }
              style={{ height: Math.max(1, (x.n / max) * 100) + "%" }}
            />
          ))}
        </div>
        <div className="flex justify-between text-xs text-muted-foreground mt-2">
          <span>{days[0].day}</span>
          <span>Peak {max}</span>
          <span>{r.today}</span>
        </div>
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
              title="Recent Calgary sales"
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
              title="Calgary inventory"
              sub="Active listings divided by sales in the last 30 calendar days."
            >
              <strong>
                {r.sales30.n
                  ? (r.inventory.n / r.sales30.n).toFixed(1) +
                    " months of supply"
                  : "Insufficient sales data"}
              </strong>{" "}
              · {r.sales30.n} sales
            </Panel>
            <Panel
              title="Price reductions"
              sub="Latest 50 Calgary reductions in 7 days."
            >
              {properties(r.cuts, true)}
            </Panel>
            <Panel
              title="New inventory"
              sub="Latest 50 active Calgary listings in 7 days."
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
              disabled={isFetching}
              onClick={() => refetch()}
            >
              <RefreshCw
                className={isFetching ? "animate-spin" : ""}
                size={15}
              />{" "}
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
            {content(d)}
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
