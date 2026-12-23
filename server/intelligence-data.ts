import type { PriceRange } from "../shared/market-price";
import { CLASS_SQL } from "./property-class-sql";
import type Database from "better-sqlite3";
type Listing = {
  mls: string;
  address: string;
  city: string;
  area: string;
  price: number;
  was: number | null;
  beds: number;
  baths: number;
  type: string;
  listed: string;
  changed: string | null;
};
type Search = {
  contact?: string | null;
  id: number;
  name: string | null;
  filters: string;
};
type Entry = {
  id: number;
  contact: string;
  name: string;
  stage: string;
  atime: string;
  days: number;
  kind: string;
  direction: string;
};
const fields =
  "mls_number mls,full_address address,city,subdivision area,list_price price,previous_price was,beds,baths,property_sub_type type,list_date listed,price_changed_at changed";

function reader(db: Database.Database) {
  const all = <T>(sql: string, ...args: unknown[]): T[] => {
    const s = db.prepare(sql);
    if (!s.readonly) throw Error();
    return s.all(...args) as T[];
  };
  const one = <T>(sql: string, ...args: unknown[]) => all<T>(sql, ...args)[0];
  return { all, one };
}

export function market(
  db: Database.Database,
  district = "",
  community = "",
  price: PriceRange = {},
  now = new Date(),
) {
  const { all, one } = reader(db);
  const today = now.toLocaleDateString("en-CA", {
    timeZone: "America/Edmonton",
  });
  const ago = (n: number) =>
    new Date(Date.parse(today) - 86400000 * n).toISOString().slice(0, 10);
  const args: (string | number)[] = [];
  let scope = "";
  if (district) {
    scope += " AND trim(district) = ? COLLATE NOCASE";
    args.push(district);
  }
  if (community) {
    scope += " AND trim(subdivision) = ? COLLATE NOCASE";
    args.push(community);
  }
  // Bind the same inclusive bounds in the same order for both datasets.
  const priceClause = (column: "list_price" | "close_price") => {
    if (price.min === undefined && price.max === undefined) return "";
    return (
      ` AND ${column} > 0` +
      (price.min !== undefined ? ` AND ${column} >= ?` : "") +
      (price.max !== undefined ? ` AND ${column} <= ?` : "")
    );
  };
  if (price.min !== undefined) args.push(price.min);
  if (price.max !== undefined) args.push(price.max);
  const activeScope = scope + priceClause("list_price");
  scope += priceClause("close_price");
  const base =
    "from mls_listings where status='Active' and city='Calgary'" + activeScope;
  // Include communities with recent sales even when no active listings remain.
  const areas = all<{ district: string; community: string }>(
    `
    SELECT trim(coalesce(district,'')) COLLATE NOCASE AS district,
           trim(coalesce(subdivision,'')) COLLATE NOCASE AS community
    FROM mls_listings WHERE city='Calgary' AND status='Active'
    UNION
    SELECT trim(coalesce(district,'')), trim(coalesce(subdivision,''))
    FROM mls_history WHERE city='Calgary' AND status='S' AND close_date BETWEEN ? AND ?
    ORDER BY district, community`,
    ago(29),
    today,
  );
  // A non-residential record can share a subtype with a home.
  const category = `CASE lower(trim(property_type))
    WHEN 'residential' THEN ${CLASS_SQL}
    WHEN 'mobile' THEN 'mobile'
    WHEN 'multi-family' THEN 'multiFamily'
    WHEN 'land' THEN 'land'
    WHEN 'commercial' THEN 'commercial'
    WHEN 'rental' THEN 'rental'
    WHEN 'agri-business' THEN 'agriculture'
  END`;
  const homes = "cls IN ('apartment','row','semi_detached','detached')";
  const residential = `lower(trim(property_type))='residential' AND (${CLASS_SQL}) IS NOT NULL`;
  // Use the same mutually exclusive classes for active supply and both sales windows.
  type Counts = Record<
    | "n"
    | "apartment"
    | "row"
    | "semi_detached"
    | "detached"
    | "unclassified"
    | "mobile"
    | "multiFamily"
    | "land"
    | "commercial"
    | "rental"
    | "agriculture",
    number
  >;
  const counts = `count(*) FILTER (WHERE ${homes}) AS n,
        count(*) FILTER (WHERE cls = 'apartment') AS apartment,
        count(*) FILTER (WHERE cls = 'row') AS row,
        count(*) FILTER (WHERE cls = 'semi_detached') AS semi_detached,
        count(*) FILTER (WHERE cls = 'detached') AS detached,
        count(*) FILTER (WHERE cls = 'mobile') AS mobile,
        count(*) FILTER (WHERE cls = 'multiFamily') AS multiFamily,
        count(*) FILTER (WHERE cls = 'land') AS land,
        count(*) FILTER (WHERE cls = 'commercial') AS commercial,
        count(*) FILTER (WHERE cls = 'rental') AS rental,
        count(*) FILTER (WHERE cls = 'agriculture') AS agriculture,
        count(*) FILTER (WHERE cls IS NULL) AS unclassified`;
  const inventory = one<Counts & { updated: string; fresh: number }>(
    `SELECT ${counts}, max(synced_at) updated,
        count(*) FILTER (WHERE ${homes} AND list_date BETWEEN ? AND ?) fresh
      FROM (SELECT list_date, synced_at, ${category} AS cls ${base})`,
    ago(6),
    today,
    ...args,
  );
  const series = all<Counts & { day: string }>(
    `SELECT day, ${counts}
      FROM (
        SELECT close_date AS day, ${category} AS cls
        FROM mls_history
        WHERE city = 'Calgary' AND status = 'S' AND close_date BETWEEN ? AND ? ${scope}
      )
      GROUP BY day ORDER BY day`,
    ago(27),
    today,
    ...args,
  );
  const sold = one<{ updated: string }>(
    "select max(synced_at) updated from mls_history where city='Calgary' and status='S'",
  );
  const cuts = all<Listing>(
    "select " +
      fields +
      " " +
      base +
      ` and ${residential}` +
      " and previous_price>list_price and list_price>0 and price_changed_at>=? order by price_changed_at desc limit 50",
    ...args,
    new Date(+now - 7 * 86400000).toISOString(),
  );
  const newest = all<Listing>(
    "select " +
      fields +
      " " +
      base +
      ` and ${residential}` +
      " and list_date between ? and ? order by list_date desc,mls_number desc limit 50",
    ...args,
    ago(6),
    today,
  );
  const recent = all<Listing & { closed: string; sale: number }>(
    `select id mls,full_address address,city,subdivision area,list_price price,close_price sale,close_date closed,beds,baths,property_sub_type type,list_date listed,null was,status_changed_at changed from mls_history where status='S' and city='Calgary' and ${residential} and close_price>0 and close_date between ? and ? ${scope} order by close_date desc,id desc limit 50`,
    ago(27),
    today,
    ...args,
  );
  const sales30 = one<Counts>(
    `SELECT ${counts} FROM (
      SELECT ${category} AS cls FROM mls_history
      WHERE city = 'Calgary' AND status = 'S' AND close_date BETWEEN ? AND ? ${scope}
    )`,
    ago(29),
    today,
    ...args,
  );
  return {
    today,
    areas,
    recent,
    sales30,
    inventory,
    series,
    sold,
    cuts,
    newest,
  };
}

