// Invoked only by the scoped machine-exec credential. Never evaluate client
// code or accept SQL, file paths, feed URLs or arbitrary RETS expressions.
import Database from "better-sqlite3";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { RetsClient } from "./rets-client";
import { intelligence } from "./intelligence-data";

const schema = z
  .object({
    view: z.enum([
      "summary",
      "contacts",
      "leads",
      "tasks",
      "history",
      "deals",
      "listings",
    ]),
    search: z.string().trim().max(100).optional(),
    contactId: z.number().int().positive().safe().optional(),
    limit: z.number().int().min(1).max(50).default(10),
    offset: z.number().int().min(0).max(1000000).default(0),
  })
  .strict();

function crm(db: Database.Database, input: unknown) {
  const a = schema.parse(input);
  if (
    (a.contactId && ["summary", "listings", "leads"].includes(a.view)) ||
    (a.view === "summary" && (a.search || a.offset))
  )
    throw Error("Unsupported filter");
  const join = " left join crm_contacts c on c.fub_id=t.contact_fub_id";
  const tasks = "t.kind in ('task','appointment') and t.completed=0";
  const defs: Record<
    Exclude<typeof a.view, "summary">,
    [string, string, string, string, (string | null)?, string?]
  > = {
    contacts: [
      "crm_contacts c",
      "c.id,c.name,c.stage,c.source,c.last_activity_at",
      "c.name,c.stage,c.source",
      "c.last_activity_at desc",
      "c.id",
    ],
    leads: [
      "leads",
      "id,name,source,status,listing_id,created_at",
      "name,source,status",
      "created_at desc",
    ],
    deals: [
      "deals t left join crm_contacts c on c.fub_id=t.crm_contact_fub_id",
      "t.id,t.title,t.address,t.kind,t.status,t.mls_number,t.updated_at,c.id contact_id,c.name",
      "t.title,t.address,t.status,c.name",
      "t.updated_at desc",
      "c.id",
    ],
    tasks: [
      "crm_activities t" + join,
      "t.id,t.kind,t.title,t.due_at,c.id contact_id,c.name",
      "t.title,c.name",
      "t.due_at is null,t.due_at,t.id",
      "c.id",
      tasks,
    ],
    history: [
      "crm_activities t" + join,
      "t.id,t.kind,t.title,t.direction,t.outcome,t.occurred_at,c.id contact_id,c.name",
      "t.title,c.name",
      "t.occurred_at desc",
      "c.id",
    ],
    listings: [
      "mls_listings",
      "mls_number,full_address,city,neighbourhood,status,list_price,beds,baths,sqft,list_date",
      "mls_number,full_address,city,neighbourhood",
      "list_date desc,mls_number",
      null,
      "status='Active'",
    ],
  };
  function select(key: keyof typeof defs, count = false) {
    const [from, fields, search, order, id, where = "1"] = defs[key];
    const params: (string | number)[] = [];
    let sql =
      "select " +
      (count ? "count(*) n" : fields) +
      " from " +
      from +
      " where " +
      where;
    if (!count) {
      if (a.contactId) {
        if (!id) throw Error("Invalid filter");
        sql += " and " + id + "=?";
        params.push(a.contactId);
      }
      const term = a.search;
      if (term) {
        sql +=
          " and (" +
          search
            .split(",")
            .map((f) => "instr(lower(" + f + "),lower(?))>0")
            .join(" or ") +
          ")";
        params.push(...search.split(",").map(() => term));
      }
      sql += " order by " + order + " limit ? offset ?";
      params.push(a.limit, a.offset);
    }
    const stmt = db.prepare(sql);
    if (!stmt.readonly) throw Error("Invalid statement");
    return count
      ? (stmt.get(...params) as { n: number }).n
      : stmt.all(...params);
  }
  const data =
    a.view === "summary"
      ? Object.fromEntries(
          (Object.keys(defs) as (keyof typeof defs)[]).map((k) => [
            k,
            select(k, true),
          ]),
        )
      : select(a.view);

  return { readOnly: true, asOf: new Date(), data };
}
const codes = {
  active: "A",
  pending: "P",
  sold: "S",
  expired: "X",
  withdrawn: "W",
  terminated: "T",
};
const day = z.string().date().optional();
const price = z.number().int().positive().max(999999999).optional();
const shape = {
  status: z
    .enum(["active", "pending", "sold", "expired", "withdrawn", "terminated"])
    .optional(),
  mls: z
    .string()
    .regex(/^[A-Za-z0-9]{4,18}$/)
    .optional(),
  postalPrefix: z
    .string()
    .regex(/^[a-zA-Z]\d[a-zA-Z]?$/)
    .optional(),
  closedFrom: day,
  closedThrough: day,
  changedFrom: day,
  changedThrough: day,
  minList: price,
  maxList: price,
  minSale: price,
  maxSale: price,
  minBeds: z.number().int().min(1).max(30).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  offset: z.number().int().min(0).max(10000).optional(),
};
async function lookup(input: unknown) {
  const a = z.object(shape).strict().parse(input);
  if (!a.status && !a.mls) throw Error("Specify status or MLS number");
  if (
    (a.closedFrom || a.closedThrough || a.minSale || a.maxSale) &&
    a.status !== "sold"
  )
    throw Error("Closing filters require sold status");
  const terms = [];
  if (a.status) terms.push("StandardStatus=|" + codes[a.status]);
  if (a.mls) terms.push("ListingId=" + a.mls.toUpperCase());
  if (a.postalPrefix)
    terms.push("PostalCode=" + a.postalPrefix.toUpperCase() + "*");
  if (a.minBeds) terms.push("BedroomsTotal=" + a.minBeds + "+");
  for (let [key, lo, hi] of [
    ["CloseDate", a.closedFrom, a.closedThrough],
    ["StatusChangeTimestamp", a.changedFrom, a.changedThrough],
    ["ListPrice", a.minList, a.maxList],
    ["ClosePrice", a.minSale, a.maxSale],
  ] as [string, string | number | undefined, string | number | undefined][]) {
    if (!lo && !hi) continue;
    if (lo && hi && lo > hi) throw Error("Reversed range");
    if (key === "StatusChangeTimestamp") {
      if (lo) lo += "T00:00:00";
      if (hi) hi += "T23:59:59";
    }
    terms.push(
      key + "=" + (lo && hi ? lo + "-" + hi : lo ? lo + "+" : hi + "-"),
    );
  }
  const query = terms.map((t) => "(" + t + ")").join(",");

  const e = process.env;
  if (!e.RETS_LOGIN_URL || !e.RETS_USERNAME || !e.RETS_PASSWORD) throw Error();
  const client = new RetsClient({
    loginUrl: e.RETS_LOGIN_URL,
    username: e.RETS_USERNAME,
    password: e.RETS_PASSWORD,
    userAgent: e.RETS_USER_AGENT || "RiversRealEstate/1.0",
    uaPassword: e.RETS_UA_PASSWORD,
  });
  try {
    await client.login();
    const { rows, total } = await client.search({
      resource: "Property",
      class: "Property",
      query,
      limit: a.limit ?? 10,
      offset: a.offset ?? 0,
      select:
        "ListingId,StandardStatus,MlsStatus,ListPrice,ClosePrice,CloseDate,ListingContractDate,DaysOnMarket,PropertyType,PropertySubType,City,PostalCode,SubdivisionName,UnparsedAddress,BedroomsTotal,BathroomsTotalInteger,LivingAreaSF,YearBuilt,StatusChangeTimestamp,ModificationTimestamp",
    });
    return { source: "Pillar 9 RETS", asOf: new Date(), total, rows };
  } finally {
    await client.logout();
  }
}
async function run() {
  const arg = process.argv[2];
  if (process.argv.length !== 3 || !arg || arg.length > 4096) throw Error();
  const { view, input } = z
    .object({ view: z.enum(["crm", "mls", "dashboard"]), input: z.unknown() })
    .strict()
    .parse(JSON.parse(Buffer.from(arg, "base64url").toString()));
  if (view === "mls") return lookup(input);
  const db = new Database(process.env.DB_PATH || "/data/rivers.db", {
    readonly: true,
    fileMustExist: true,
    timeout: 2000,
  });
  try {
    db.pragma("query_only=ON");
    if (!db.readonly || !db.pragma("query_only", { simple: true }))
      throw Error();
    if (view !== "dashboard") return crm(db, input);
    // Aggregate reconciliation only. Never return log bodies, recipients or tracking URLs.
    const installed = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='inbox_alert_events'",
      )
      .get();
    const inboxAlertCounts = installed
      ? db
          .prepare(
            `
      SELECT count(*) FILTER (WHERE a.action='imported') AS imported,
        count(*) FILTER (WHERE a.action='One-time selection' AND e.status='sent') AS selections,
        count(*) FILTER (WHERE a.action='Property alert' AND e.status='sent') AS alerts,
        count(*) FILTER (WHERE e.status='sent' AND e.body IS NOT NULL) AS retained,
        count(*) FILTER (WHERE e.status IN ('failed','not_sent')) AS unsuccessful,
        (SELECT count(*) FROM saved_searches s WHERE s.contact_fub_id IS NOT NULL AND NOT EXISTS
          (SELECT 1 FROM inbox_alert_events x WHERE x.search_id=s.id AND x.contact=s.contact_fub_id)) AS missingLinked,
        (SELECT count(*) FROM email_log l WHERE l.kind='lead_alert' AND l.is_copy=0 AND l.status='sent'
          AND NOT EXISTS (SELECT 1 FROM inbox_alert_events x WHERE x.log_id=l.id OR x.provider_id=l.provider_id)) AS unmatchedSent
      FROM inbox_alert_events a LEFT JOIN email_log e ON e.id=a.log_id
    `,
          )
          .get()
      : null;
    const inboxVisitCounts = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='inbox_visits'",
      )
      .get()
      ? db
          .prepare(
            `
        SELECT count(DISTINCT tour_id) AS appointments,
          count(DISTINCT tour_id) FILTER (WHERE title LIKE 'Listing appointment%') AS listingAppointments,
          count(*) FILTER (WHERE kind='email' AND outgoing=1) AS notices,
          count(*) FILTER (WHERE kind='text') AS reminders,
          (SELECT count(*) FROM tours t WHERE t.contact_fub_id IS NOT NULL AND NOT EXISTS
            (SELECT 1 FROM inbox_visits v WHERE v.tour_id=t.id AND v.contact=t.contact_fub_id AND v.kind='appointment')) AS missingLinked
        FROM inbox_visits
      `,
          )
          .get()
      : null;
    return { ...intelligence(db), inboxAlertCounts, inboxVisitCounts };
  } finally {
    db.close();
  }
}
run()
  .then((value) =>
    console.log(gzipSync(JSON.stringify(value)).toString("base64")),
  )
  .catch(() => {
    console.error("Dashboard read failed");
    process.exitCode = 1;
  });