export function intelligence(db: Database.Database) {
  const { all, one } = reader(db);
  const now = new Date();
  const searches = all<Search>(
    "select s.id,c.fub_id contact,coalesce(c.name,u.name,s.name) name,s.filters from saved_searches s left join account_users u on u.id=s.account_user_id left join crm_contacts c on c.fub_id=s.contact_fub_id order by s.id",
  ).map((s) => {
    let f: Record<string, unknown>;
    try {
      f = JSON.parse(s.filters);
      if (!f || typeof f !== "object" || Array.isArray(f)) throw Error();
    } catch {
      return { id: s.id, name: s.name, filters: "{}", unsupported: true };
    }
    const where = ["status='Active'"],
      args: unknown[] = [];
    for (const [k, v] of Object.entries(f)) {
      if (v == null || v === "" || v === "any") continue;
      const keys: Record<string, string> = {
        beds: "beds>=?",
        baths: "baths>=?",
        minPrice: "list_price>=?",
        maxPrice: "list_price<=?",
        cities: "city=? collate nocase",
        propertySubTypes: "property_sub_type=? collate nocase",
        propertyType: "property_type=? collate nocase",
        subdivisions: "subdivision=? collate nocase",
        neighbourhood:
          "(neighbourhood=? collate nocase or subdivision=? collate nocase)",
      };
      const key = keys[k];
      if (
        !Object.prototype.hasOwnProperty.call(keys, k) ||
        !["string", "number"].includes(typeof v) ||
        String(v).includes(",")
      )
        return { ...s, unsupported: true };
      where.push(key);
      args.push(v);
      if (k === "neighbourhood") args.push(v);
    }
    if (!args.length) return { ...s, unsupported: true };
    const sql = " from mls_listings where " + where.join(" and ");
    return {
      ...s,
      n: one<{ n: number }>("select count(*) n" + sql, ...args).n,
      rows: all<Listing>(
        "select " +
          fields +
          sql +
          " order by list_date desc,mls_number desc limit 50",
        ...args,
      ),
    };
  });
  const deals = all<{
    id: number;
    title: string;
    address: string;
    kind: string;
    updated_at: string;
    mls: string;
  }>(
    "select id,title,address,kind,updated_at,mls_number mls from deals where status='active' order by updated_at desc",
  );
  const tasks = all<{
    uid: string;
    kind: string;
    title: string;
    due_at: string;
    name: string;
  }>(
    "select t.uid,t.kind,t.title,t.due_at,c.name from crm_activities t left join crm_contacts c on c.fub_id=t.contact_fub_id where t.kind in ('task','appointment') and t.completed=0 order by t.due_at is null,t.due_at",
  );
  const queue = all<Entry>(
    `with ranked as (select contact_fub_id,occurred_at,kind,direction,row_number() over(partition by contact_fub_id order by occurred_at desc,id desc) r from crm_activities where kind in ('call','text','email') and occurred_at is not null and occurred_at<=? and contact_fub_id is not null)
select c.id,c.fub_id contact,c.name,c.stage,a.occurred_at atime,a.direction,a.kind,cast(julianday('now')-julianday(a.occurred_at) as int) days from crm_contacts c join ranked a on a.contact_fub_id=c.fub_id and a.r=1 where c.stage not in ('Closed','Renter','Trash') and ((a.direction='inbound' and a.occurred_at>=?) or (c.stage in ('Hot','A - Hot (<90 days)','Active Client','Active client') and days>=7) or (c.stage='B - Warm (90-180 days)' and days>=30)) order by case when a.direction='inbound' and days<7 then 0 when lower(c.stage)='active client' then 1 when c.stage like 'B -%' then 3 else 2 end,a.occurred_at desc`,
    now.toISOString(),
    new Date(+now - 7 * 86400000).toISOString(),
  );
  const leads = all<{
    name: string;
    source: string;
    status: string;
    created_at: string;
  }>(
    "select name,source,status,created_at from leads where created_at>=? order by created_at desc",
    new Date(+now - 7 * 86400000).toISOString(),
  );
  return {
    now: now.toISOString(),
    ...market(db, "", "", {}, now),
    searches,
    deals,
    tasks,
    queue,
    leads,
  };
}
