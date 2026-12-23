import {
  users,
  listings,
  leads,
  messages,
  tours,
  mlsListings,
  mlsSyncRuns,
  blogPosts,
  neighbourhoods,
  testimonials,
  poisCache,
  savedSearches,
  socialPosts,
  condoBuildings,
  leadAlerts,
  mlsPriceHistory,
  userIntegrations,
  pages,
  pageRevisions,
  bookingEventTypes,
  bookingAvailability,
  bookingDateOverrides,
  bookings,
  crmContacts,
  crmPipelines,
  crmStages,
  crmDeals,
  crmActivities,
  crmSyncRuns,
  mlsHistory,
} from "@shared/schema";
import type {
  User,
  PublicUser,
  ListingRow,
  Lead,
  Message,
  Tour,
  InsertListing,
  InsertLead,
  InsertMessage,
  InsertTour,
  MlsListing,
  InsertMlsListing,
  MlsSyncRun,
  BlogPost,
  InsertBlogPost,
  Neighbourhood,
  InsertNeighbourhood,
  Testimonial,
  InsertTestimonial,
  PoiCacheRow,
  SavedSearch,
  InsertSavedSearch,
  SocialPost,
  InsertSocialPost,
  CondoBuilding,
  InsertCondoBuilding,
  LeadAlert,
  InsertLeadAlert,
  MlsPriceHistory,
  InsertMlsPriceHistory,
  InsertMlsHistory,
  UserIntegration,
  InsertUserIntegration,
  PageRow,
  InsertPageRow,
  PageRevision,
  BookingEventType,
  InsertBookingEventType,
  BookingAvailability,
  BookingDateOverride,
  InsertBookingDateOverride,
  Booking,
  InsertBooking,
  CrmContact,
  CrmPipeline,
  CrmStage,
  CrmDeal,
  CrmActivity,
  CrmSyncRun,
  InsertCrmSyncRun,
} from "@shared/schema";
import { drizzle } from "drizzle-orm/better-sqlite3";
import Database from "better-sqlite3";
import { eq, desc, and, gt, gte, lte, like, sql, or, asc, inArray, getTableColumns } from "drizzle-orm";
import { assignMlsAliasSlugLookup, assignMlsSeoSlugs } from "@shared/mls-url";
import { stripSiteName } from "@shared/blog-title";

// Use data.db for SQLite. The publish flow snapshots/restores `data.db` across
// redeploys. If the snapshot becomes corrupt ("database disk image is
// malformed"), fall back to a fresh file so seed() + RETS sync can rebuild it.
//
// In production hosts where the working directory is read-only or wiped on each
// deploy (Fly.io, Render, etc.) set DB_PATH to a path on a persistent volume,
// e.g. DB_PATH=/data/rivers.db.
import fs from "node:fs";
import nodePath from "node:path";
import { randomBytes } from "node:crypto";
import { pointInGeometry } from "./point-in-polygon";
function openDb(): InstanceType<typeof Database> {
  const path = process.env.DB_PATH || "data.db";
  try {
    const dir = nodePath.dirname(path);
    if (dir && dir !== "." && !fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  } catch {}
  // One-time restore: a file at `<DB_PATH>.restore` replaces the database at
  // startup, before anything opens it. The file it replaces (and its WAL/SHM)
  // is kept alongside as `.replaced.<ts>`, never deleted.
  const restore = path + ".restore";
  if (fs.existsSync(restore)) {
    const stamp = Date.now();
    for (const suffix of ["", "-wal", "-shm"]) {
      if (fs.existsSync(path + suffix)) fs.renameSync(path + suffix, `${path}.replaced.${stamp}${suffix}`);
    }
    fs.renameSync(restore, path);
    console.warn(`[storage] restored database from ${restore}; previous file kept as ${path}.replaced.${stamp}`);
  }

  // A database that fails to open or fails quick_check stops the server. It
  // used to be renamed aside and replaced with an empty database, which on
  // 2026-10-11 (volume full → corrupt file) silently reset production to seed
  // data: leads, deals and CRM vanished from the site while it kept serving.
  // An outage is loud and recoverable; an empty database looks like data loss.
  // Only a missing file starts fresh (first boot / local dev).
  const existed = fs.existsSync(path);
  let db: InstanceType<typeof Database>;
  try {
    db = new Database(path);
  } catch (err: any) {
    console.error(`[storage] FATAL: cannot open ${path}: ${err?.message}. Refusing to start on a replacement database.`);
    throw err;
  }
  if (existed) {
    let result: string;
    try {
      const check = db.prepare("PRAGMA quick_check").get() as { quick_check?: string } | undefined;
      result = check?.quick_check ?? "no result";
    } catch (err: any) {
      result = err?.message ?? String(err);
    }
    if (result !== "ok") {
      db.close();
      const msg = `[storage] FATAL: ${path} failed quick_check (${result}). Refusing to start — restore it (see server/backup.ts, script/restore-backup.ts) instead of starting empty.`;
      console.error(msg);
      throw new Error(msg);
    }
  }
  return db;
}
export const sqlite = openDb();
sqlite.pragma("journal_mode = WAL");

// Create tables (idempotent — for SQLite without migrations)
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    title TEXT,
    avatar TEXT,
    phone TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS listings (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    address TEXT NOT NULL,
    neighbourhood TEXT NOT NULL,
    city TEXT NOT NULL DEFAULT 'Calgary, AB',
    price INTEGER NOT NULL,
    beds INTEGER NOT NULL,
    baths REAL NOT NULL,
    sqft INTEGER NOT NULL,
    lot_size TEXT,
    year_built INTEGER NOT NULL,
    type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    description TEXT NOT NULL,
    features TEXT NOT NULL DEFAULT '[]',
    hero_image TEXT NOT NULL,
    gallery TEXT NOT NULL DEFAULT '[]',
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    views INTEGER NOT NULL DEFAULT 0,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id TEXT,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    message TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'Landing page',
    status TEXT NOT NULL DEFAULT 'new',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_id INTEGER NOT NULL,
    from_agent INTEGER NOT NULL DEFAULT 0,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tours (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id TEXT NOT NULL,
    lead_id INTEGER,
    scheduled_for TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'requested',
    notes TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mls_listings (
    id TEXT PRIMARY KEY,
    mls_number TEXT NOT NULL,
    listing_key INTEGER,
    status TEXT NOT NULL DEFAULT 'Active',
    list_price INTEGER NOT NULL,
    sold_price INTEGER,
    street_number TEXT,
    street_name TEXT,
    unit TEXT,
    full_address TEXT NOT NULL,
    neighbourhood TEXT,
    city TEXT NOT NULL DEFAULT 'Calgary',
    province TEXT NOT NULL DEFAULT 'AB',
    postal_code TEXT,
    lat REAL,
    lng REAL,
    property_type TEXT NOT NULL DEFAULT 'Detached',
    property_sub_type TEXT,
    beds INTEGER NOT NULL DEFAULT 0,
    beds_above INTEGER,
    beds_below INTEGER,
    baths REAL NOT NULL DEFAULT 0,
    half_baths INTEGER,
    sqft INTEGER,
    sqft_below INTEGER,
    lot_size TEXT,
    year_built INTEGER,
    parking TEXT,
    lot_sqft INTEGER,
    garage_spaces INTEGER,
    list_date TEXT,
    days_on_market INTEGER,
    description TEXT,
    features TEXT NOT NULL DEFAULT '[]',
    list_agent_name TEXT,
    list_agent_phone TEXT,
    list_office TEXT,
    hero_image TEXT,
    gallery TEXT NOT NULL DEFAULT '[]',
    photo_count INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'pillar9',
    raw_json TEXT,
    synced_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_mls_neighbourhood ON mls_listings(neighbourhood);
  CREATE INDEX IF NOT EXISTS idx_mls_status ON mls_listings(status);
  CREATE INDEX IF NOT EXISTS idx_mls_price ON mls_listings(list_price);
  CREATE TABLE IF NOT EXISTS mls_sync_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    source TEXT NOT NULL DEFAULT 'pillar9',
    fetched INTEGER NOT NULL DEFAULT 0,
    upserted INTEGER NOT NULL DEFAULT 0,
    removed INTEGER NOT NULL DEFAULT 0,
    error_message TEXT
  );
  CREATE TABLE IF NOT EXISTS blog_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    excerpt TEXT NOT NULL,
    body TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Market',
    hero_image TEXT NOT NULL,
    author_name TEXT NOT NULL DEFAULT 'Spencer Rivers',
    author_avatar TEXT,
    read_minutes INTEGER NOT NULL DEFAULT 4,
    published_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS neighbourhoods (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    tagline TEXT NOT NULL,
    story TEXT NOT NULL DEFAULT '[]',
    outside_copy TEXT NOT NULL DEFAULT '[]',
    amenities_copy TEXT NOT NULL DEFAULT '[]',
    shop_dine_copy TEXT NOT NULL DEFAULT '[]',
    hero_image TEXT NOT NULL,
    gallery TEXT NOT NULL DEFAULT '[]',
    center_lat REAL NOT NULL,
    center_lng REAL NOT NULL,
    avg_price INTEGER NOT NULL,
    active_count INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS testimonials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    author_name TEXT NOT NULL,
    author_role TEXT NOT NULL,
    rating INTEGER NOT NULL DEFAULT 5,
    body TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS user_integrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    provider TEXT NOT NULL,
    account_email TEXT,
    access_token TEXT NOT NULL,
    refresh_token TEXT,
    expires_at TEXT,
    scope TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_integrations_user_provider
    ON user_integrations(user_id, provider);
  CREATE TABLE IF NOT EXISTS lead_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    filters TEXT NOT NULL DEFAULT '{}',
    frequency TEXT NOT NULL DEFAULT 'daily',
    instant INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    last_sent_at TEXT,
    last_match_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mls_price_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id TEXT NOT NULL,
    old_price INTEGER,
    new_price INTEGER,
    old_status TEXT,
    new_status TEXT,
    changed_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_mls_price_history_listing
    ON mls_price_history(listing_id, changed_at);
  CREATE INDEX IF NOT EXISTS idx_mls_price_history_changed_at
    ON mls_price_history(changed_at);

  -- Sold and off-market listings from the feed. See shared/schema.ts.
  CREATE TABLE IF NOT EXISTS mls_history (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    list_price INTEGER,
    close_price INTEGER,
    close_date TEXT,
    list_date TEXT,
    off_market_date TEXT,
    days_on_market INTEGER,
    property_type TEXT,
    property_sub_type TEXT,
    city TEXT,
    postal_code TEXT,
    subdivision TEXT,
    district TEXT,
    full_address TEXT,
    lat REAL,
    lng REAL,
    beds INTEGER,
    baths REAL,
    sqft INTEGER,
    year_built INTEGER,
    lot_sqft INTEGER,
    garage_spaces INTEGER,
    parking_features TEXT,
    basement TEXT,
    basement_development TEXT,
    lot_features TEXT,
    architectural_style TEXT,
    suite TEXT,
    status_changed_at TEXT,
    modified_at TEXT,
    synced_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_mls_history_close ON mls_history(status, close_date);
  CREATE INDEX IF NOT EXISTS idx_mls_history_off ON mls_history(off_market_date);
  CREATE INDEX IF NOT EXISTS idx_mls_history_list ON mls_history(list_date);
  CREATE INDEX IF NOT EXISTS idx_mls_history_subdivision ON mls_history(subdivision);
  CREATE INDEX IF NOT EXISTS idx_mls_history_city ON mls_history(city);
  CREATE INDEX IF NOT EXISTS idx_mls_listings_list_date ON mls_listings(list_date);
  CREATE TABLE IF NOT EXISTS condo_buildings (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    tagline TEXT NOT NULL,
    intro TEXT NOT NULL DEFAULT '[]',
    residences_copy TEXT NOT NULL DEFAULT '[]',
    architectural_copy TEXT NOT NULL DEFAULT '[]',
    location_copy TEXT NOT NULL DEFAULT '[]',
    dining_copy TEXT NOT NULL DEFAULT '[]',
    shopping_copy TEXT NOT NULL DEFAULT '[]',
    community_copy TEXT NOT NULL DEFAULT '[]',
    schools_copy TEXT NOT NULL DEFAULT '[]',
    amenities TEXT NOT NULL DEFAULT '[]',
    address TEXT NOT NULL,
    address_aliases TEXT,
    neighbourhood_slug TEXT NOT NULL,
    neighbourhood TEXT NOT NULL,
    quadrant TEXT NOT NULL DEFAULT 'city-centre',
    units INTEGER,
    stories INTEGER,
    built_in INTEGER,
    developer TEXT,
    architect TEXT,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    hero_image TEXT NOT NULL,
    gallery TEXT NOT NULL DEFAULT '[]',
    sort_order INTEGER NOT NULL DEFAULT 0,
    featured INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS pois_cache (
    id TEXT PRIMARY KEY,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    radius INTEGER NOT NULL DEFAULT 1000,
    payload TEXT NOT NULL,
    fetched_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS saved_searches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    filters TEXT NOT NULL DEFAULT '{}',
    email_alerts INTEGER NOT NULL DEFAULT 1,
    last_run_at TEXT,
    match_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS social_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    listing_id TEXT,
    caption TEXT NOT NULL,
    image_url TEXT,
    link_url TEXT,
    channels TEXT NOT NULL DEFAULT '[]',
    variants TEXT NOT NULL DEFAULT '{}',
    media_urls TEXT NOT NULL DEFAULT '[]',
    scheduled_for TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    posted_at TEXT,
    created_at TEXT NOT NULL
  );

  -- Consumer portal (/account/*) tables ----------------------------------
  CREATE TABLE IF NOT EXISTS account_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_id INTEGER NOT NULL,
    email TEXT NOT NULL UNIQUE,
    email_verified INTEGER NOT NULL DEFAULT 0,
    google_sub TEXT,
    name TEXT,
    phone TEXT,
    last_login_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_account_users_email ON account_users(email);
  CREATE INDEX IF NOT EXISTS idx_account_users_lead_id ON account_users(lead_id);

  CREATE TABLE IF NOT EXISTS account_sessions (
    id TEXT PRIMARY KEY,
    account_user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_account_sessions_user ON account_sessions(account_user_id);

  CREATE TABLE IF NOT EXISTS admin_sessions (
    sid TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON admin_sessions(expires_at);

  CREATE TABLE IF NOT EXISTS admin_tokens (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_admin_tokens_user ON admin_tokens(user_id);

  CREATE TABLE IF NOT EXISTS app_secrets (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS account_magic_tokens (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_account_magic_tokens_email ON account_magic_tokens(email);

  CREATE TABLE IF NOT EXISTS account_favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_user_id INTEGER NOT NULL,
    mls_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(account_user_id, mls_id)
  );

  CREATE TABLE IF NOT EXISTS account_property_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_user_id INTEGER NOT NULL,
    mls_id TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(account_user_id, mls_id)
  );

  CREATE TABLE IF NOT EXISTS account_market_report_subs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_user_id INTEGER NOT NULL,
    neighbourhood_slug TEXT,
    frequency TEXT NOT NULL DEFAULT 'weekly',
    active INTEGER NOT NULL DEFAULT 1,
    last_sent_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pages (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    seo_title TEXT NOT NULL DEFAULT '',
    seo_description TEXT NOT NULL DEFAULT '',
    seo_keywords TEXT NOT NULL DEFAULT '',
    og_image TEXT NOT NULL DEFAULT '',
    canonical TEXT NOT NULL DEFAULT '',
    noindex INTEGER NOT NULL DEFAULT 0,
    blocks TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL,
    updated_by TEXT
  );
  CREATE TABLE IF NOT EXISTS page_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    page_slug TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    label TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_page_revisions_slug ON page_revisions(page_slug, id DESC);

  -- Focus-keyword intent set by hand in the admin SEO console. Absent rows mean
  -- "derive the keyword from the page title", which is the default behaviour.
  CREATE TABLE IF NOT EXISTS seo_keyword_targets (
    path TEXT PRIMARY KEY,
    focus_keyword TEXT NOT NULL,
    note TEXT,
    updated_at TEXT NOT NULL
  );

  -- Scheduling: the Calendly-style booker behind /book and /admin/scheduling.
  CREATE TABLE IF NOT EXISTS booking_event_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL DEFAULT 1,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    duration_minutes INTEGER NOT NULL DEFAULT 30,
    location_type TEXT NOT NULL DEFAULT 'phone',
    location_detail TEXT,
    color TEXT NOT NULL DEFAULT '#23412d',
    buffer_before_minutes INTEGER NOT NULL DEFAULT 0,
    buffer_after_minutes INTEGER NOT NULL DEFAULT 15,
    minimum_notice_minutes INTEGER NOT NULL DEFAULT 240,
    advance_days INTEGER NOT NULL DEFAULT 60,
    slot_interval_minutes INTEGER NOT NULL DEFAULT 30,
    max_per_day INTEGER,
    timezone TEXT NOT NULL DEFAULT 'America/Edmonton',
    require_phone INTEGER NOT NULL DEFAULT 1,
    custom_question TEXT,
    confirmation_message TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS booking_availability (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type_id INTEGER,
    day_of_week INTEGER NOT NULL,
    start_minute INTEGER NOT NULL,
    end_minute INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_booking_availability_type
    ON booking_availability(event_type_id, day_of_week);
  CREATE TABLE IF NOT EXISTS booking_date_overrides (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL UNIQUE,
    unavailable INTEGER NOT NULL DEFAULT 1,
    start_minute INTEGER,
    end_minute INTEGER,
    note TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid TEXT NOT NULL UNIQUE,
    event_type_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    notes TEXT,
    answer TEXT,
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'America/Edmonton',
    status TEXT NOT NULL DEFAULT 'confirmed',
    cancel_reason TEXT,
    cancelled_at TEXT,
    cancelled_by TEXT,
    google_event_id TEXT,
    lead_id INTEGER,
    listing_id TEXT,
    source TEXT NOT NULL DEFAULT 'booking_page',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_bookings_starts_at ON bookings(starts_at);
  CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status, starts_at);
  CREATE INDEX IF NOT EXISTS idx_bookings_event_type ON bookings(event_type_id, starts_at);

  -- The CRM. Began as a mirror of the Follow Up Boss account (now cancelled;
  -- nothing syncs any more). Imported rows keep FUB's untouched payload in a
  -- raw column; rows the app creates use "app-" ids.
  CREATE TABLE IF NOT EXISTS crm_contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fub_id TEXT NOT NULL UNIQUE,
    name TEXT,
    first_name TEXT,
    last_name TEXT,
    email TEXT,
    phone TEXT,
    stage TEXT,
    source TEXT,
    assigned_to TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    fub_created_at TEXT,
    fub_updated_at TEXT,
    last_activity_at TEXT,
    raw TEXT NOT NULL DEFAULT '{}',
    synced_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_crm_contacts_email ON crm_contacts(email);
  CREATE INDEX IF NOT EXISTS idx_crm_contacts_stage ON crm_contacts(stage);
  CREATE INDEX IF NOT EXISTS idx_crm_contacts_updated ON crm_contacts(fub_updated_at DESC);

  CREATE TABLE IF NOT EXISTS crm_pipelines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fub_id TEXT NOT NULL UNIQUE,
    name TEXT,
    raw TEXT NOT NULL DEFAULT '{}',
    synced_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS crm_stages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fub_id TEXT NOT NULL UNIQUE,
    pipeline_fub_id TEXT,
    name TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    raw TEXT NOT NULL DEFAULT '{}',
    synced_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS crm_deals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fub_id TEXT NOT NULL UNIQUE,
    name TEXT,
    value REAL,
    stage_fub_id TEXT,
    stage_name TEXT,
    pipeline_fub_id TEXT,
    status TEXT,
    contact_fub_id TEXT,
    closed_date TEXT,
    fub_created_at TEXT,
    fub_updated_at TEXT,
    raw TEXT NOT NULL DEFAULT '{}',
    synced_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_crm_deals_stage ON crm_deals(stage_fub_id);
  CREATE INDEX IF NOT EXISTS idx_crm_deals_contact ON crm_deals(contact_fub_id);

  CREATE TABLE IF NOT EXISTS crm_activities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    fub_id TEXT,
    contact_fub_id TEXT,
    title TEXT,
    body TEXT,
    direction TEXT,
    outcome TEXT,
    duration_seconds INTEGER,
    occurred_at TEXT,
    due_at TEXT,
    completed INTEGER NOT NULL DEFAULT 0,
    assigned_to TEXT,
    raw TEXT NOT NULL DEFAULT '{}',
    synced_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_crm_activities_contact ON crm_activities(contact_fub_id, occurred_at DESC);
  CREATE INDEX IF NOT EXISTS idx_crm_activities_kind ON crm_activities(kind, occurred_at DESC);
  CREATE INDEX IF NOT EXISTS idx_crm_activities_due ON crm_activities(due_at) WHERE due_at IS NOT NULL;

  CREATE TABLE IF NOT EXISTS crm_sync_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    resource TEXT NOT NULL,
    status TEXT NOT NULL,
    fetched INTEGER NOT NULL DEFAULT 0,
    inserted INTEGER NOT NULL DEFAULT 0,
    updated INTEGER NOT NULL DEFAULT 0,
    pages INTEGER NOT NULL DEFAULT 0,
    http_status INTEGER,
    error TEXT,
    truncated INTEGER NOT NULL DEFAULT 0,
    null_rates TEXT NOT NULL DEFAULT '{}',
    cursor TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    duration_ms INTEGER,
    trigger TEXT NOT NULL DEFAULT 'cron'
  );
  CREATE INDEX IF NOT EXISTS idx_crm_sync_runs_resource ON crm_sync_runs(resource, id DESC);

  -- Monthly market statistics, as published by the real estate board.
  --
  -- One row per period per property type. Citywide figures (active listings,
  -- sales, days on market) sit on the pseudo-type 'all'; benchmark prices sit
  -- on the four real types. Every metric is nullable because a month is
  -- assembled a figure at a time, and a half-entered month should render with
  -- gaps rather than refuse to render.
  CREATE TABLE IF NOT EXISTS market_stats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    period TEXT NOT NULL,          -- YYYY-MM
    property_type TEXT NOT NULL,   -- detached | semi_detached | row | apartment | all
    benchmark_price INTEGER,
    sales INTEGER,
    active_listings INTEGER,
    avg_dom INTEGER,
    updated_at TEXT NOT NULL,
    UNIQUE(period, property_type)
  );
  CREATE INDEX IF NOT EXISTS idx_market_stats_period ON market_stats(period);

  -- The board's written commentary for a month, quoted in the newsletter above
  -- the graphic. Separate from the figures because it is prose, entered once.
  CREATE TABLE IF NOT EXISTS market_commentary (
    period TEXT PRIMARY KEY,
    headline TEXT,
    body TEXT,
    updated_at TEXT NOT NULL
  );

  -- The community reports generated every month: which scope and property
  -- class (the "monthly set"), and what was produced for each period.
  -- Map checks for custom reports (server/lot-checks.ts): the home's lot from
  -- City of Calgary open data, and what touches it. One row per listing id.
  CREATE TABLE IF NOT EXISTS lot_checks (
    id TEXT PRIMARY KEY,           -- MLS listing id (mls_history / mls_listings)
    status TEXT NOT NULL,          -- ok | no_parcel | outside | error
    parcel_address TEXT,
    backs_green INTEGER,
    green_name TEXT,
    busy_road INTEGER,
    busy_name TEXT,
    corner_lot INTEGER,
    cul_de_sac INTEGER,
    front_street TEXT,
    error TEXT,
    checked_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS market_report_presets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,            -- city | subdivision
    name TEXT NOT NULL,
    city TEXT,
    cls TEXT NOT NULL,             -- detached | semi_detached | row | apartment | all
    created_at TEXT NOT NULL,
    UNIQUE(kind, name, city, cls)
  );
  CREATE TABLE IF NOT EXISTS market_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    period TEXT NOT NULL,          -- YYYY-MM reported on
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    city TEXT,
    cls TEXT NOT NULL,
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL,
    pdf_path TEXT NOT NULL,        -- relative to the uploads root
    png1_path TEXT NOT NULL,
    png2_path TEXT NOT NULL,
    stats_json TEXT NOT NULL,      -- the ReportData the pages were built from
    generated_at TEXT NOT NULL,
    UNIQUE(period, kind, name, city, cls)
  );
  CREATE INDEX IF NOT EXISTS idx_market_reports_period ON market_reports(period);

  -- The monthly newsletter: who gets it, each month's issue, and what was sent.
  --
  -- Subscribers are their own list rather than a flag on crm_contacts, because
  -- a consent record must stand on its own (the CRM was once overwritten by
  -- every Follow Up Boss sync). Status only ever moves away from "subscribed" by the
  -- person's own action (the unsubscribe link), a bounce or complaint from
  -- the mail provider, or Spencer in the admin — an import never re-subscribes
  -- someone who left.
  CREATE TABLE IF NOT EXISTS newsletter_subscribers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,            -- lower-cased
    first_name TEXT,
    last_name TEXT,
    status TEXT NOT NULL DEFAULT 'subscribed',  -- subscribed | unsubscribed | bounced | complained
    source TEXT NOT NULL,                  -- realinfobox | crm | website | manual
    consent_source TEXT,                   -- how consent was obtained, in words (CASL)
    consent_at TEXT,
    token TEXT NOT NULL UNIQUE,            -- in the unsubscribe link
    status_changed_at TEXT,
    status_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_status ON newsletter_subscribers(status);

  CREATE TABLE IF NOT EXISTS newsletter_issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    period TEXT NOT NULL,                  -- YYYY-MM the market section reports on
    subject TEXT NOT NULL,
    preheader TEXT,
    content_json TEXT NOT NULL,            -- IssueContent: intro, news, events, article, neighbourhood
    status TEXT NOT NULL DEFAULT 'draft',  -- draft | scheduled | sending | sent
    scheduled_for TEXT,
    sent_at TEXT,
    recipients INTEGER NOT NULL DEFAULT 0,
    delivered INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_newsletter_issues_period ON newsletter_issues(period);

  -- One row per recipient per issue, so a send cut off part-way resumes
  -- where it stopped instead of mailing the first half of the list twice.
  CREATE TABLE IF NOT EXISTS newsletter_sends (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL,
    subscriber_id INTEGER NOT NULL,
    email TEXT NOT NULL,
    status TEXT NOT NULL,                  -- sent | failed
    resend_id TEXT,
    error TEXT,
    sent_at TEXT NOT NULL,
    UNIQUE(issue_id, subscriber_id)
  );

  -- Follow Up Boss configuration, stored whole rather than modelled.
  --
  -- Action plans, smart lists, custom field definitions, lead-routing groups
  -- and the account record are settings, not records: nothing here is rendered
  -- in the CRM, and giving each one a typed table would be a lot of schema for
  -- data whose only job is to still exist after the subscription ends. Kept as
  -- the API returned it, keyed by resource.
  CREATE TABLE IF NOT EXISTS crm_config (
    resource TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 0,
    json TEXT NOT NULL,
    fetched_at TEXT NOT NULL
  );

  -- Deals and e-signature. See the "Deals & e-signature" section of
  -- shared/schema.ts for what each table is.
  CREATE TABLE IF NOT EXISTS deals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    address TEXT,
    kind TEXT NOT NULL DEFAULT 'purchase',
    status TEXT NOT NULL DEFAULT 'active',
    lead_id INTEGER,
    listing_id TEXT,
    mls_number TEXT,
    notes TEXT,
    crm_contact_fub_id TEXT,
    crm_deal_fub_id TEXT,
    co_contact_fub_ids TEXT,
    inbox_token TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_deals_status ON deals(status);
  CREATE INDEX IF NOT EXISTS idx_deals_lead ON deals(lead_id);

  CREATE TABLE IF NOT EXISTS deal_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    deal_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    original_filename TEXT,
    source TEXT NOT NULL DEFAULT 'upload',
    form_template_id INTEGER,
    form_values TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    storage_key TEXT NOT NULL,
    original_sha256 TEXT NOT NULL,
    original_bytes INTEGER NOT NULL,
    signed_key TEXT,
    signed_sha256 TEXT,
    signed_bytes INTEGER,
    page_count INTEGER NOT NULL,
    page_sizes TEXT NOT NULL,
    signing_order TEXT NOT NULL DEFAULT 'parallel',
    message TEXT,
    sent_at TEXT,
    completed_at TEXT,
    voided_at TEXT,
    void_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_deal_documents_deal ON deal_documents(deal_id);

  CREATE TABLE IF NOT EXISTS deal_signers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'buyer',
    order_index INTEGER NOT NULL DEFAULT 0,
    token TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending',
    consent_at TEXT,
    signed_at TEXT,
    declined_at TEXT,
    decline_reason TEXT,
    signature_kind TEXT,
    signature_key TEXT,
    initials_key TEXT,
    ip TEXT,
    user_agent TEXT,
    last_email_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_deal_signers_document ON deal_signers(document_id);

  CREATE TABLE IF NOT EXISTS deal_fields (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    signer_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    page INTEGER NOT NULL,
    x REAL NOT NULL,
    y REAL NOT NULL,
    w REAL NOT NULL,
    h REAL NOT NULL,
    required INTEGER NOT NULL DEFAULT 1,
    label TEXT,
    format TEXT,
    value TEXT,
    filled_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_deal_fields_document ON deal_fields(document_id);

  CREATE TABLE IF NOT EXISTS deal_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    signer_id INTEGER,
    type TEXT NOT NULL,
    detail TEXT,
    ip TEXT,
    user_agent TEXT,
    at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_deal_events_document ON deal_events(document_id);

  -- Offsite backup bookkeeping (server/backup.ts). One row per run, and one
  -- per document file already copied offsite so the nightly job only
  -- uploads what is new.
  CREATE TABLE IF NOT EXISTS backup_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,            -- full | documents
    status TEXT NOT NULL,          -- running | ok | error
    db_bytes INTEGER,
    db_key TEXT,
    files_uploaded INTEGER NOT NULL DEFAULT 0,
    files_bytes INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT
  );
  CREATE TABLE IF NOT EXISTS deal_field_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    page_count INTEGER NOT NULL,
    page_sizes TEXT NOT NULL,
    fields TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS form_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'other',
    description TEXT,
    storage_key TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    page_count INTEGER NOT NULL,
    page_sizes TEXT NOT NULL,
    fields TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS deal_inbound_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL DEFAULT 'gmail',
    message_id TEXT NOT NULL UNIQUE,
    deal_id INTEGER,
    from_address TEXT,
    subject TEXT,
    received_at TEXT,
    status TEXT NOT NULL,
    detail TEXT,
    document_ids TEXT NOT NULL DEFAULT '[]',
    processed_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_deal_inbound_deal ON deal_inbound_messages(deal_id);

  CREATE TABLE IF NOT EXISTS backup_files (
    path TEXT PRIMARY KEY,         -- relative to DOCUMENTS_ROOT
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    object_key TEXT NOT NULL,
    uploaded_at TEXT NOT NULL
  );
`);

// Migration: phase-two deal columns (CRM link, inbox address, document source).
try {
  const dealCols = new Set((sqlite.prepare("PRAGMA table_info(deals)").all() as Array<{ name: string }>).map((c) => c.name));
  if (dealCols.size > 0) {
    if (!dealCols.has("crm_contact_fub_id")) sqlite.exec("ALTER TABLE deals ADD COLUMN crm_contact_fub_id TEXT");
    if (!dealCols.has("crm_deal_fub_id")) sqlite.exec("ALTER TABLE deals ADD COLUMN crm_deal_fub_id TEXT");
    if (!dealCols.has("co_contact_fub_ids")) sqlite.exec("ALTER TABLE deals ADD COLUMN co_contact_fub_ids TEXT");
    if (!dealCols.has("inbox_token")) {
      sqlite.exec("ALTER TABLE deals ADD COLUMN inbox_token TEXT");
      console.log("[migration] added crm/inbox columns to deals");
    }
  }
  sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_deals_inbox_token ON deals(inbox_token)");
  // Every deal gets an inbox token, including those created before the column.
  const missing = sqlite.prepare("SELECT id FROM deals WHERE inbox_token IS NULL").all() as Array<{ id: number }>;
  const setTok = sqlite.prepare("UPDATE deals SET inbox_token = ? WHERE id = ?");
  for (const row of missing) setTok.run(randomBytes(5).toString("hex"), row.id);
  const fieldCols = new Set((sqlite.prepare("PRAGMA table_info(deal_fields)").all() as Array<{ name: string }>).map((c) => c.name));
  if (fieldCols.size > 0 && !fieldCols.has("format")) {
    sqlite.exec("ALTER TABLE deal_fields ADD COLUMN format TEXT");
    console.log("[migration] added format to deal_fields");
  }
  const docCols = new Set((sqlite.prepare("PRAGMA table_info(deal_documents)").all() as Array<{ name: string }>).map((c) => c.name));
  if (docCols.size > 0 && !docCols.has("source")) {
    sqlite.exec("ALTER TABLE deal_documents ADD COLUMN source TEXT NOT NULL DEFAULT 'upload'");
    console.log("[migration] added source to deal_documents");
  }
  // Form templates: which template a document came from and the values printed.
  if (docCols.size > 0 && !docCols.has("form_template_id")) {
    sqlite.exec("ALTER TABLE deal_documents ADD COLUMN form_template_id INTEGER");
    sqlite.exec("ALTER TABLE deal_documents ADD COLUMN form_values TEXT");
    console.log("[migration] added form_template_id/form_values to deal_documents");
  }
} catch (e) {
  console.error("[migration] deals phase two:", e);
}

// Envelopes: several documents sent for signature together.
try {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS deal_envelopes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deal_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      message TEXT,
      status TEXT NOT NULL DEFAULT 'sent',
      sent_at TEXT,
      completed_at TEXT,
      voided_at TEXT,
      void_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_deal_envelopes_deal ON deal_envelopes(deal_id);
    CREATE TABLE IF NOT EXISTS deal_envelope_recipients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      envelope_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      consent_at TEXT,
      last_email_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_deal_envelope_recipients_env ON deal_envelope_recipients(envelope_id);
  `);
  const docCols = new Set((sqlite.prepare("PRAGMA table_info(deal_documents)").all() as Array<{ name: string }>).map((c) => c.name));
  if (docCols.size > 0 && !docCols.has("envelope_id")) {
    sqlite.exec("ALTER TABLE deal_documents ADD COLUMN envelope_id INTEGER");
    console.log("[migration] added envelope_id to deal_documents");
  }
} catch (e) {
  console.error("[migration] envelopes:", e);
}

// Migration: add account_user_id to saved_searches so portal users own
// their own rows separately from admin-created searches.
try {
  const cols = sqlite.prepare("PRAGMA table_info(saved_searches)").all() as Array<{ name: string }>;
  if (cols.length > 0 && !cols.some((c) => c.name === "account_user_id")) {
    sqlite.exec("ALTER TABLE saved_searches ADD COLUMN account_user_id INTEGER");
    sqlite.exec("CREATE INDEX IF NOT EXISTS idx_saved_searches_account_user ON saved_searches(account_user_id)");
    console.log("[migration] added account_user_id to saved_searches");
  }
} catch (e) {
  console.error("[migration] saved_searches account_user_id:", e);
}

// Migration: add status column to blog_posts (draft | published). Existing
// rows default to "published" so legacy migrated content stays live.
try {
  const cols = sqlite.prepare("PRAGMA table_info(blog_posts)").all() as Array<{ name: string }>;
  if (cols.length > 0 && !cols.some((c) => c.name === "status")) {
    sqlite.exec("ALTER TABLE blog_posts ADD COLUMN status TEXT NOT NULL DEFAULT 'published'");
    sqlite.exec("CREATE INDEX IF NOT EXISTS idx_blog_posts_status ON blog_posts(status)");
    console.log("[migration] added status to blog_posts");
  }
} catch (e) {
  console.error("[migration] blog_posts status:", e);
}

// Migration: add hero_image_alt to blog_posts — SEO alt text (focus keyword)
// for the hero image. Nullable; client falls back to the post title.
try {
  const cols = sqlite.prepare("PRAGMA table_info(blog_posts)").all() as Array<{ name: string }>;
  if (cols.length > 0 && !cols.some((c) => c.name === "hero_image_alt")) {
    sqlite.exec("ALTER TABLE blog_posts ADD COLUMN hero_image_alt TEXT");
    console.log("[migration] added hero_image_alt to blog_posts");
  }
} catch (e) {
  console.error("[migration] blog_posts hero_image_alt:", e);
}

// Migration: video_upload_date + video_duration on blog_posts — what the
// VideoObject schema needs for a YouTube video the body links to and the
// page embeds (shared/youtube.ts). Nullable; the schema falls back to the
// post date and omits the length when unset.
try {
  const cols = sqlite.prepare("PRAGMA table_info(blog_posts)").all() as Array<{ name: string }>;
  if (cols.length > 0 && !cols.some((c) => c.name === "video_upload_date")) {
    sqlite.exec("ALTER TABLE blog_posts ADD COLUMN video_upload_date TEXT");
    sqlite.exec("ALTER TABLE blog_posts ADD COLUMN video_duration TEXT");
    console.log("[migration] added video_upload_date + video_duration to blog_posts");
  }
} catch (e) {
  console.error("[migration] blog_posts video columns:", e);
}

// One-time backfill (2026-09-17): the one post that already linked a YouTube
// video when the columns arrived, with the values YouTube reports for that
// upload (FZXc9bluIlc). Guarded on video_upload_date IS NULL so it applies
// once and never overrides a later edit from /admin/blog.
try {
  const r = sqlite
    .prepare("UPDATE blog_posts SET video_upload_date = ?, video_duration = ? WHERE slug = ? AND video_upload_date IS NULL")
    .run("2026-08-31T18:20:13Z", "PT12M22S", "the-3m-to-4m-sweet-spot-inside-calgarys-hottest-micro-market");
  if (r.changes > 0) console.log("[migration] backfilled video date + length on the $3M-$4M post");
} catch (e) {
  console.error("[migration] blog_posts video backfill:", e);
}

// Cleanup (2026-10-24): SEO fixes saved post titles ending in
// " — Rivers Real Estate", which the page <title> then appended again and the
// H1 showed. Writes strip it now (upsertBlogPost); this clears the rows
// already saved that way. Idempotent — a clean title is left untouched.
try {
  const rows = sqlite
    .prepare("SELECT slug, title FROM blog_posts WHERE title LIKE '%Rivers Real Estate%'")
    .all() as Array<{ slug: string; title: string }>;
  const update = sqlite.prepare("UPDATE blog_posts SET title = ? WHERE slug = ?");
  for (const r of rows) {
    const clean = stripSiteName(r.title);
    if (clean !== r.title) {
      update.run(clean, r.slug);
      console.log(`[migration] stripped site name from blog title: ${r.slug}`);
    }
  }
} catch (e) {
  console.error("[migration] blog_posts title site name:", e);
}

// One-time backfill (2026-07-31): the BOFU cluster cadence assigned one shared
// hero image per 3-post cluster, so recent posts repeated the same 7 images.
// Give each of the 20 most recent posts a unique, topical hero + focus-keyword
// alt text. Guarded on hero_image_alt IS NULL so it applies exactly once per
// row and never clobbers later manual edits from /admin/blog.
try {
  const heroBackfill: Array<[slug: string, photo: string, alt: string]> = [
    ["vacant-vs-occupied-luxury-listings-which-sells-faster-in-calgary", "photo-1513694203232-719a280e022f", "vacant vs occupied luxury listings Calgary"],
    ["luxury-home-staging-in-calgary-costs-and-real-roi", "photo-1618221195710-dd6b41faaea6", "luxury home staging Calgary"],
    ["should-you-stage-your-luxury-calgary-home-before-listing", "photo-1616486338812-3dadae4b4ace", "staging a luxury Calgary home before listing"],
    ["should-you-pre-inspect-your-calgary-luxury-home-before-listing", "photo-1454165804606-c3d57bc86b40", "pre-listing home inspection Calgary"],
    ["stucco-attic-rain-and-other-calgary-specific-inspection-issues", "photo-1523217582562-09d0def993a6", "Calgary stucco and attic rain inspection issues"],
    ["what-a-calgary-luxury-home-inspection-actually-finds", "photo-1621905251189-08b45d6a269e", "Calgary luxury home inspection"],
    ["springbank-hill-schools-amenities-and-mountain-access", "photo-1464822759023-fed622ff2c3b", "Springbank Hill mountain access"],
    ["springbank-hill-estate-homes-lot-sizes-views-and-walk-outs", "photo-1558036117-15d82a90b9b1", "Springbank Hill estate homes"],
    ["living-in-springbank-hill-the-calgary-luxury-buyers-guide", "photo-1570129477492-45c003edd2be", "living in Springbank Hill Calgary"],
    ["east-village-luxury-condos-modern-towers-and-the-true-cost-of-ownership", "photo-1460317442991-0ec209397118", "East Village Calgary luxury condos"],
    ["eau-claire-luxury-condos-buildings-views-and-price-per-square-foot", "photo-1600210492486-724fe5c67fb0", "Eau Claire Calgary luxury condos"],
    ["calgarys-top-luxury-condo-districts-mission-eau-claire-and-east-village-compared", "photo-1449157291145-7efd050a4d0e", "Calgary luxury condo districts"],
    ["how-calgarys-market-cycle-affects-luxury-days-on-market", "photo-1494526585095-c41746248156", "Calgary luxury days on market"],
    ["the-5-best-streets-in-aspen-woods-for-luxury-buyers", "photo-1600047509807-ba8f99d2cdde", "best streets in Aspen Woods Calgary"],
    ["aspen-woods-real-estate-price-points-build-era-and-architecture", "photo-1600047509358-9dc75507daeb", "Aspen Woods real estate architecture"],
    ["living-in-aspen-woods-the-calgary-luxury-buyers-guide", "photo-1600566753086-00f18fb6b3ea", "living in Aspen Woods Calgary"],
    ["spring-vs-fall-luxury-listing-strategy-in-calgary", "photo-1523712999610-f77fbcfc3843", "spring vs fall home listing Calgary"],
    ["when-to-sell-a-luxury-home-in-calgary-a-month-by-month-guide", "photo-1506784983877-45594efa4cbe", "when to sell a luxury home in Calgary"],
    ["alberta-closing-costs-for-sellers-lawyer-fees-rpr-and-mortgage-penalties", "photo-1450101499163-c8848c66ca85", "Alberta seller closing costs"],
    ["how-calgary-luxury-realtor-commissions-actually-work", "photo-1521791136064-7986c2920216", "Calgary luxury realtor commissions"],
  ];
  const applyHero = sqlite.prepare(
    "UPDATE blog_posts SET hero_image = ?, hero_image_alt = ? WHERE slug = ? AND hero_image_alt IS NULL",
  );
  let heroApplied = 0;
  for (const [slug, photo, alt] of heroBackfill) {
    const url = `https://images.unsplash.com/${photo}?w=1600&q=85&fm=jpg&auto=format`;
    heroApplied += applyHero.run(url, alt, slug).changes;
  }
  if (heroApplied > 0) console.log(`[migration] backfilled unique hero images + alt text on ${heroApplied} blog posts`);

  // Correction pass for DBs that received the first (2026-07-31) backfill,
  // which mis-assigned three photos (a Toronto skyline on the condo-districts
  // post, and swapped inspection/estate shots). Keyed on the wrong URL, so it
  // fires once and never touches manual edits.
  const heroFixes: Array<[slug: string, wrongPhoto: string, photo: string]> = [
    ["springbank-hill-estate-homes-lot-sizes-views-and-walk-outs", "photo-1454165804606", "photo-1558036117-15d82a90b9b1"],
    ["should-you-pre-inspect-your-calgary-luxury-home-before-listing", "photo-1581092160562", "photo-1454165804606-c3d57bc86b40"],
    ["calgarys-top-luxury-condo-districts-mission-eau-claire-and-east-village-compared", "photo-1486325212027", "photo-1449157291145-7efd050a4d0e"],
  ];
  const applyFix = sqlite.prepare(
    "UPDATE blog_posts SET hero_image = ? WHERE slug = ? AND hero_image LIKE ?",
  );
  let heroFixed = 0;
  for (const [slug, wrongPhoto, photo] of heroFixes) {
    const url = `https://images.unsplash.com/${photo}?w=1600&q=85&fm=jpg&auto=format`;
    heroFixed += applyFix.run(url, slug, `%${wrongPhoto}%`).changes;
  }
  if (heroFixed > 0) console.log(`[migration] corrected ${heroFixed} backfilled hero images`);
} catch (e) {
  console.error("[migration] blog_posts hero backfill:", e);
}

// Migration: add link_url + variants columns to existing social_posts rows.
try {
  const cols = sqlite.prepare("PRAGMA table_info(social_posts)").all() as Array<{ name: string }>;
  if (cols.length > 0) {
    const existing = new Set(cols.map((c) => c.name));
    if (!existing.has("link_url")) {
      sqlite.exec("ALTER TABLE social_posts ADD COLUMN link_url TEXT");
      console.log("[migration] added link_url to social_posts");
    }
    if (!existing.has("variants")) {
      sqlite.exec("ALTER TABLE social_posts ADD COLUMN variants TEXT NOT NULL DEFAULT '{}'");
      console.log("[migration] added variants to social_posts");
    }
    if (!existing.has("media_urls")) {
      sqlite.exec("ALTER TABLE social_posts ADD COLUMN media_urls TEXT NOT NULL DEFAULT '[]'");
      console.log("[migration] added media_urls to social_posts");
    }
  }
} catch (err) {
  console.error("[migration] social_posts column add failed:", err);
}

// Migration: add address_aliases + long-form copy columns to condo_buildings.
try {
  const cols = sqlite.prepare("PRAGMA table_info(condo_buildings)").all() as Array<{ name: string }>;
  if (cols.length > 0) {
    const existing = new Set(cols.map((c) => c.name));
    if (!existing.has("address_aliases")) {
      sqlite.exec("ALTER TABLE condo_buildings ADD COLUMN address_aliases TEXT");
      console.log("[migration] added address_aliases to condo_buildings");
    }
    const longFormCols: Array<[string, string]> = [
      ["location_copy",  "ALTER TABLE condo_buildings ADD COLUMN location_copy TEXT NOT NULL DEFAULT '[]'"],
      ["dining_copy",    "ALTER TABLE condo_buildings ADD COLUMN dining_copy TEXT NOT NULL DEFAULT '[]'"],
      ["shopping_copy",  "ALTER TABLE condo_buildings ADD COLUMN shopping_copy TEXT NOT NULL DEFAULT '[]'"],
      ["community_copy", "ALTER TABLE condo_buildings ADD COLUMN community_copy TEXT NOT NULL DEFAULT '[]'"],
      ["schools_copy",   "ALTER TABLE condo_buildings ADD COLUMN schools_copy TEXT NOT NULL DEFAULT '[]'"],
    ];
    for (const [name, ddl] of longFormCols) {
      if (!existing.has(name)) {
        sqlite.exec(ddl);
        console.log(`[migration] added ${name} to condo_buildings`);
      }
    }
  }
} catch (err) {
  console.error("[migration] condo_buildings copy-fields add failed:", err);
}

// --- Lightweight migrations (additive only) ---
// Add new columns to mls_listings if missing. SQLite ALTER TABLE ADD COLUMN is
// idempotent only if we check first — easiest path is PRAGMA table_info.
try {
  const cols = sqlite.prepare("PRAGMA table_info(mls_listings)").all() as Array<{ name: string }>;
  if (cols.length > 0) {
    const existing = new Set(cols.map((c) => c.name));
    const additions: Array<[string, string]> = [
      ["listing_key", "INTEGER"],
      ["structure_type", "TEXT"],
      ["architectural_style", "TEXT"],
      ["levels", "TEXT"],
      ["basement", "TEXT"],
      ["basement_development", "TEXT"],
      ["parking_features", "TEXT"],
      ["garage_yn", "INTEGER"],
      ["lot_features", "TEXT"],
      ["laundry_features", "TEXT"],
      ["appliances", "TEXT"],
      ["cooling", "TEXT"],
      ["heating", "TEXT"],
      ["flooring", "TEXT"],
      ["fireplaces_total", "INTEGER"],
      ["fireplace_features", "TEXT"],
      ["pool_private_yn", "INTEGER"],
      ["pool_features", "TEXT"],
      ["waterfront_yn", "INTEGER"],
      ["view", "TEXT"],
      ["subdivision", "TEXT"],
      ["district", "TEXT"],
      ["condo_fee", "INTEGER"],
      ["association_fee_includes", "TEXT"],
      ["association_amenities", "TEXT"],
      ["accessibility_features", "TEXT"],
      ["inclusions", "TEXT"],
      ["exclusions", "TEXT"],
      ["zoning", "TEXT"],
      ["suite", "TEXT"],
      ["lot_sqft", "INTEGER"],
      ["legal_suite_yn", "INTEGER"],
      ["suite_location", "TEXT"],
      ["previous_price", "INTEGER"],
      ["price_changed_at", "TEXT"],
      ["removed_at", "TEXT"],
      ["removed_reason", "TEXT"],
      ["status_changed_at", "TEXT"],
    ];
    for (const [name, type] of additions) {
      if (!existing.has(name)) {
        sqlite.exec(`ALTER TABLE mls_listings ADD COLUMN ${name} ${type}`);
        console.log(`[migration] added ${name} to mls_listings`);
      }
    }
  }
} catch (err) {
  console.error("[migration] failed to add mls_listings columns:", err);
}

// Tours: add google_event_id for two-way Calendar sync.
try {
  const cols = sqlite.prepare("PRAGMA table_info(tours)").all() as Array<{ name: string }>;
  if (cols.length > 0) {
    const existing = new Set(cols.map((c) => c.name));
    if (!existing.has("google_event_id")) {
      sqlite.exec("ALTER TABLE tours ADD COLUMN google_event_id TEXT");
      console.log("[migration] added google_event_id to tours");
    }
    // Showings: client snapshot + invite tracking (see tours in shared/schema.ts).
    const add: Array<[string, string]> = [
      ["appointment_address", "TEXT"],
      ["duration_minutes", "INTEGER NOT NULL DEFAULT 60"],
      ["client_name", "TEXT"],
      ["client_email", "TEXT"],
      ["client_phone", "TEXT"],
      ["contact_fub_id", "TEXT"],
      ["notify_client", "INTEGER NOT NULL DEFAULT 1"],
      ["invite_channel", "TEXT"],
      ["invite_sequence", "INTEGER NOT NULL DEFAULT 0"],
      ["invited_at", "TEXT"],
      ["invite_error", "TEXT"],
      ["reminder_sent_at", "TEXT"],
      ["reminder_error", "TEXT"],
    ];
    for (const [name, type] of add) {
      if (!existing.has(name)) sqlite.exec(`ALTER TABLE tours ADD COLUMN ${name} ${type}`);
    }
  }
} catch (err) {
  console.error("[migration] failed to add google_event_id column:", err);
}

// One-time data fixes, each recorded by name so it runs once.
sqlite.exec(`CREATE TABLE IF NOT EXISTS app_migrations (name TEXT PRIMARY KEY, ran_at TEXT NOT NULL)`);
function runOnce(name: string, fn: () => void) {
  if (sqlite.prepare(`SELECT 1 FROM app_migrations WHERE name = ?`).get(name)) return;
  sqlite.transaction(() => {
    fn();
    sqlite.prepare(`INSERT INTO app_migrations (name, ran_at) VALUES (?, ?)`).run(name, new Date().toISOString());
  })();
}

// Until the sync stopped overwriting it, mls_listings.created_at was the time
// of the latest sync for every row, so every listing looked brand new to the
// alerts. Reset it to the MLS list date (else the status change time, else a
// date old enough to never count as new). Listings first seen from now on
// keep the time the sync first saw them.
export function resetMlsCreatedAtFromListDate(): number {
  return sqlite
    .prepare(
      `UPDATE mls_listings SET created_at = CASE
         WHEN list_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' THEN substr(list_date, 1, 10) || 'T12:00:00.000Z'
         WHEN status_changed_at IS NOT NULL AND status_changed_at <> '' THEN status_changed_at
         ELSE '2000-01-01T00:00:00.000Z'
       END`,
    )
    .run().changes;
}
try {
  runOnce("mls_listings_created_at_from_list_date", () => {
    const n = resetMlsCreatedAtFromListDate();
    if (n) console.log(`[migration] reset created_at on ${n} MLS listings from their list date`);
  });
} catch (err) {
  console.error("[migration] failed to reset MLS listing created_at:", err);
}

// Bookings: text reminder tracking (idempotent).
try {
  const cols = sqlite.prepare("PRAGMA table_info(bookings)").all() as Array<{ name: string }>;
  if (cols.length > 0) {
    const existing = new Set(cols.map((c) => c.name));
    const add: Array<[string, string]> = [
      ["notify_invitee", "INTEGER NOT NULL DEFAULT 1"],
      ["reminder_sent_at", "TEXT"],
      ["reminder_error", "TEXT"],
    ];
    for (const [name, type] of add) {
      if (!existing.has(name)) sqlite.exec(`ALTER TABLE bookings ADD COLUMN ${name} ${type}`);
    }
  }
} catch (err) {
  console.error("[migration] failed to add booking reminder columns:", err);
}

// Saved-searches table additions for unified alerts (idempotent).
try {
  const cols = sqlite.prepare("PRAGMA table_info(saved_searches)").all() as Array<{ name: string }>;
  if (cols.length > 0) {
    const existing = new Set(cols.map((c) => c.name));
    const additions: Array<[string, string]> = [
      ["lead_id", "INTEGER"],
      ["email_recipient", "TEXT"],
      ["alert_type", "TEXT NOT NULL DEFAULT 'listings'"],
      ["frequency", "TEXT NOT NULL DEFAULT 'daily'"],
      ["instant", "INTEGER NOT NULL DEFAULT 0"],
      ["active", "INTEGER NOT NULL DEFAULT 1"],
      ["last_sent_at", "TEXT"],
      ["last_match_count", "INTEGER NOT NULL DEFAULT 0"],
      // Property alerts set up from a CRM contact (server/contact-alerts.ts).
      ["contact_fub_id", "TEXT"],
    ];
    for (const [name, type] of additions) {
      if (!existing.has(name)) {
        sqlite.exec(`ALTER TABLE saved_searches ADD COLUMN ${name} ${type}`);
        console.log(`[migration] added ${name} to saved_searches`);
      }
    }
    sqlite.exec("CREATE INDEX IF NOT EXISTS idx_saved_searches_contact ON saved_searches(contact_fub_id)");
  }
} catch (err) {
  console.error("[migration] failed to add saved_searches columns:", err);
}

// One-time data migration: copy lead_alerts rows into saved_searches so the
// unified table is the canonical source for the cron. Migrated rows are
// flagged via the lead_id column. lead_alerts table is not dropped — kept
// as a read-only audit trail.
try {
  const oldRows = sqlite
    .prepare("SELECT * FROM lead_alerts WHERE active = 1")
    .all() as Array<any>;
  if (oldRows.length > 0) {
    const existing = sqlite
      .prepare("SELECT lead_id, name FROM saved_searches WHERE lead_id IS NOT NULL")
      .all() as Array<{ lead_id: number; name: string }>;
    const existingKey = new Set(existing.map((r) => `${r.lead_id}::${r.name}`));
    let migrated = 0;
    for (const r of oldRows) {
      const key = `${r.lead_id}::${r.label}`;
      if (existingKey.has(key)) continue;
      sqlite
        .prepare(
          `INSERT INTO saved_searches (
            user_id, lead_id, name, filters, email_alerts, alert_type, frequency,
            instant, active, last_sent_at, last_match_count, created_at
          ) VALUES (?, ?, ?, ?, 1, 'listings', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          1, // Spencer's user id
          r.lead_id,
          r.label,
          r.filters,
          r.frequency ?? "daily",
          r.instant ?? 0,
          r.active ?? 1,
          r.last_sent_at,
          r.last_match_count ?? 0,
          r.created_at ?? new Date().toISOString(),
        );
      migrated++;
    }
    if (migrated > 0) {
      console.log(`[migration] copied ${migrated} lead_alerts rows into saved_searches`);
    }
  }
} catch (err) {
  console.error("[migration] lead_alerts -> saved_searches copy failed:", err);
}

// Neighbourhoods table additions (idempotent).
try {
  const cols = sqlite.prepare("PRAGMA table_info(neighbourhoods)").all() as Array<{ name: string }>;
  if (cols.length > 0) {
    const existing = new Set(cols.map((c) => c.name));
    const additions: Array<[string, string]> = [
      ["real_estate_copy", "TEXT NOT NULL DEFAULT '[]'"],
      ["life_copy", "TEXT NOT NULL DEFAULT '[]'"],
      ["quadrant", "TEXT NOT NULL DEFAULT 'city-centre'"],
      ["borders", "TEXT NOT NULL DEFAULT '{}'"],
      ["schools", "TEXT NOT NULL DEFAULT '[]'"],
      ["zone", "TEXT NOT NULL DEFAULT 'City Centre & Inner-City'"],
      ["condo_buildings_list", "TEXT NOT NULL DEFAULT '[]'"],
      ["hero_credit", "TEXT NOT NULL DEFAULT ''"],
      // OSM boundary cache (see server/neighbourhood-polygons.ts):
      // NULL = never fetched, "" = fetched-but-no-match, else GeoJSON geometry.
      ["polygon", "TEXT"],
      ["polygon_fetched_at", "TEXT"],
    ];
    for (const [name, type] of additions) {
      if (!existing.has(name)) {
        sqlite.exec(`ALTER TABLE neighbourhoods ADD COLUMN ${name} ${type}`);
        console.log(`[migration] added ${name} to neighbourhoods`);
      }
    }
  }
} catch (err) {
  console.error("[migration] failed to add neighbourhoods columns:", err);
}

// Community reports grew a third page (sales by price band).
try {
  const cols = sqlite.prepare("PRAGMA table_info(market_reports)").all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "png3_path")) {
    sqlite.exec(`ALTER TABLE market_reports ADD COLUMN png3_path TEXT`);
    console.log("[migration] added png3_path to market_reports");
  }
} catch (err) {
  console.error("[migration] failed to add png3_path to market_reports:", err);
}

// Custom market reports filter sold history on garage, basement and lot
// features, which the history sync didn't keep before; and a filtered report
// or monthly-set entry records the filters it was made with.
try {
  const histCols = new Set((sqlite.prepare("PRAGMA table_info(mls_history)").all() as Array<{ name: string }>).map((c) => c.name));
  for (const [name, type] of [
    ["garage_spaces", "INTEGER"],
    ["parking_features", "TEXT"],
    ["basement", "TEXT"],
    ["basement_development", "TEXT"],
    ["lot_features", "TEXT"],
    ["architectural_style", "TEXT"],
    ["suite", "TEXT"],
    ["lot_sqft", "INTEGER"],
  ] as const) {
    if (histCols.size > 0 && !histCols.has(name)) {
      sqlite.exec(`ALTER TABLE mls_history ADD COLUMN ${name} ${type}`);
      console.log(`[migration] added ${name} to mls_history`);
    }
  }
  for (const table of ["market_reports", "market_report_presets"]) {
    const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (cols.length > 0 && !cols.some((c) => c.name === "filters_json")) {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN filters_json TEXT`);
      console.log(`[migration] added filters_json to ${table}`);
    }
  }
} catch (err) {
  console.error("[migration] failed to add custom-report columns:", err);
}

// The columns MLS search result cards and map pins actually render (see
// ResultCard / map popup in client/src/pages/mls-search.tsx). "card" view
// returns only these — the search page doesn't need descriptions, feature
// lists or agent details for 50 rows at a time.
const CARD_COLUMNS = [
  "id", "mlsNumber", "listingKey", "status", "listPrice", "soldPrice", "streetNumber", "streetName", "unit",
  "fullAddress", "neighbourhood", "city", "province", "postalCode", "lat", "lng", "propertyType", "propertySubType",
  "beds", "baths", "halfBaths", "sqft", "yearBuilt", "subdivision", "district", "condoFee", "previousPrice",
  "priceChangedAt", "listDate", "daysOnMarket", "listOffice", "heroImage", "photoCount", "syncedAt",
] as const;
function pickCardColumns<T extends Record<string, unknown>>(cols: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const k of CARD_COLUMNS) if (k in cols) out[k] = cols[k];
  return out as Partial<T>;
}

// Targeted indexes for the listing queries that used to read every row.
// mls_listings carries each listing's raw RETS record (raw_json), so a full
// scan reads ~370MB — 1-2s per query on the shared CPU. Since the sync never
// deletes, ~70% of rows are "Removed" listings these queries don't want.
//   - subdivision / district / city: the DISTINCT lists (community matching
//     on every neighbourhood page, the search filter lists) become index-only.
//   - status + lower(subdivision): a community's active listings. The
//     expression must match the query's exactly (listMlsBySubdivision).
//   - status + city: active-by-city and the default Calgary search.
//   - status + lat + lng: the near-point fallback (listMlsNearPoint).
// IF NOT EXISTS makes this a no-op after the first boot that builds them.
try {
  const t0 = Date.now();
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_mls_subdivision ON mls_listings(subdivision);
    CREATE INDEX IF NOT EXISTS idx_mls_district ON mls_listings(district);
    CREATE INDEX IF NOT EXISTS idx_mls_city ON mls_listings(city);
    CREATE INDEX IF NOT EXISTS idx_mls_status_subdivision_lower ON mls_listings(status, lower(subdivision));
    CREATE INDEX IF NOT EXISTS idx_mls_status_city ON mls_listings(status, city);
    CREATE INDEX IF NOT EXISTS idx_mls_status_geo ON mls_listings(status, lat, lng);
    CREATE INDEX IF NOT EXISTS idx_mls_status_address ON mls_listings(status, lower(trim(full_address)));
  `);
  // Planner statistics (sqlite_stat1) were lost in the 2026-10-12 restore and
  // new indexes need them to be chosen well. analysis_limit samples each
  // index instead of reading it whole, so this stays fast; skip if present.
  const hasStats = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_stat1'").get();
  if (!hasStats) {
    sqlite.pragma("analysis_limit = 1000");
    sqlite.exec("ANALYZE");
  }
  const ms = Date.now() - t0;
  if (ms > 500) console.log(`[migration] listing indexes/statistics ready in ${ms}ms`);
} catch (err) {
  console.error("[migration] failed to create listing indexes:", err);
}

export const db = drizzle(sqlite);

// Convert raw row → public-shape (parse JSON arrays)
/** A blog post as listings return it — everything but the article body. */
// Summaries carry neither the body nor the video fields: the cards and the
// admin list show neither, and the article page fetches the full row.
export type BlogPostSummary = Omit<BlogPost, "body" | "videoUploadDate" | "videoDuration">;

/** List-view shapes: identity and metadata, without the long-form copy. */
export type NeighbourhoodSummary = Pick<
  Neighbourhood,
  "slug" | "name" | "tagline" | "quadrant" | "zone" | "heroImage" | "heroCredit"
  | "centerLat" | "centerLng" | "avgPrice" | "activeCount" | "sortOrder"
>;
export type CondoSummary = Pick<
  CondoBuilding,
  "slug" | "name" | "tagline" | "address" | "neighbourhoodSlug" | "neighbourhood"
  | "quadrant" | "units" | "stories" | "builtIn" | "developer" | "lat" | "lng"
  | "heroImage" | "sortOrder" | "featured"
>;

export type PublicListing = Omit<ListingRow, "features" | "gallery"> & {
  features: string[];
  gallery: string[];
};

function toPublicListing(row: ListingRow): PublicListing {
  return {
    ...row,
    features: safeParseArray(row.features),
    gallery: safeParseArray(row.gallery),
  };
}

function safeParseArray(s: string | null | undefined): string[] {
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function stripUser(u: User): PublicUser {
  const { passwordHash, ...rest } = u;
  return rest;
}

export interface IStorage {
  // Users
  getUserById(id: number): User | undefined;
  getUserByEmail(email: string): User | undefined;
  createUser(data: { email: string; passwordHash: string; name: string; title?: string; avatar?: string; phone?: string }): User;

  // Listings
  listListings(opts?: { status?: string }): PublicListing[];
  getListingById(id: string): PublicListing | undefined;
  getListingBySlug(slug: string): PublicListing | undefined;
  createListing(data: any, userId: number): PublicListing;
  updateListing(id: string, patch: any): PublicListing | undefined;
  deleteListing(id: string): boolean;
  incrementViews(id: string): void;

  // Leads
  listLeads(): Lead[];
  getLead(id: number): Lead | undefined;
  createLead(data: InsertLead): Lead;
  updateLeadStatus(id: number, status: string): Lead | undefined;

  // Messages
  listMessagesByLead(leadId: number): Message[];
  createMessage(data: InsertMessage): Message;

  // Tours
  listTours(): Tour[];
  createTour(data: InsertTour): Tour;
  getTour(id: number): Tour | undefined;
  updateTour(id: number, patch: Partial<Omit<Tour, "id" | "createdAt">>): Tour | undefined;
  updateTourStatus(id: number, status: string): Tour | undefined;
}

// trailing storage methods are on DatabaseStorage above

// Normalize a Calgary street name so listings match seed data regardless of
// whether the broker wrote "Ave"/"Avenue", "St"/"Street", "NW"/"N.W.", etc.
// Returns lowercase, single-spaced, suffix-expanded.
const STREET_SUFFIX_MAP: Record<string, string> = {
  ave: "avenue",
  av: "avenue",
  st: "street",
  rd: "road",
  blvd: "boulevard",
  dr: "drive",
  cres: "crescent",
  cr: "crescent",
  pl: "place",
  ct: "court",
  trl: "trail",
  hwy: "highway",
  ln: "lane",
  pkwy: "parkway",
  pk: "park",
  cir: "circle",
  ter: "terrace",
  way: "way",
  bay: "bay",
  cl: "close",
  cv: "cove",
  pt: "point",
  hts: "heights",
  vw: "view",
  gr: "green",
  gdns: "gardens",
  mews: "mews",
  ml: "mile",
  pls: "plaza",
  hl: "hill",
};
const QUADRANT_MAP: Record<string, string> = {
  nw: "nw",
  ne: "ne",
  sw: "sw",
  se: "se",
  "n.w.": "nw",
  "n.e.": "ne",
  "s.w.": "sw",
  "s.e.": "se",
  northwest: "nw",
  northeast: "ne",
  southwest: "sw",
  southeast: "se",
  north: "n",
  south: "s",
  east: "e",
  west: "w",
};
export function normalizeStreetName(raw: string | null | undefined): string {
  if (!raw) return "";
  const tokens = String(raw)
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const expanded = tokens.map((t) => {
    if (STREET_SUFFIX_MAP[t]) return STREET_SUFFIX_MAP[t];
    if (QUADRANT_MAP[t]) return QUADRANT_MAP[t];
    return t;
  });
  return expanded.join(" ");
}

// ---- Newsletter row shapes ---------------------------------------------------------

export interface NewsletterSubscriber {
  id: number;
  email: string;
  firstName: string | null;
  lastName: string | null;
  status: "subscribed" | "unsubscribed" | "bounced" | "complained";
  source: string;
  consentSource: string | null;
  consentAt: string | null;
  token: string;
  statusChangedAt: string | null;
  statusReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewsletterIssueRow {
  id: number;
  period: string;
  subject: string;
  preheader: string | null;
  contentJson: string;
  status: "draft" | "scheduled" | "sending" | "sent";
  scheduledFor: string | null;
  sentAt: string | null;
  recipients: number;
  delivered: number;
  failed: number;
  createdAt: string;
  updatedAt: string;
}

const SUBSCRIBER_COLS = `id, email, first_name AS firstName, last_name AS lastName, status, source,
  consent_source AS consentSource, consent_at AS consentAt, token, status_changed_at AS statusChangedAt,
  status_reason AS statusReason, created_at AS createdAt, updated_at AS updatedAt`;

const ISSUE_COLS = `id, period, subject, preheader, content_json AS contentJson, status, scheduled_for AS scheduledFor,
  sent_at AS sentAt, recipients, delivered, failed, created_at AS createdAt, updated_at AS updatedAt`;

// Page names are display labels; CREB subdivision values are the
// authoritative community signal. Both are compared through this key
// (lowercase, & → and, strip all non-alphanumerics).
export function subdivisionNormKey(s: string): string {
  return s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");
}

/**
 * Every normalized CREB subdivision key that belongs to a neighbourhood page:
 * its name, its name without a trailing "(Qualifier)", and curated aliases
 * that can't be derived by normalization alone. Shared by the listing match
 * cascade and the community-report lookup so the two always agree.
 */
export function neighbourhoodSubdivisionKeys(n: { slug: string; name: string }): Set<string> {
  const SUBDIVISION_ALIASES: Record<string, string[]> = {
    "bridgeland-riverside": ["Bridgeland/Riverside"],
    "heritage-pointe": ["Heritage Point"],
  };
  const baseName = n.name.replace(/\s*\([^)]*\)\s*$/, "").trim();
  const keys = new Set([subdivisionNormKey(n.name), subdivisionNormKey(baseName)]);
  for (const a of SUBDIVISION_ALIASES[n.slug] ?? []) keys.add(subdivisionNormKey(a));
  return keys;
}

export class DatabaseStorage implements IStorage {
  private mlsSlugCache: Map<string, string> | null = null;
  private mlsSlugLookup: Map<string, string> | null = null;
  private mlsLegacySlugLookup: Map<string, string> | null = null;
  // Users
  getUserById(id: number) {
    return db.select().from(users).where(eq(users.id, id)).get();
  }
  getUserByEmail(email: string) {
    return db.select().from(users).where(eq(users.email, email)).get();
  }
  createUser(data: { email: string; passwordHash: string; name: string; title?: string; avatar?: string; phone?: string }) {
    return db
      .insert(users)
      .values({
        email: data.email,
        passwordHash: data.passwordHash,
        name: data.name,
        title: data.title ?? null,
        avatar: data.avatar ?? null,
        phone: data.phone ?? null,
      })
      .returning()
      .get();
  }

  // Listings
  listListings() {
    const rows = db
      .select()
      .from(listings)
      .orderBy(desc(listings.createdAt))
      .all();
    return rows.map(toPublicListing);
  }
  getListingById(id: string) {
    const row = db.select().from(listings).where(eq(listings.id, id)).get();
    return row ? toPublicListing(row) : undefined;
  }
  getListingBySlug(slug: string) {
    const row = db.select().from(listings).where(eq(listings.slug, slug)).get();
    return row ? toPublicListing(row) : undefined;
  }
  createListing(data: any, userId: number) {
    const id = data.id ?? `l-${Date.now().toString(36)}`;
    const row = db
      .insert(listings)
      .values({
        id,
        slug: data.slug,
        title: data.title,
        address: data.address,
        neighbourhood: data.neighbourhood,
        city: data.city ?? "Calgary, AB",
        price: data.price,
        beds: data.beds,
        baths: data.baths,
        sqft: data.sqft,
        lotSize: data.lotSize ?? null,
        yearBuilt: data.yearBuilt,
        type: data.type,
        status: data.status ?? "active",
        description: data.description,
        features: JSON.stringify(data.features ?? []),
        heroImage: data.heroImage,
        gallery: JSON.stringify(data.gallery ?? []),
        lat: data.lat,
        lng: data.lng,
        userId,
      })
      .returning()
      .get();
    return toPublicListing(row);
  }
  updateListing(id: string, patch: any) {
    const update: any = { ...patch };
    if (Array.isArray(update.features)) update.features = JSON.stringify(update.features);
    if (Array.isArray(update.gallery)) update.gallery = JSON.stringify(update.gallery);
    delete update.id;
    delete update.createdAt;
    const row = db
      .update(listings)
      .set(update)
      .where(eq(listings.id, id))
      .returning()
      .get();
    return row ? toPublicListing(row) : undefined;
  }
  deleteListing(id: string) {
    const r = db.delete(listings).where(eq(listings.id, id)).run();
    return r.changes > 0;
  }
  incrementViews(id: string) {
    const row = db.select().from(listings).where(eq(listings.id, id)).get();
    if (!row) return;
    db.update(listings)
      .set({ views: (row.views ?? 0) + 1 })
      .where(eq(listings.id, id))
      .run();
  }

  // Leads
  listLeads() {
    return db.select().from(leads).orderBy(desc(leads.createdAt)).all();
  }
  getLead(id: number) {
    return db.select().from(leads).where(eq(leads.id, id)).get();
  }
  /**
   * Set by server/contacts.ts: makes sure every new lead has a CRM contact.
   * A hook rather than an import so the data layer doesn't depend on it.
   */
  onLeadCreated: ((lead: Lead) => void) | null = null;

  createLead(data: InsertLead) {
    const lead = db
      .insert(leads)
      .values({
        listingId: data.listingId ?? null,
        name: data.name,
        email: data.email,
        phone: data.phone ?? null,
        message: data.message,
        source: data.source ?? "Landing page",
        status: data.status ?? "new",
      })
      .returning()
      .get();
    this.onLeadCreated?.(lead);
    return lead;
  }
  updateLeadStatus(id: number, status: string) {
    return db
      .update(leads)
      .set({ status })
      .where(eq(leads.id, id))
      .returning()
      .get();
  }

  // Messages
  listMessagesByLead(leadId: number) {
    return db
      .select()
      .from(messages)
      .where(eq(messages.leadId, leadId))
      .all();
  }
  createMessage(data: InsertMessage) {
    return db
      .insert(messages)
      .values({
        leadId: data.leadId,
        fromAgent: data.fromAgent ?? false,
        body: data.body,
      })
      .returning()
      .get();
  }

  // ---- MLS listings -------------------------------------------------------
  invalidateMlsSlugCaches(): void {
    this.mlsSlugCache = null;
    this.mlsSlugLookup = null;
    this.mlsLegacySlugLookup = null;
  }
  upsertMlsListing(data: InsertMlsListing): MlsListing {
    const existing = db.select().from(mlsListings).where(eq(mlsListings.id, data.id!)).get();
    if (existing) {
      // Track price + status changes for the market snapshot.
      const now = new Date().toISOString();
      const newPrice = (data.listPrice as number | null) ?? null;
      const newStatus = (data.status as string) ?? existing.status;
      const priceChanged =
        newPrice != null && existing.listPrice != null && newPrice !== existing.listPrice;
      const statusChanged = newStatus !== existing.status;
      if (priceChanged || statusChanged) {
        try {
          db.insert(mlsPriceHistory).values({
            listingId: existing.id,
            oldPrice: existing.listPrice,
            newPrice,
            oldStatus: existing.status,
            newStatus,
            changedAt: now,
          }).run();
        } catch (e) {
          console.warn("[storage] price-history insert failed:", (e as any)?.message);
        }
      }
      const patch: any = {
        ...data,
        syncedAt: now,
      };
      // created_at is when the listing first appeared in the feed: instant
      // alerts read it to find listings that are new since their last email.
      // The sync stamps every normalized row with "now", so keep the original.
      delete patch.createdAt;
      if (priceChanged) {
        patch.previousPrice = existing.listPrice;
        patch.priceChangedAt = now;
      }
      // If a previously-Active listing becomes anything else, mark removed and capture reason.
      if (statusChanged && existing.status === "Active" && newStatus !== "Active") {
        patch.removedAt = now;
        patch.removedReason = newStatus;
      }
      // If a previously-removed listing becomes Active again, clear removal markers.
      if (statusChanged && existing.status !== "Active" && newStatus === "Active") {
        patch.removedAt = null;
        patch.removedReason = null;
      }
      return db
        .update(mlsListings)
        .set(patch)
        .where(eq(mlsListings.id, data.id!))
        .returning()
        .get();
    }
    return db.insert(mlsListings).values(data).returning().get();
  }
  /** The recorded sale for a listing, if the sales history has one. */
  getMlsSale(id: string): { closePrice: number | null; closeDate: string | null; daysOnMarket: number | null } | undefined {
    return sqlite
      .prepare(
        `SELECT close_price AS closePrice, close_date AS closeDate, days_on_market AS daysOnMarket
           FROM mls_history WHERE id = ? AND status = 'S'`,
      )
      .get(id) as any;
  }
  /**
   * Why a listing left the market, when the off-market history knows:
   * X Expired, W Withdrawn, T Terminated (S, a sale, is getMlsSale).
   */
  getMlsOffMarket(id: string): { status: "Expired" | "Withdrawn" | "Terminated"; date: string | null } | undefined {
    const r = sqlite
      .prepare(`SELECT status, COALESCE(off_market_date, substr(status_changed_at, 1, 10)) AS date FROM mls_history WHERE id = ? AND status IN ('X', 'W', 'T')`)
      .get(id) as { status: "X" | "W" | "T"; date: string | null } | undefined;
    if (!r) return undefined;
    const label = { X: "Expired", W: "Withdrawn", T: "Terminated" } as const;
    return { status: label[r.status], date: r.date };
  }
  /**
   * The home's current listing, when the one given is off the market and the
   * same address has been listed again: an expired listing relisted under a
   * new MLS number. Same street address and city, still Active.
   * A listing whose feed row had no address is stored with a placeholder
   * ("Calgary, AB"); with no street number there is no home to match.
   */
  getMlsRelisting(listing: Pick<MlsListing, "id" | "status" | "fullAddress" | "city">): MlsListing | undefined {
    if ((listing.status ?? "").toLowerCase() === "active" || !/\d/.test(listing.fullAddress ?? "")) return undefined;
    const row = sqlite
      .prepare(
        `SELECT id FROM mls_listings
          WHERE lower(trim(full_address)) = lower(trim(?)) AND lower(city) = lower(?) AND status = 'Active' AND id != ?
          ORDER BY created_at DESC LIMIT 1`,
      )
      .get(listing.fullAddress, listing.city ?? "", listing.id) as { id: string } | undefined;
    return row ? this.getMlsListingById(row.id) : undefined;
  }
  getMlsListingById(id: string): MlsListing | undefined {
    return db.select().from(mlsListings).where(eq(mlsListings.id, id)).get();
  }
  private ensureMlsSlugCaches(): void {
    if (!this.mlsSlugCache) {
      const sources = db.select({
        id: mlsListings.id,
        mlsNumber: mlsListings.mlsNumber,
        fullAddress: mlsListings.fullAddress,
        subdivision: mlsListings.subdivision,
        neighbourhood: mlsListings.neighbourhood,
        city: mlsListings.city,
        status: mlsListings.status,
        syncedAt: mlsListings.syncedAt,
      }).from(mlsListings).all();
      this.mlsSlugCache = assignMlsSeoSlugs(sources);
      this.mlsSlugLookup = new Map(
        Array.from(this.mlsSlugCache.entries()).map(([id, slug]) => [slug, id]),
      );
    }
  }
  getMlsSeoSlug(listing: MlsListing): string {
    this.ensureMlsSlugCaches();
    return this.mlsSlugCache!.get(listing.id)!;
  }
  getMlsListingBySeoSlug(slug: string): MlsListing | undefined {
    this.ensureMlsSlugCaches();
    const id = this.mlsSlugLookup?.get(slug);
    return id ? this.getMlsListingById(id) : undefined;
  }
  getMlsListingByLegacySeoSlug(slug: string): MlsListing | undefined {
    if (!this.mlsLegacySlugLookup) {
      this.mlsLegacySlugLookup = assignMlsAliasSlugLookup(db.select().from(mlsListings).all());
    }
    const id = this.mlsLegacySlugLookup.get(slug);
    return id ? this.getMlsListingById(id) : undefined;
  }
  countMlsListings(): number {
    const r = db.select({ c: sql<number>`count(*)` }).from(mlsListings).get();
    return Number(r?.c ?? 0);
  }
  countActiveMlsListings(): number {
    const r = db
      .select({ c: sql<number>`count(*)` })
      .from(mlsListings)
      .where(eq(mlsListings.status, "Active"))
      .get();
    return Number(r?.c ?? 0);
  }
  // Returns sorted, deduped, non-empty values for a column on mls_listings.
  // Whitelisted to a fixed set of safe column names — see /api/public/mls/distinct.
  distinctMlsValues(field: "subdivision" | "district" | "city" | "neighbourhood" | "structureType" | "architecturalStyle"): string[] {
    const colMap: Record<string, string> = {
      subdivision: "subdivision",
      district: "district",
      city: "city",
      neighbourhood: "neighbourhood",
      structureType: "structure_type",
      architecturalStyle: "architectural_style",
    };
    const col = colMap[field];
    if (!col) return [];
    const rows = sqlite
      .prepare(
        `SELECT DISTINCT ${col} AS value FROM mls_listings WHERE ${col} IS NOT NULL AND TRIM(${col}) != '' ORDER BY ${col} ASC`,
      )
      .all() as Array<{ value: string }>;
    // Some Pillar 9 fields are comma-separated lists (e.g. "Cul-De-Sac, Treed").
    // Split + dedupe so the dropdown shows individual values, not concatenations.
    const set = new Set<string>();
    for (const r of rows) {
      const v = r.value;
      if (!v) continue;
      // Only split fields known to be multi-value lists. Subdivision, district,
      // city and neighbourhood are atomic so we keep them whole.
      if (field === "structureType" || field === "architecturalStyle") {
        for (const part of v.split(/\s*,\s*/)) {
          const t = part.trim();
          if (t) set.add(t);
        }
      } else {
        set.add(v.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  searchMlsListings(opts: {
    q?: string;
    minPrice?: number;
    maxPrice?: number;
    beds?: number; // minimum
    baths?: number; // minimum
    propertyType?: string;
    propertySubTypes?: string[];
    cities?: string[];
    neighbourhood?: string;
    postalCode?: string;
    statuses?: string[];
    minSqft?: number;
    maxSqft?: number;
    yearMin?: number;
    yearMax?: number;
    garageMin?: number;
    domMax?: number;
    hasPhotos?: boolean;
    garageYn?: boolean;
    poolYn?: boolean;
    waterfrontYn?: boolean;
    airConditioned?: boolean;
    suiteYn?: boolean;
    legalSuiteYn?: boolean;
    suiteLocations?: string[];
    basements?: string[];
    basementDevelopments?: string[];
    parkingFeatures?: string[];
    lotFeatures?: string[];
    laundryFeatures?: string[];
    appliances?: string[];
    levels?: string[];
    structureTypes?: string[];
    architecturalStyles?: string[];
    accessibilityFeatures?: string[];
    associationAmenities?: string[];
    views?: string[];
    subdivisions?: string[];
    districts?: string[];
    keywords?: string; // comma-separated; ALL must appear in description
    condoFeeMax?: number;
    sort?: "price-asc" | "price-desc" | "newest" | "sqft-desc";
    limit?: number;
    offset?: number;
    /** "Sold" status: sales closed in the last N days (default 90). */
    soldDays?: number;
    /**
     * Whether sold prices may be returned. Sold data is VOW content: only
     * signed-in portal clients (or the admin) see it. Signed out, a "Sold"
     * search returns just how many sold homes match, as soldLocked/soldTotal.
     */
    allowSold?: boolean;
    /** "card": only the columns result cards and map pins use. */
    view?: "card" | "full";
  }) {
    // "Sold" isn't a status rows in mls_listings ever carry — a listing that
    // leaves the feed is marked "Removed" with no reason. Sales live in
    // mls_history (status 'S', with close price/date), keyed by the same
    // ListingId, so sold results are history sales joined to their listing
    // row (photos, details, detail page). Sales whose listing predates our
    // sync have no listing row and are left out.
    const wantsSold = !!opts.statuses?.some((st) => st.toLowerCase() === "sold");
    const otherStatuses = (opts.statuses ?? []).filter((st) => st.toLowerCase() !== "sold");
    const where: any[] = [];
    if (opts.beds) where.push(gte(mlsListings.beds, opts.beds));
    if (opts.baths) where.push(gte(mlsListings.baths, opts.baths));
    if (opts.propertyType && opts.propertyType !== "Any") where.push(eq(mlsListings.propertyType, opts.propertyType));
    if (opts.propertySubTypes?.length) {
      where.push(or(...opts.propertySubTypes.map((s) => eq(mlsListings.propertySubType, s)))!);
    }
    if (opts.cities?.length) {
      where.push(or(...opts.cities.map((c) => eq(mlsListings.city, c)))!);
    }
    if (opts.neighbourhood) where.push(eq(mlsListings.neighbourhood, opts.neighbourhood));
    if (opts.postalCode) where.push(like(mlsListings.postalCode, `${opts.postalCode.toUpperCase()}%`));
    if (opts.minSqft) where.push(gte(mlsListings.sqft, opts.minSqft));
    if (opts.maxSqft) where.push(lte(mlsListings.sqft, opts.maxSqft));
    if (opts.yearMin) where.push(gte(mlsListings.yearBuilt, opts.yearMin));
    if (opts.yearMax) where.push(lte(mlsListings.yearBuilt, opts.yearMax));
    if (opts.garageMin) where.push(gte(mlsListings.garageSpaces, opts.garageMin));
    if (opts.domMax != null) where.push(lte(mlsListings.daysOnMarket, opts.domMax));
    if (opts.hasPhotos) where.push(gte(mlsListings.photoCount, 1));
    if (opts.condoFeeMax != null) where.push(lte(mlsListings.condoFee, opts.condoFeeMax));
    if (opts.garageYn != null) where.push(eq(mlsListings.garageYn, opts.garageYn));
    if (opts.poolYn != null) where.push(eq(mlsListings.poolPrivateYn, opts.poolYn));
    if (opts.waterfrontYn != null) where.push(eq(mlsListings.waterfrontYn, opts.waterfrontYn));
    if (opts.airConditioned != null) {
      // Cooling field is a multi-value string like "Central Air, Wall Unit"
      // — anything containing the word "Air" or "Conditioner" counts.
      if (opts.airConditioned) {
        where.push(
          or(
            like(mlsListings.cooling, "%Air%"),
            like(mlsListings.cooling, "%Cool%"),
            like(mlsListings.cooling, "%Conditioner%"),
          )!,
        );
      }
    }
    if (opts.suiteYn != null) {
      // Pillar 9's `Suite` field varies — sometimes "Yes/No", sometimes a
      // descriptive list ("Walk-Up, Separate Entrance"). Treat any non-"No",
      // non-empty value as "has a suite".
      if (opts.suiteYn) {
        where.push(
          and(
            sql`${mlsListings.suite} IS NOT NULL`,
            sql`${mlsListings.suite} != ''`,
            sql`LOWER(${mlsListings.suite}) NOT LIKE 'no%'`,
            sql`LOWER(${mlsListings.suite}) NOT LIKE 'none%'`,
          )!,
        );
      } else {
        where.push(
          or(
            sql`${mlsListings.suite} IS NULL`,
            eq(mlsListings.suite, ""),
            like(sql`LOWER(${mlsListings.suite})`, "no%"),
            like(sql`LOWER(${mlsListings.suite})`, "none%"),
          )!,
        );
      }
    }
    if (opts.legalSuiteYn != null) where.push(eq(mlsListings.legalSuiteYn, opts.legalSuiteYn));
    // For each multi-value list filter, listing matches if ANY of the
    // selected values appears in its RETS string (substring match).
    const matchesAny = (col: any, vals?: string[]) => {
      if (!vals?.length) return null;
      return or(...vals.map((v) => like(col, `%${v}%`)))!;
    };
    const orFilters = [
      matchesAny(mlsListings.basement, opts.basements),
      matchesAny(mlsListings.basementDevelopment, opts.basementDevelopments),
      matchesAny(mlsListings.parkingFeatures, opts.parkingFeatures),
      matchesAny(mlsListings.lotFeatures, opts.lotFeatures),
      matchesAny(mlsListings.laundryFeatures, opts.laundryFeatures),
      matchesAny(mlsListings.appliances, opts.appliances),
      matchesAny(mlsListings.levels, opts.levels),
      matchesAny(mlsListings.structureType, opts.structureTypes),
      matchesAny(mlsListings.architecturalStyle, opts.architecturalStyles),
      matchesAny(mlsListings.accessibilityFeatures, opts.accessibilityFeatures),
      matchesAny(mlsListings.associationAmenities, opts.associationAmenities),
      matchesAny(mlsListings.view, opts.views),
      matchesAny(mlsListings.subdivision, opts.subdivisions),
      matchesAny(mlsListings.district, opts.districts),
      matchesAny(mlsListings.suiteLocation, opts.suiteLocations),
    ];
    for (const f of orFilters) {
      if (f) where.push(f);
    }
    if (opts.q) {
      const q = `%${opts.q}%`;
      where.push(
        or(
          like(mlsListings.fullAddress, q),
          like(mlsListings.neighbourhood, q),
          like(mlsListings.mlsNumber, q),
          like(mlsListings.description, q),
        )!,
      );
    }
    if (opts.keywords) {
      const terms = opts.keywords
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      for (const term of terms) {
        where.push(like(mlsListings.description, `%${term}%`));
      }
    }
    // Two phases. Phase 1 reads only the sort keys of every match (a few
    // columns, no wide text) to order, count and page them; phase 2 loads full
    // rows for just the page being returned. Loading all ~7,000 Calgary
    // matches whole — descriptions, feature lists, the raw RETS record — only
    // to slice 50 of them was most of the search's time.
    type Key = { id: string; price: number; date: string; sqft: number; sold?: { price: number | null; date: string | null; dom: number | null } };
    const keys: Key[] = [];
    const listStatuses = wantsSold ? otherStatuses : opts.statuses ?? [];
    if (!wantsSold || otherStatuses.length) {
      const w = [...where];
      if (listStatuses.length) w.push(or(...listStatuses.map((st) => eq(mlsListings.status, st)))!);
      if (opts.minPrice) w.push(gte(mlsListings.listPrice, opts.minPrice));
      if (opts.maxPrice) w.push(lte(mlsListings.listPrice, opts.maxPrice));
      let qb: any = db
        .select({ id: mlsListings.id, listPrice: mlsListings.listPrice, listDate: mlsListings.listDate, syncedAt: mlsListings.syncedAt, sqft: mlsListings.sqft })
        .from(mlsListings);
      if (w.length) qb = qb.where(and(...w));
      for (const r of qb.all() as Array<{ id: string; listPrice: number; listDate: string | null; syncedAt: string | null; sqft: number | null }>) {
        keys.push({ id: r.id, price: r.listPrice, date: r.listDate ?? r.syncedAt ?? "", sqft: r.sqft ?? 0 });
      }
    }

    // Sales, priced on the sold price.
    let soldLocked = false;
    let soldTotal = 0;
    if (wantsSold) {
      const days = Math.max(1, Math.min(3650, opts.soldDays ?? 90));
      const since = new Date(Date.now() - days * 86400 * 1000).toISOString().slice(0, 10);
      const w = [...where, eq(mlsHistory.status, "S"), gte(mlsHistory.closeDate, since)];
      if (opts.minPrice) w.push(gte(mlsHistory.closePrice, opts.minPrice));
      if (opts.maxPrice) w.push(lte(mlsHistory.closePrice, opts.maxPrice));
      if (opts.domMax != null) w.push(lte(mlsHistory.daysOnMarket, opts.domMax));
      const rows = db
        .select({
          id: mlsListings.id,
          listPrice: mlsListings.listPrice,
          sqft: mlsListings.sqft,
          closePrice: mlsHistory.closePrice,
          closeDate: mlsHistory.closeDate,
          dom: mlsHistory.daysOnMarket,
        })
        .from(mlsListings)
        .innerJoin(mlsHistory, eq(mlsHistory.id, mlsListings.id))
        .where(and(...w))
        .all() as Array<{ id: string; listPrice: number; sqft: number | null; closePrice: number | null; closeDate: string | null; dom: number | null }>;
      soldTotal = rows.length;
      if (!opts.allowSold) {
        soldLocked = true;
      } else {
        for (const r of rows) {
          keys.push({
            id: r.id,
            price: r.closePrice ?? r.listPrice,
            date: r.closeDate ?? "",
            sqft: r.sqft ?? 0,
            sold: { price: r.closePrice, date: r.closeDate, dom: r.dom },
          });
        }
      }
    }

    // One ordering across both: newest = most recent list date (active) or
    // close date (sold); price = asking or sold price.
    const cmp: Record<string, (a: Key, b: Key) => number> = {
      "price-asc": (a, b) => a.price - b.price,
      "price-desc": (a, b) => b.price - a.price,
      "sqft-desc": (a, b) => b.sqft - a.sqft,
      newest: (a, b) => (b.date || "").localeCompare(a.date || ""),
    };
    keys.sort(cmp[opts.sort ?? "newest"] ?? cmp.newest);

    const total = keys.length;
    const limit = opts.limit ?? 24;
    const offset = opts.offset ?? 0;
    const page = keys.slice(offset, offset + limit);

    // Phase 2: full rows for this page only. The raw RETS record is never
    // returned; "card" mode (the search page) also drops the long text the
    // result cards and map don't show.
    const { rawJson: _raw, ...withoutRaw } = getTableColumns(mlsListings);
    const cols = opts.view === "card" ? pickCardColumns(withoutRaw) : withoutRaw;
    const byId = new Map<string, any>();
    for (let i = 0; i < page.length; i += 500) {
      const ids = page.slice(i, i + 500).map((k) => k.id);
      for (const row of db.select(cols).from(mlsListings).where(inArray(mlsListings.id, ids)).all() as any[]) {
        byId.set(row.id, row);
      }
    }
    const items = page
      .map((k) => {
        const row = byId.get(k.id);
        if (!row) return null;
        const base = {
          ...row,
          seoSlug: this.getMlsSeoSlug(row),
          gallery: "gallery" in row ? safeParseArray(row.gallery) : [],
          features: "features" in row ? safeParseArray(row.features) : [],
        };
        return k.sold
          ? { ...base, status: "Sold", soldPrice: k.sold.price, soldDate: k.sold.date, daysOnMarket: k.sold.dom ?? row.daysOnMarket }
          : base;
      })
      .filter(Boolean);
    return wantsSold ? { items, total, soldLocked, soldTotal } : { items, total };
  }
  // Featured rail on the home page: Calgary residential $4M+, newest first —
  // excluding the NE quadrant and vacant land. "Newest" = Pillar 9
  // StatusChangeTimestamp (when it entered its current status), falling back
  // to list/created dates for rows synced before the field existed. Falls
  // back to the priciest actives city-wide if fewer than `limit` qualify,
  // so the rail never renders half-empty.
  listFeaturedMls(limit = 6) {
    // Quadrant lives at the end of the street name ("89 Avenue NE"); check
    // fullAddress too for rows where the street didn't parse.
    const notNE = sql`(
      (${mlsListings.streetName} IS NULL OR ${mlsListings.streetName} NOT LIKE '% NE')
      AND ${mlsListings.fullAddress} NOT LIKE '% NE'
      AND ${mlsListings.fullAddress} NOT LIKE '% NE,%'
    )`;
    const notVacantLand = sql`(
      ${mlsListings.propertySubType} IS NULL
      OR lower(${mlsListings.propertySubType}) NOT LIKE '%vacant%'
    )`;
    const rows = db
      .select()
      .from(mlsListings)
      .where(
        and(
          eq(mlsListings.status, "Active"),
          eq(mlsListings.propertyType, "Residential"),
          sql`lower(${mlsListings.city}) = 'calgary'`,
          gte(mlsListings.listPrice, 4_000_000),
          notNE,
          notVacantLand,
        )!,
      )
      .orderBy(
        desc(
          sql`COALESCE(${mlsListings.statusChangedAt}, ${mlsListings.listDate}, ${mlsListings.createdAt})`,
        ),
      )
      .limit(limit)
      .all();
    if (rows.length < limit) {
      const have = new Set(rows.map((r) => r.id));
      const backfill = db
        .select()
        .from(mlsListings)
        .where(
          and(
            eq(mlsListings.status, "Active"),
            eq(mlsListings.propertyType, "Residential"),
            notNE,
            notVacantLand,
          )!,
        )
        .orderBy(desc(mlsListings.listPrice))
        .limit(limit * 2)
        .all()
        .filter((r) => !have.has(r.id))
        .slice(0, limit - rows.length);
      rows.push(...backfill);
    }
    return rows.map((row) => ({
      ...row,
      seoSlug: this.getMlsSeoSlug(row),
      gallery: safeParseArray(row.gallery),
      features: safeParseArray(row.features),
    }));
  }
  listMlsByNeighbourhood(slug: string, limit = 12) {
    // We match neighbourhood by name (slug is the URL-friendly form)
    const rows = db
      .select()
      .from(mlsListings)
      .where(
        and(
          eq(mlsListings.status, "Active"),
          eq(mlsListings.neighbourhood, slug),
        )!,
      )
      .orderBy(desc(mlsListings.listPrice))
      .all()
      .slice(0, limit);
    return rows.map((row) => ({
      ...row,
      gallery: safeParseArray(row.gallery),
      features: safeParseArray(row.features),
    }));
  }
  // Active MLS listings within `radiusMeters` of a neighbourhood's centerLat
  // /Lng. Falls back to the name-based match if GPS yields nothing.
  listMlsNearPoint(
    lat: number,
    lng: number,
    radiusMeters = 1500,
    limit = 24,
  ): MlsListing[] {
    // 1 deg lat ~ 111,000m. 1 deg lng at 51N ~ 70,000m.
    const dLat = radiusMeters / 111_000;
    const dLng = radiusMeters / 70_000;
    const candidates = db
      .select()
      .from(mlsListings)
      .where(
        and(
          eq(mlsListings.status, "Active"),
          gte(mlsListings.lat, lat - dLat),
          lte(mlsListings.lat, lat + dLat),
          gte(mlsListings.lng, lng - dLng),
          lte(mlsListings.lng, lng + dLng),
        )!,
      )
      .all();
    const haversine = (
      a: { lat: number; lng: number },
      b: { lat: number; lng: number },
    ) => {
      const R = 6371000;
      const toRad = (d: number) => (d * Math.PI) / 180;
      const dlat = toRad(b.lat - a.lat);
      const dlng = toRad(b.lng - a.lng);
      const sa =
        Math.sin(dlat / 2) ** 2 +
        Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dlng / 2) ** 2;
      return 2 * R * Math.asin(Math.sqrt(sa));
    };
    return candidates
      .filter((l) => l.lat != null && l.lng != null)
      .filter(
        (l) =>
          haversine({ lat, lng }, { lat: l.lat as number, lng: l.lng as number }) <=
          radiusMeters,
      )
      .sort((a, b) => b.listPrice - a.listPrice)
      .slice(0, limit);
  }
  listSimilarMls(listing: MlsListing, limit = 4) {
    const rows = db
      .select()
      .from(mlsListings)
      .where(
        and(
          eq(mlsListings.status, "Active"),
          eq(mlsListings.neighbourhood, listing.neighbourhood ?? ""),
        )!,
      )
      .all()
      .filter((r) => r.id !== listing.id)
      .slice(0, limit);
    return rows.map((row) => ({
      ...row,
      gallery: safeParseArray(row.gallery),
      features: safeParseArray(row.features),
    }));
  }
  /** Mark every active mls_listings row whose id is NOT in keep[] as Removed.
   *  Returns the number of rows updated. Used by the sync loop to expire stale
   *  listings that no longer appear in the active feed. */
  markMlsListingsRemovedExcept(keep: string[]): number {
    if (keep.length === 0) {
      const r = db
        .update(mlsListings)
        .set({ status: "Removed" })
        .where(eq(mlsListings.status, "Active"))
        .run();
      return Number((r as any)?.changes ?? 0);
    }
    // SQLite has a parameter limit (~999). Chunk if needed.
    const CHUNK = 500;
    let total = 0;
    // Build an exclusion list per chunk and update with a NOT IN.
    for (let i = 0; i < keep.length; i += CHUNK) {
      const slice = keep.slice(i, i + CHUNK);
      // For chunked NOT IN we need rows whose id is NOT in any chunk.
      // Easier approach: load all active ids, compute set difference in JS,
      // then update affected rows individually. The total is small (~few thousand).
      // But we only need to do it once per sync, not per chunk — break out below.
      void slice;
    }
    const activeRows = db
      .select({ id: mlsListings.id, status: mlsListings.status })
      .from(mlsListings)
      .where(eq(mlsListings.status, "Active"))
      .all() as { id: string; status: string }[];
    const keepSet = new Set(keep);
    const toRemove = activeRows.filter((r) => !keepSet.has(r.id));
    const now = new Date().toISOString();
    for (const r of toRemove) {
      // Reason "Unknown" because the Pillar 9 feed dropped the listing without
      // telling us why. The cron-side reconciliation can refine to Sold/Expired
      // by querying the Sold/Expired class once per run (future enhancement).
      db.update(mlsListings)
        .set({
          status: "Removed",
          removedAt: now,
          removedReason: "Unknown",
        })
        .where(eq(mlsListings.id, r.id))
        .run();
      try {
        db.insert(mlsPriceHistory).values({
          listingId: r.id,
          oldStatus: r.status,
          newStatus: "Removed",
          changedAt: now,
        }).run();
      } catch {}
      total++;
    }
    return total;
  }

  // ---- MLS sync runs ------------------------------------------------------
  startSyncRun(opts: { source: string }): MlsSyncRun {
    return db
      .insert(mlsSyncRuns)
      .values({
        startedAt: new Date().toISOString(),
        status: "running",
        source: opts.source,
      })
      .returning()
      .get();
  }
  finishSyncRun(
    id: number,
    patch: { status: string; fetched?: number; upserted?: number; removed?: number; errorMessage?: string },
  ) {
    return db
      .update(mlsSyncRuns)
      .set({
        finishedAt: new Date().toISOString(),
        status: patch.status,
        fetched: patch.fetched ?? 0,
        upserted: patch.upserted ?? 0,
        removed: patch.removed ?? 0,
        errorMessage: patch.errorMessage ?? null,
      })
      .where(eq(mlsSyncRuns.id, id))
      .returning()
      .get();
  }
  getLatestSyncRun(): MlsSyncRun | undefined {
    return db.select().from(mlsSyncRuns).orderBy(desc(mlsSyncRuns.startedAt)).all()[0];
  }

  // ---- MLS history (sold + off-market listings) ---------------------------

  /** Insert or replace a batch of history rows in one transaction. */
  upsertMlsHistory(rows: InsertMlsHistory[]): number {
    if (rows.length === 0) return 0;
    const stmt = sqlite.prepare(`
      INSERT INTO mls_history (
        id, status, list_price, close_price, close_date, list_date, off_market_date,
        days_on_market, property_type, property_sub_type, city, postal_code,
        subdivision, district, full_address, lat, lng, beds, baths, sqft, year_built,
        garage_spaces, parking_features, basement, basement_development, lot_features,
        architectural_style, suite, lot_sqft,
        status_changed_at, modified_at, synced_at
      ) VALUES (
        @id, @status, @listPrice, @closePrice, @closeDate, @listDate, @offMarketDate,
        @daysOnMarket, @propertyType, @propertySubType, @city, @postalCode,
        @subdivision, @district, @fullAddress, @lat, @lng, @beds, @baths, @sqft, @yearBuilt,
        @garageSpaces, @parkingFeatures, @basement, @basementDevelopment, @lotFeatures,
        @architecturalStyle, @suite, @lotSqft,
        @statusChangedAt, @modifiedAt, @syncedAt
      )
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        list_price = excluded.list_price,
        close_price = excluded.close_price,
        close_date = excluded.close_date,
        list_date = excluded.list_date,
        off_market_date = excluded.off_market_date,
        days_on_market = excluded.days_on_market,
        property_type = excluded.property_type,
        property_sub_type = excluded.property_sub_type,
        city = excluded.city,
        postal_code = excluded.postal_code,
        subdivision = excluded.subdivision,
        district = excluded.district,
        full_address = excluded.full_address,
        lat = excluded.lat,
        lng = excluded.lng,
        beds = excluded.beds,
        baths = excluded.baths,
        sqft = excluded.sqft,
        year_built = excluded.year_built,
        -- A sync that didn't ask for a feature (or got a blank) keeps what
        -- is already known, e.g. filled in from the listing row.
        garage_spaces = COALESCE(excluded.garage_spaces, mls_history.garage_spaces),
        parking_features = COALESCE(excluded.parking_features, mls_history.parking_features),
        basement = COALESCE(excluded.basement, mls_history.basement),
        basement_development = COALESCE(excluded.basement_development, mls_history.basement_development),
        lot_features = COALESCE(excluded.lot_features, mls_history.lot_features),
        architectural_style = COALESCE(excluded.architectural_style, mls_history.architectural_style),
        suite = COALESCE(excluded.suite, mls_history.suite),
        lot_sqft = COALESCE(excluded.lot_sqft, mls_history.lot_sqft),
        status_changed_at = excluded.status_changed_at,
        modified_at = excluded.modified_at,
        synced_at = excluded.synced_at
    `);
    const txn = sqlite.transaction((batch: InsertMlsHistory[]) => {
      for (const r of batch) {
        stmt.run({
          id: r.id,
          status: r.status,
          listPrice: r.listPrice ?? null,
          closePrice: r.closePrice ?? null,
          closeDate: r.closeDate ?? null,
          listDate: r.listDate ?? null,
          offMarketDate: r.offMarketDate ?? null,
          daysOnMarket: r.daysOnMarket ?? null,
          propertyType: r.propertyType ?? null,
          propertySubType: r.propertySubType ?? null,
          city: r.city ?? null,
          postalCode: r.postalCode ?? null,
          subdivision: r.subdivision ?? null,
          district: r.district ?? null,
          fullAddress: r.fullAddress ?? null,
          lat: r.lat ?? null,
          lng: r.lng ?? null,
          beds: r.beds ?? null,
          baths: r.baths ?? null,
          sqft: r.sqft ?? null,
          yearBuilt: r.yearBuilt ?? null,
          garageSpaces: r.garageSpaces ?? null,
          lotSqft: r.lotSqft ?? null,
          parkingFeatures: r.parkingFeatures ?? null,
          basement: r.basement ?? null,
          basementDevelopment: r.basementDevelopment ?? null,
          lotFeatures: r.lotFeatures ?? null,
          architecturalStyle: r.architecturalStyle ?? null,
          suite: r.suite ?? null,
          statusChangedAt: r.statusChangedAt ?? null,
          modifiedAt: r.modifiedAt ?? null,
          syncedAt: r.syncedAt,
        });
      }
    });
    txn(rows);
    return rows.length;
  }

  /**
   * Copy garage, basement and lot features onto history rows that lack them
   * from the listing row of the same ListingId — every sale we watched while
   * it was active. Sales older than our own listing sync get theirs from a
   * history backfill instead. Returns how many rows gained something.
   */
  fillHistoryFeaturesFromListings(): number {
    const cols = ["garage_spaces", "parking_features", "basement", "basement_development", "lot_features", "architectural_style", "suite", "lot_sqft"];
    const set = cols.map((c) => `${c} = COALESCE(mls_history.${c}, l.${c})`).join(", ");
    const missing = cols.map((c) => `mls_history.${c} IS NULL`).join(" OR ");
    const has = cols.map((c) => `l.${c} IS NOT NULL`).join(" OR ");
    const r = sqlite
      .prepare(
        `UPDATE mls_history SET ${set}
           FROM (SELECT id, ${cols.join(", ")} FROM mls_listings) AS l
          WHERE l.id = mls_history.id AND (${missing}) AND (${has})`,
      )
      .run();
    return r.changes;
  }

  // ---- Community market reports ---------------------------------------------

  listReportPresets(): Array<{ id: number; kind: string; name: string; city: string | null; cls: string; filtersJson: string | null; createdAt: string }> {
    return (
      sqlite
        .prepare(`SELECT id, kind, name, city, cls, filters_json AS filtersJson, created_at AS createdAt FROM market_report_presets ORDER BY name, cls`)
        .all() as any[]
    );
  }

  addReportPreset(p: { kind: string; name: string; city: string | null; cls: string; filtersJson?: string | null }): number {
    const r = sqlite
      .prepare(
        `INSERT INTO market_report_presets (kind, name, city, cls, filters_json, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(kind, name, city, cls) DO NOTHING`,
      )
      .run(p.kind, p.name, p.city, p.cls, p.filtersJson ?? null, new Date().toISOString());
    return Number(r.lastInsertRowid ?? 0);
  }

  deleteReportPreset(id: number): void {
    sqlite.prepare(`DELETE FROM market_report_presets WHERE id = ?`).run(id);
  }

  upsertMarketReport(r: {
    period: string;
    kind: string;
    name: string;
    city: string | null;
    cls: string;
    title: string;
    subtitle: string;
    pdfPath: string;
    png1Path: string;
    png2Path: string;
    png3Path: string | null;
    statsJson: string;
    filtersJson?: string | null;
  }): number {
    sqlite
      .prepare(
        `INSERT INTO market_reports (period, kind, name, city, cls, title, subtitle, pdf_path, png1_path, png2_path, png3_path, stats_json, filters_json, generated_at)
         VALUES (@period, @kind, @name, @city, @cls, @title, @subtitle, @pdfPath, @png1Path, @png2Path, @png3Path, @statsJson, @filtersJson, @generatedAt)
         ON CONFLICT(period, kind, name, city, cls) DO UPDATE SET
           title = excluded.title, subtitle = excluded.subtitle, filters_json = excluded.filters_json,
           pdf_path = excluded.pdf_path, png1_path = excluded.png1_path, png2_path = excluded.png2_path, png3_path = excluded.png3_path,
           stats_json = excluded.stats_json, generated_at = excluded.generated_at`,
      )
      .run({ ...r, filtersJson: r.filtersJson ?? null, generatedAt: new Date().toISOString() });
    const row = sqlite
      .prepare(`SELECT id FROM market_reports WHERE period = ? AND kind = ? AND name = ? AND city IS ? AND cls = ?`)
      .get(r.period, r.kind, r.name, r.city, r.cls) as { id: number };
    return row.id;
  }

  listMarketReports(period?: string): Array<Record<string, any>> {
    const sql = `SELECT id, period, kind, name, city, cls, title, subtitle, pdf_path AS pdfPath, png1_path AS png1Path,
                        png2_path AS png2Path, png3_path AS png3Path, filters_json AS filtersJson, generated_at AS generatedAt
                   FROM market_reports ${period ? "WHERE period = ?" : ""}
                  ORDER BY period DESC, name, cls`;
    return (period ? sqlite.prepare(sql).all(period) : sqlite.prepare(sql).all()) as any[];
  }

  getMarketReport(id: number): Record<string, any> | undefined {
    return sqlite
      .prepare(
        `SELECT id, period, kind, name, city, cls, title, subtitle, pdf_path AS pdfPath, png1_path AS png1Path,
                png2_path AS png2Path, png3_path AS png3Path, stats_json AS statsJson, filters_json AS filtersJson, generated_at AS generatedAt
           FROM market_reports WHERE id = ?`,
      )
      .get(id) as any;
  }

  /**
   * History runs still marked "running" at boot were killed by a restart —
   * a process that finishes always writes a final status. Mark them so, and
   * report how many backfills were among them, since those need re-running.
   */
  reconcileInterruptedHistoryRuns(): number {
    const stale = sqlite
      .prepare(`SELECT id, source FROM mls_sync_runs WHERE status = 'running' AND source LIKE 'pillar9-history%'`)
      .all() as Array<{ id: number; source: string }>;
    for (const r of stale) {
      sqlite
        .prepare(`UPDATE mls_sync_runs SET status = 'error', finished_at = ?, error_message = ? WHERE id = ?`)
        .run(new Date().toISOString(), "Interrupted by a server restart", r.id);
    }
    return stale.filter((r) => r.source === "pillar9-history-backfill").length;
  }

  /**
   * True when the most recent backfill ended with errors — a window or two
   * the feed dropped mid-walk — and no clean backfill has run since. The table
   * is then missing a month of some status and needs walking again.
   */
  lastHistoryBackfillFailed(): boolean {
    const r = sqlite
      .prepare(
        `SELECT status FROM mls_sync_runs WHERE source = 'pillar9-history-backfill'
          ORDER BY started_at DESC, id DESC LIMIT 1`,
      )
      .get() as { status: string } | undefined;
    return r?.status === "error";
  }

  // ---- Newsletter ------------------------------------------------------------------

  /**
   * Add people to the list. New addresses come in subscribed; an address
   * already on the list keeps its status (so an unsubscribe survives a
   * re-import) and only gains a name it was missing. Returns what happened.
   */
  upsertNewsletterSubscribers(
    rows: Array<{ email: string; firstName?: string | null; lastName?: string | null; source: string; consentSource?: string | null; consentAt?: string | null }>,
  ): { added: number; existing: number; invalid: number } {
    const now = new Date().toISOString();
    const insert = sqlite.prepare(
      `INSERT INTO newsletter_subscribers (email, first_name, last_name, status, source, consent_source, consent_at, token, created_at, updated_at)
       VALUES (@email, @firstName, @lastName, 'subscribed', @source, @consentSource, @consentAt, @token, @now, @now)
       ON CONFLICT(email) DO UPDATE SET
         first_name = COALESCE(NULLIF(newsletter_subscribers.first_name, ''), excluded.first_name),
         last_name = COALESCE(NULLIF(newsletter_subscribers.last_name, ''), excluded.last_name),
         updated_at = excluded.updated_at`,
    );
    const exists = sqlite.prepare(`SELECT 1 FROM newsletter_subscribers WHERE email = ?`);
    let added = 0;
    let existing = 0;
    let invalid = 0;
    const tx = sqlite.transaction(() => {
      for (const r of rows) {
        const email = String(r.email ?? "").trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
          invalid++;
          continue;
        }
        if (exists.get(email)) existing++;
        else added++;
        insert.run({
          email,
          firstName: r.firstName?.trim() || null,
          lastName: r.lastName?.trim() || null,
          source: r.source,
          consentSource: r.consentSource ?? null,
          consentAt: r.consentAt ?? null,
          token: randomBytes(24).toString("hex"),
          now,
        });
      }
    });
    tx();
    return { added, existing, invalid };
  }

  listNewsletterSubscribers(opts: { q?: string; status?: string; limit?: number; offset?: number } = {}): NewsletterSubscriber[] {
    const where: string[] = [];
    const params: any[] = [];
    if (opts.status) {
      where.push(`status = ?`);
      params.push(opts.status);
    }
    if (opts.q) {
      where.push(`(email LIKE ? OR lower(coalesce(first_name,'') || ' ' || coalesce(last_name,'')) LIKE ?)`);
      const like = `%${opts.q.toLowerCase()}%`;
      params.push(like, like);
    }
    const sql = `SELECT ${SUBSCRIBER_COLS} FROM newsletter_subscribers
                 ${where.length ? "WHERE " + where.join(" AND ") : ""}
                 ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`;
    params.push(Math.min(500, opts.limit ?? 100), opts.offset ?? 0);
    return sqlite.prepare(sql).all(...params) as NewsletterSubscriber[];
  }

  countNewsletterSubscribers(): Record<string, number> {
    const rows = sqlite.prepare(`SELECT status, COUNT(*) AS n FROM newsletter_subscribers GROUP BY status`).all() as Array<{ status: string; n: number }>;
    const out: Record<string, number> = { subscribed: 0, unsubscribed: 0, bounced: 0, complained: 0 };
    for (const r of rows) out[r.status] = r.n;
    return out;
  }

  /** Everyone who should get the next issue. */
  listNewsletterRecipients(): NewsletterSubscriber[] {
    return sqlite
      .prepare(`SELECT ${SUBSCRIBER_COLS} FROM newsletter_subscribers WHERE status = 'subscribed' ORDER BY id`)
      .all() as NewsletterSubscriber[];
  }

  /** Every row, for the CSV export. */
  allNewsletterSubscribers(): NewsletterSubscriber[] {
    return sqlite.prepare(`SELECT ${SUBSCRIBER_COLS} FROM newsletter_subscribers ORDER BY id`).all() as NewsletterSubscriber[];
  }

  getNewsletterSubscriber(id: number): NewsletterSubscriber | undefined {
    return sqlite.prepare(`SELECT ${SUBSCRIBER_COLS} FROM newsletter_subscribers WHERE id = ?`).get(id) as NewsletterSubscriber | undefined;
  }

  getNewsletterSubscriberByToken(token: string): NewsletterSubscriber | undefined {
    if (!token) return undefined;
    return sqlite.prepare(`SELECT ${SUBSCRIBER_COLS} FROM newsletter_subscribers WHERE token = ?`).get(token) as NewsletterSubscriber | undefined;
  }

  getNewsletterSubscriberByEmail(email: string): NewsletterSubscriber | undefined {
    return sqlite
      .prepare(`SELECT ${SUBSCRIBER_COLS} FROM newsletter_subscribers WHERE email = ?`)
      .get(email.trim().toLowerCase()) as NewsletterSubscriber | undefined;
  }

  setNewsletterSubscriberStatus(id: number, status: NewsletterSubscriber["status"], reason: string | null): void {
    const now = new Date().toISOString();
    sqlite
      .prepare(`UPDATE newsletter_subscribers SET status = ?, status_reason = ?, status_changed_at = ?, updated_at = ? WHERE id = ?`)
      .run(status, reason, now, now, id);
  }

  updateNewsletterSubscriber(id: number, patch: { firstName?: string | null; lastName?: string | null }): void {
    sqlite
      .prepare(
        `UPDATE newsletter_subscribers SET first_name = COALESCE(?, first_name), last_name = COALESCE(?, last_name), updated_at = ? WHERE id = ?`,
      )
      .run(patch.firstName === undefined ? null : patch.firstName, patch.lastName === undefined ? null : patch.lastName, new Date().toISOString(), id);
  }

  deleteNewsletterSubscriber(id: number): void {
    sqlite.prepare(`DELETE FROM newsletter_subscribers WHERE id = ?`).run(id);
  }

  createNewsletterIssue(row: { period: string; subject: string; preheader?: string | null; contentJson: string }): number {
    const now = new Date().toISOString();
    const r = sqlite
      .prepare(
        `INSERT INTO newsletter_issues (period, subject, preheader, content_json, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'draft', ?, ?)`,
      )
      .run(row.period, row.subject, row.preheader ?? null, row.contentJson, now, now);
    return Number(r.lastInsertRowid);
  }

  updateNewsletterIssue(
    id: number,
    patch: Partial<{ subject: string; preheader: string | null; contentJson: string; status: string; scheduledFor: string | null; sentAt: string | null; recipients: number; delivered: number; failed: number }>,
  ): void {
    const sets: string[] = [];
    const params: any[] = [];
    const map: Record<string, string> = {
      subject: "subject",
      preheader: "preheader",
      contentJson: "content_json",
      status: "status",
      scheduledFor: "scheduled_for",
      sentAt: "sent_at",
      recipients: "recipients",
      delivered: "delivered",
      failed: "failed",
    };
    for (const [k, col] of Object.entries(map)) {
      if ((patch as any)[k] !== undefined) {
        sets.push(`${col} = ?`);
        params.push((patch as any)[k]);
      }
    }
    if (!sets.length) return;
    sets.push(`updated_at = ?`);
    params.push(new Date().toISOString(), id);
    sqlite.prepare(`UPDATE newsletter_issues SET ${sets.join(", ")} WHERE id = ?`).run(...params);
  }

  getNewsletterIssue(id: number): NewsletterIssueRow | undefined {
    return sqlite.prepare(`SELECT ${ISSUE_COLS} FROM newsletter_issues WHERE id = ?`).get(id) as NewsletterIssueRow | undefined;
  }

  listNewsletterIssues(): NewsletterIssueRow[] {
    return sqlite.prepare(`SELECT ${ISSUE_COLS} FROM newsletter_issues ORDER BY period DESC, id DESC`).all() as NewsletterIssueRow[];
  }

  findNewsletterIssueByPeriod(period: string): NewsletterIssueRow | undefined {
    return sqlite.prepare(`SELECT ${ISSUE_COLS} FROM newsletter_issues WHERE period = ? ORDER BY id DESC LIMIT 1`).get(period) as
      | NewsletterIssueRow
      | undefined;
  }

  /** Scheduled issues whose time has come. */
  dueNewsletterIssues(nowIso: string): NewsletterIssueRow[] {
    return sqlite
      .prepare(`SELECT ${ISSUE_COLS} FROM newsletter_issues WHERE status = 'scheduled' AND scheduled_for IS NOT NULL AND scheduled_for <= ? ORDER BY scheduled_for`)
      .all(nowIso) as NewsletterIssueRow[];
  }

  deleteNewsletterIssue(id: number): void {
    sqlite.prepare(`DELETE FROM newsletter_sends WHERE issue_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM newsletter_issues WHERE id = ?`).run(id);
  }

  recordNewsletterSends(rows: Array<{ issueId: number; subscriberId: number; email: string; status: "sent" | "failed"; resendId?: string | null; error?: string | null }>): void {
    const stmt = sqlite.prepare(
      `INSERT INTO newsletter_sends (issue_id, subscriber_id, email, status, resend_id, error, sent_at)
       VALUES (@issueId, @subscriberId, @email, @status, @resendId, @error, @sentAt)
       ON CONFLICT(issue_id, subscriber_id) DO UPDATE SET
         status = excluded.status, resend_id = excluded.resend_id, error = excluded.error, sent_at = excluded.sent_at`,
    );
    const now = new Date().toISOString();
    const tx = sqlite.transaction(() => {
      for (const r of rows) stmt.run({ ...r, resendId: r.resendId ?? null, error: r.error ?? null, sentAt: now });
    });
    tx();
  }

  /** Subscribers an issue has already reached, so a resumed send skips them. */
  newsletterSentSubscriberIds(issueId: number): Set<number> {
    const rows = sqlite.prepare(`SELECT subscriber_id AS id FROM newsletter_sends WHERE issue_id = ? AND status = 'sent'`).all(issueId) as Array<{ id: number }>;
    return new Set(rows.map((r) => r.id));
  }

  newsletterSendStats(issueId: number): { sent: number; failed: number; failures: Array<{ email: string; error: string | null }> } {
    const counts = sqlite
      .prepare(`SELECT status, COUNT(*) AS n FROM newsletter_sends WHERE issue_id = ? GROUP BY status`)
      .all(issueId) as Array<{ status: string; n: number }>;
    const failures = sqlite
      .prepare(`SELECT email, error FROM newsletter_sends WHERE issue_id = ? AND status = 'failed' ORDER BY id LIMIT 50`)
      .all(issueId) as Array<{ email: string; error: string | null }>;
    return {
      sent: counts.find((c) => c.status === "sent")?.n ?? 0,
      failed: counts.find((c) => c.status === "failed")?.n ?? 0,
      failures,
    };
  }

  /** What the history table holds, for the admin card and for bounding stats. */
  mlsHistorySummary(): {
    rows: number;
    sold: number;
    earliestClose: string | null;
    latestClose: string | null;
    earliestOffMarket: string | null;
    lastSyncedAt: string | null;
  } {
    const r = sqlite
      .prepare(
        `SELECT COUNT(*) AS rows,
                SUM(CASE WHEN status = 'S' THEN 1 ELSE 0 END) AS sold,
                MIN(CASE WHEN status = 'S' THEN close_date END) AS earliest_close,
                MAX(CASE WHEN status = 'S' THEN close_date END) AS latest_close,
                MIN(off_market_date) AS earliest_off,
                MAX(synced_at) AS last_synced
         FROM mls_history`,
      )
      .get() as Record<string, any>;
    return {
      rows: Number(r?.rows ?? 0),
      sold: Number(r?.sold ?? 0),
      earliestClose: r?.earliest_close ?? null,
      latestClose: r?.latest_close ?? null,
      earliestOffMarket: r?.earliest_off ?? null,
      lastSyncedAt: r?.last_synced ?? null,
    };
  }
  listRecentSyncRuns(limit = 10): MlsSyncRun[] {
    return db.select().from(mlsSyncRuns).orderBy(desc(mlsSyncRuns.startedAt)).all().slice(0, limit);
  }
  // ---- Blog posts ---------------------------------------------------------
  listBlogPosts(): BlogPost[] {
    return db.select().from(blogPosts).orderBy(desc(blogPosts.publishedAt)).all();
  }

  /**
   * A neighbourhood without its editorial prose.
   *
   * The long-form copy — story, the per-section blocks, schools, borders,
   * the condo list — is around 80% of the row, and the admin list view shows
   * a name and a zone. The editor fetches the full record by slug when a
   * neighbourhood is selected, which is what admin-condos already did.
   */
  listNeighbourhoodSummaries(): NeighbourhoodSummary[] {
    return db
      .select({
        slug: neighbourhoods.slug,
        name: neighbourhoods.name,
        tagline: neighbourhoods.tagline,
        quadrant: neighbourhoods.quadrant,
        zone: neighbourhoods.zone,
        heroImage: neighbourhoods.heroImage,
        heroCredit: neighbourhoods.heroCredit,
        centerLat: neighbourhoods.centerLat,
        centerLng: neighbourhoods.centerLng,
        avgPrice: neighbourhoods.avgPrice,
        activeCount: neighbourhoods.activeCount,
        sortOrder: neighbourhoods.sortOrder,
      })
      .from(neighbourhoods)
      .orderBy(asc(neighbourhoods.sortOrder), asc(neighbourhoods.name))
      .all();
  }

  /** A condo building without its editorial prose — same reasoning. */
  listCondoSummaries(): CondoSummary[] {
    return db
      .select({
        slug: condoBuildings.slug,
        name: condoBuildings.name,
        tagline: condoBuildings.tagline,
        address: condoBuildings.address,
        neighbourhoodSlug: condoBuildings.neighbourhoodSlug,
        neighbourhood: condoBuildings.neighbourhood,
        quadrant: condoBuildings.quadrant,
        units: condoBuildings.units,
        stories: condoBuildings.stories,
        builtIn: condoBuildings.builtIn,
        developer: condoBuildings.developer,
        lat: condoBuildings.lat,
        lng: condoBuildings.lng,
        heroImage: condoBuildings.heroImage,
        sortOrder: condoBuildings.sortOrder,
        featured: condoBuildings.featured,
      })
      .from(condoBuildings)
      .orderBy(asc(condoBuildings.sortOrder), asc(condoBuildings.name))
      .all();
  }

  /**
   * Every post except its body.
   *
   * `body` is the full article markdown and dwarfs everything else: across 37
   * posts it is around 94% of the payload, so a listing that ships it sends
   * hundreds of kilobytes to render a page of cards. Naming the columns keeps
   * the text out of SQLite's read, out of the process, and off the wire —
   * selecting everything and deleting the field afterwards would only save
   * the last of those three.
   */
  listBlogSummaries(): BlogPostSummary[] {
    return db
      .select({
        id: blogPosts.id,
        slug: blogPosts.slug,
        title: blogPosts.title,
        excerpt: blogPosts.excerpt,
        category: blogPosts.category,
        heroImage: blogPosts.heroImage,
        heroImageAlt: blogPosts.heroImageAlt,
        authorName: blogPosts.authorName,
        authorAvatar: blogPosts.authorAvatar,
        readMinutes: blogPosts.readMinutes,
        status: blogPosts.status,
        publishedAt: blogPosts.publishedAt,
      })
      .from(blogPosts)
      .orderBy(desc(blogPosts.publishedAt))
      .all();
  }
  getBlogBySlug(slug: string): BlogPost | undefined {
    return db.select().from(blogPosts).where(eq(blogPosts.slug, slug)).get();
  }
  deleteBlogPost(slug: string): boolean {
    return sqlite.prepare("DELETE FROM blog_posts WHERE slug = ?").run(slug).changes > 0;
  }
  upsertBlogPost(data: InsertBlogPost): BlogPost {
    if (typeof data.title === "string") data = { ...data, title: stripSiteName(data.title) };
    const existing = db.select().from(blogPosts).where(eq(blogPosts.slug, data.slug!)).get();
    if (existing) {
      return db.update(blogPosts).set(data).where(eq(blogPosts.slug, data.slug!)).returning().get();
    }
    return db.insert(blogPosts).values(data).returning().get();
  }
  // ---- Neighbourhoods ----------------------------------------------------
  listNeighbourhoods(): Neighbourhood[] {
    return db.select().from(neighbourhoods).orderBy(asc(neighbourhoods.sortOrder)).all();
  }
  getNeighbourhoodBySlug(slug: string): Neighbourhood | undefined {
    return db.select().from(neighbourhoods).where(eq(neighbourhoods.slug, slug)).get();
  }
  upsertNeighbourhood(data: InsertNeighbourhood): Neighbourhood {
    const existing = db.select().from(neighbourhoods).where(eq(neighbourhoods.slug, data.slug!)).get();
    if (existing) {
      return db.update(neighbourhoods).set(data).where(eq(neighbourhoods.slug, data.slug!)).returning().get();
    }
    return db.insert(neighbourhoods).values(data).returning().get();
  }
  // The canonical active-listing match for a neighbourhood, in priority order:
  //   1. exact `subdivision` name  (e.g. "Pump Hill")
  //   2. legacy `neighbourhood` field
  //   3. eponymous street prefix    (e.g. "Varsity Estates Drive NW")
  //   4. tight GPS proximity to the stored center (last resort)
  // Both the public detail route and the POI route call this so they agree on
  // exactly which listings define the neighbourhood.
  listMlsForNeighbourhood(
    n: Neighbourhood,
    limit = 5000,
    // Optional OSM boundary. Used to keep the two guess-based cascade steps
    // honest — authoritative steps (subdivision, street prefix) are trusted
    // even when the polygon is coarse.
    polygon?: Parameters<typeof pointInGeometry>[2] | null,
  ): MlsListing[] {
    const insidePolygon = (m: MlsListing) =>
      !polygon ||
      (typeof m.lat === "number" &&
        typeof m.lng === "number" &&
        pointInGeometry(m.lng, m.lat, polygon));
    // Page names are display labels; CREB subdivision values are the
    // authoritative community signal — but the two drift apart in spelling:
    // "Bayside (Airdrie)" vs "Bayside", "Coopers Crossing" vs "Cooper's
    // Crossing", "Hounsfield Heights / Briar Hill" vs "Hounsfield
    // Heights/Briar Hill", "St. Andrews" vs "St Andrews". Compare through a
    // normalization key (lowercase, & → and, strip all non-alphanumerics)
    // and strip a trailing "(Qualifier)" from the display name.
    const baseName = n.name.replace(/\s*\([^)]*\)\s*$/, "").trim();
    const keys = neighbourhoodSubdivisionKeys(n);
    // A row whose subdivision names a DIFFERENT community must never appear
    // via the guess-based steps (stale legacy tags, GPS proximity), no
    // matter how close it sits. (Britannia was showing Windsor Park homes;
    // Spring Creek was showing South Canmore.)
    const subdivisionAgrees = (m: any) =>
      !m.subdivision || keys.has(subdivisionNormKey(m.subdivision));

    // 1. Authoritative: rows whose CREB subdivision normalizes to this page.
    let matches: MlsListing[] = [];
    const matchingSubs = this.distinctMlsValues("subdivision").filter((s) =>
      keys.has(subdivisionNormKey(s)),
    );
    for (const s of matchingSubs) {
      matches = matches.concat(this.listMlsBySubdivision(s, limit));
    }
    if (matches.length === 0) {
      // 2. The legacy `neighbourhood` column predates subdivision tagging and
      // holds stale values on many rows. Trust it only when the row's
      // subdivision doesn't contradict it, and — when we have a boundary —
      // when the home is actually inside the community.
      matches = (this.listMlsByNeighbourhood(n.name, limit) as any[]).filter(
        (m) => subdivisionAgrees(m) && insidePolygon(m),
      ) as any;
    }
    if (matches.length === 0) {
      // 3. Eponymous streets — use the base name so "Spring Creek (Canmore)"
      // still matches homes on "Spring Creek Drive".
      matches = this.listMlsByStreetPrefix(baseName, limit);
    }
    if (matches.length === 0 && /^chestermere\b/i.test(baseName)) {
      // 3b. Chestermere (Lakefront) — CREB's SubdivisionName can't isolate
      // true lakefront: odd civics on East Chestermere Drive, even on West
      // Chestermere Drive, every 4th number 97-257 on Cove Road.
      matches = this.listMlsActiveByCity("Chestermere", limit).filter((l) => {
        const m = (l.fullAddress || "").match(/(\d+)\s+([^,]+)/);
        if (!m) return false;
        const num = parseInt(m[1], 10);
        const street = m[2].toLowerCase();
        const onDr = /chestermere\s+dr(ive)?\b/.test(street);
        if (onDr && /\beast\b/.test(street) && num % 2 === 1) return true;
        if (onDr && /\bwest\b/.test(street) && num % 2 === 0) return true;
        return (
          /\bcove\s+r(oa)?d\b/.test(street) &&
          num >= 97 && num <= 257 && (num - 97) % 4 === 0
        );
      });
    }
    if (matches.length === 0) {
      // 4. Last-resort GPS proximity is a pure location guess — in small
      // communities it happily pulls in the neighbours (Roxboro showed
      // Mission condos). An empty result is more honest than the wrong
      // community's homes.
      matches = this.listMlsNearPoint(n.centerLat, n.centerLng, 800, limit).filter(
        (m) => m.status === "Active" && subdivisionAgrees(m) && insidePolygon(m),
      );
    }
    return matches;
  }

  // The center to draw the map pin / POIs around. Manually-entered
  // center_lat/center_lng have drifted badly for some neighbourhoods (Varsity
  // Estates was 4 km off, Pump Hill 2.5 km), so when we have geocoded listings
  // we trust their centroid instead — it's literally where the homes are.
  // Falls back to the stored center when nothing is geocoded.
  neighbourhoodDisplayCenter(
    n: Neighbourhood,
    matches?: MlsListing[],
  ): { lat: number; lng: number } {
    const listings = matches ?? this.listMlsForNeighbourhood(n);
    const geo = listings.filter((l) => l.lat != null && l.lng != null);
    if (geo.length > 0) {
      return {
        lat: geo.reduce((s, l) => s + (l.lat as number), 0) / geo.length,
        lng: geo.reduce((s, l) => s + (l.lng as number), 0) / geo.length,
      };
    }
    return { lat: n.centerLat, lng: n.centerLng };
  }

  // Active listings whose `subdivision` field matches the neighbourhood name
  // (case-insensitive). This is the precise match — GPS proximity was too
  // broad for tightly-defined Calgary subdivisions like Springbank Hill.
  // Active listings in a city — used by address-level community rules
  // (e.g. Chestermere Lakefront) that filter a whole town's inventory.
  listMlsActiveByCity(city: string, limit = 2000): MlsListing[] {
    if (!city) return [];
    return db
      .select()
      .from(mlsListings)
      .where(
        and(
          eq(mlsListings.status, "Active"),
          sql`lower(${mlsListings.city}) = ${city.toLowerCase()}`,
        )!,
      )
      .orderBy(desc(mlsListings.listPrice))
      .limit(limit)
      .all();
  }

  listMlsBySubdivision(subdivisionName: string, limit = 100): MlsListing[] {
    if (!subdivisionName) return [];
    const target = subdivisionName.trim().toLowerCase();
    // SQLite LIKE is case-insensitive by default for ASCII. Use exact match
    // via lower(subdivision) to be safe across SQLite builds.
    const rows = db
      .select()
      .from(mlsListings)
      .where(
        and(
          eq(mlsListings.status, "Active"),
          sql`lower(${mlsListings.subdivision}) = ${target}`,
        )!,
      )
      .orderBy(desc(mlsListings.listPrice))
      .limit(limit)
      .all();
    return rows;
  }

  // Active listings whose street name is named after the neighbourhood —
  // e.g. "Varsity Estates" matches "Varsity Estates Drive NW", "Varsity
  // Estates Court NW", etc. Calgary sub-areas like Varsity Estates aren't a
  // distinct MLS `subdivision` (they roll up under "Varsity"), so a name/GPS
  // match finds nothing; the eponymous streets are the reliable signal for
  // the physical enclave. Requires the name to be followed by a space so we
  // match whole street prefixes, not partial words.
  listMlsByStreetPrefix(name: string, limit = 100): MlsListing[] {
    if (!name) return [];
    const target = name.trim().toLowerCase();
    if (!target) return [];
    const pattern = `${target} %`;
    const rows = db
      .select()
      .from(mlsListings)
      .where(
        and(
          eq(mlsListings.status, "Active"),
          sql`lower(${mlsListings.streetName}) LIKE ${pattern}`,
        )!,
      )
      .orderBy(desc(mlsListings.listPrice))
      .limit(limit)
      .all();
    return rows;
  }

  // Active listings at a specific building, matched by street_number +
  // normalized street_name. Normalization expands common abbreviations
  // (Ave→Avenue, St→Street, etc.) and lowercases everything so the same
  // building matches whether broker A wrote "26 Ave SW" and broker B wrote
  // "26 Avenue SW".
  listMlsAtBuilding(streetNumber: string, streetName: string, limit = 60): MlsListing[] {
    if (!streetNumber || !streetName) return [];
    const num = String(streetNumber).trim();
    if (!num) return [];
    const targetNorm = normalizeStreetName(streetName);
    if (!targetNorm) return [];

    // Pre-filter by street_number in SQL, then normalize+compare in JS so we
    // don't have to maintain a SQL-side normalizer. The pre-filter keeps the
    // candidate set tiny.
    const candidates = db
      .select()
      .from(mlsListings)
      .where(
        and(
          eq(mlsListings.status, "Active"),
          eq(mlsListings.streetNumber, num),
        )!,
      )
      .orderBy(desc(mlsListings.listPrice))
      .all();
    return candidates
      .filter((c) => normalizeStreetName(c.streetName) === targetNorm)
      .slice(0, limit);
  }

  refreshNeighbourhoodActiveCounts() {
    // Match by `subdivision` field. Pillar 9 populates this consistently
    // (e.g., "Springbank Hill", "Aspen Woods", "Bel-Aire") so name-equality
    // gives the precise neighbourhood boundary. GPS proximity was too broad
    // for Calgary's tightly defined subdivisions.
    const all = db.select().from(neighbourhoods).all();
    for (const n of all) {
      const active = this.listMlsBySubdivision(n.name, 5000);
      const count = active.length;
      const avgPrice =
        count > 0
          ? Math.round(active.reduce((s, l) => s + (l.listPrice || 0), 0) / count)
          : 0;
      const update: any = { activeCount: count };
      if (avgPrice > 0) update.avgPrice = avgPrice;
      db.update(neighbourhoods).set(update).where(eq(neighbourhoods.slug, n.slug)).run();
    }
  }
  // ---- Condo Buildings ---------------------------------------------------
  // ---------- SEO keyword targets (admin SEO console) ----------
  listSeoKeywordTargets(): Array<{ path: string; focusKeyword: string; note: string | null; updatedAt: string }> {
    const rows = sqlite
      .prepare("SELECT path, focus_keyword, note, updated_at FROM seo_keyword_targets")
      .all() as Array<{ path: string; focus_keyword: string; note: string | null; updated_at: string }>;
    return rows.map((r) => ({
      path: r.path, focusKeyword: r.focus_keyword, note: r.note, updatedAt: r.updated_at,
    }));
  }
  setSeoKeywordTarget(path: string, focusKeyword: string, note?: string | null): void {
    const kw = focusKeyword.trim();
    if (!kw) { this.clearSeoKeywordTarget(path); return; }
    sqlite
      .prepare(
        `INSERT INTO seo_keyword_targets (path, focus_keyword, note, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           focus_keyword = excluded.focus_keyword,
           note = excluded.note,
           updated_at = excluded.updated_at`,
      )
      .run(path, kw, note ?? null, new Date().toISOString());
  }
  clearSeoKeywordTarget(path: string): void {
    sqlite.prepare("DELETE FROM seo_keyword_targets WHERE path = ?").run(path);
  }

  listCondoBuildings(): CondoBuilding[] {
    return db.select().from(condoBuildings).orderBy(asc(condoBuildings.sortOrder)).all();
  }
  getCondoBuildingBySlug(slug: string): CondoBuilding | undefined {
    return db.select().from(condoBuildings).where(eq(condoBuildings.slug, slug)).get();
  }
  upsertCondoBuilding(data: InsertCondoBuilding): CondoBuilding {
    const existing = db.select().from(condoBuildings).where(eq(condoBuildings.slug, data.slug!)).get();
    if (existing) {
      return db.update(condoBuildings).set(data).where(eq(condoBuildings.slug, data.slug!)).returning().get();
    }
    return db.insert(condoBuildings).values(data).returning().get();
  }
  // Used by the seed: only insert if a condo with this slug doesn't already
  // exist. Once Spencer has edited a condo via the /admin/condos UI, the seed
  // must NEVER overwrite his changes — so additive seed updates only land for
  // brand-new condo slugs.
  insertCondoBuildingIfMissing(data: InsertCondoBuilding): CondoBuilding | null {
    const existing = db.select().from(condoBuildings).where(eq(condoBuildings.slug, data.slug!)).get();
    if (existing) return null;
    return db.insert(condoBuildings).values(data).returning().get();
  }
  // Update arbitrary fields on a condo (admin UI). Slug is the row key and
  // is excluded from updates — renaming a slug breaks public URLs.
  updateCondoBuilding(slug: string, data: Partial<InsertCondoBuilding>): CondoBuilding | undefined {
    const { slug: _slug, ...rest } = data as any;
    db.update(condoBuildings).set(rest).where(eq(condoBuildings.slug, slug)).run();
    return this.getCondoBuildingBySlug(slug);
  }
  deleteCondoBuilding(slug: string): boolean {
    const res = db.delete(condoBuildings).where(eq(condoBuildings.slug, slug)).run();
    return (res.changes ?? 0) > 0;
  }
  // Active MLS listings at a specific street address — used by condo detail
  // pages to show units currently for sale in the building.
  listingsAtAddress(addressMatch: string, limit = 24): MlsListing[] {
    return db
      .select()
      .from(mlsListings)
      .where(
        and(
          eq(mlsListings.status, "Active"),
          like(mlsListings.fullAddress, `%${addressMatch}%`),
        )!,
      )
      .orderBy(desc(mlsListings.listPrice))
      .limit(limit)
      .all();
  }
  // Active MLS listings within `radiusMeters` of a building's coordinates.
  // More robust than address-string matching because Pillar 9 stores unit-
  // prefixed addresses ("#1808 1188 3 Street SE") and abbreviated forms
  // ("1188 3 St SE") that don't share clean substrings with our seed addresses.
  // Coordinates always match — every MLS listing in a tower will sit within
  // ~30m of the same point on the map.
  listingsAtBuilding(
    lat: number,
    lng: number,
    radiusMeters = 75,
    limit = 30,
  ): MlsListing[] {
    // Tight bounding box pre-filter so we don't pull every active listing.
    // 1 deg lat ~ 111,000m. 1 deg lng at 51N ~ 70,000m.
    const dLat = radiusMeters / 111_000;
    const dLng = radiusMeters / 70_000;
    const candidates = db
      .select()
      .from(mlsListings)
      .where(
        and(
          eq(mlsListings.status, "Active"),
          gte(mlsListings.lat, lat - dLat),
          lte(mlsListings.lat, lat + dLat),
          gte(mlsListings.lng, lng - dLng),
          lte(mlsListings.lng, lng + dLng),
        )!,
      )
      .all();
    // Refine with full haversine within the bbox to enforce circular radius.
    const haversine = (
      a: { lat: number; lng: number },
      b: { lat: number; lng: number },
    ) => {
      const R = 6371000;
      const toRad = (d: number) => (d * Math.PI) / 180;
      const dlat = toRad(b.lat - a.lat);
      const dlng = toRad(b.lng - a.lng);
      const sa =
        Math.sin(dlat / 2) ** 2 +
        Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dlng / 2) ** 2;
      return 2 * R * Math.asin(Math.sqrt(sa));
    };
    return candidates
      .filter((l) => l.lat != null && l.lng != null)
      .filter(
        (l) =>
          haversine({ lat, lng }, { lat: l.lat as number, lng: l.lng as number }) <=
          radiusMeters,
      )
      .sort((a, b) => b.listPrice - a.listPrice)
      .slice(0, limit);
  }
  // ---- User integrations (OAuth tokens) --------------------------------
  /**
   * First active integration for a provider, regardless of user.
   *
   * Background jobs (the post-deploy sitemap submit) have no request context
   * and so no userId, but this is a single-operator deployment: whoever
   * connected Google is the account to act as.
   */
  findActiveIntegration(provider: string): UserIntegration | undefined {
    return db
      .select()
      .from(userIntegrations)
      .where(and(eq(userIntegrations.provider, provider), eq(userIntegrations.active, true))!)
      .get();
  }

  getUserIntegration(userId: number, provider: string): UserIntegration | undefined {
    return db
      .select()
      .from(userIntegrations)
      .where(and(eq(userIntegrations.userId, userId), eq(userIntegrations.provider, provider))!)
      .get();
  }
  upsertUserIntegration(data: InsertUserIntegration): UserIntegration {
    const existing = db
      .select()
      .from(userIntegrations)
      .where(
        and(eq(userIntegrations.userId, data.userId!), eq(userIntegrations.provider, data.provider!))!,
      )
      .get();
    const now = new Date().toISOString();
    const row: any = {
      ...data,
      metadata: typeof (data as any).metadata === "string"
        ? (data as any).metadata
        : JSON.stringify((data as any).metadata ?? {}),
      updatedAt: now,
    };
    if (existing) {
      return db.update(userIntegrations).set(row).where(eq(userIntegrations.id, existing.id)).returning().get();
    }
    return db.insert(userIntegrations).values({ ...row, createdAt: now }).returning().get();
  }
  deleteUserIntegration(userId: number, provider: string): boolean {
    const r = db
      .delete(userIntegrations)
      .where(and(eq(userIntegrations.userId, userId), eq(userIntegrations.provider, provider))!)
      .run();
    return (r.changes ?? 0) > 0;
  }
  updateTourGoogleEventId(tourId: number, googleEventId: string | null) {
    db.update(tours).set({ googleEventId } as any).where(eq(tours.id, tourId)).run();
  }
  // ---- Lead Alerts -------------------------------------------------------
  listLeadAlerts(leadId: number): LeadAlert[] {
    return db
      .select()
      .from(leadAlerts)
      .where(eq(leadAlerts.leadId, leadId))
      .orderBy(desc(leadAlerts.createdAt))
      .all();
  }
  getLeadAlert(id: number): LeadAlert | undefined {
    return db.select().from(leadAlerts).where(eq(leadAlerts.id, id)).get();
  }
  createLeadAlert(data: InsertLeadAlert): LeadAlert {
    return db.insert(leadAlerts).values(data).returning().get();
  }
  updateLeadAlert(id: number, patch: Partial<LeadAlert>): LeadAlert | undefined {
    const updated = db.update(leadAlerts).set(patch).where(eq(leadAlerts.id, id)).returning().get();
    return updated;
  }
  deleteLeadAlert(id: number): boolean {
    const r = db.delete(leadAlerts).where(eq(leadAlerts.id, id)).run();
    return (r.changes ?? 0) > 0;
  }
  // Returns alerts that are "due" — active, instant=false, and last_sent_at
  // is older than the frequency cadence (or null).
  dueLeadAlerts(now = new Date()): LeadAlert[] {
    const all = db.select().from(leadAlerts).where(eq(leadAlerts.active, true)).all();
    const cutoffMs: Record<string, number> = {
      daily: 24 * 60 * 60 * 1000,
      weekly: 7 * 24 * 60 * 60 * 1000,
      monthly: 30 * 24 * 60 * 60 * 1000,
    };
    return all.filter((a) => {
      if (a.instant) return false; // instant alerts fire on listing-event hooks
      const lim = cutoffMs[a.frequency];
      if (!lim) return false;
      if (!a.lastSentAt) return true;
      return now.getTime() - new Date(a.lastSentAt).getTime() >= lim;
    });
  }
  // Unified: returns saved_searches rows that are due to fire — emailAlerts=on,
  // active=on, and lastSentAt is older than the frequency cadence (or null).
  // Personal searches (leadId null) are included so the cron can also email
  // Spencer.
  dueSavedSearches(now = new Date()): SavedSearch[] {
    const all = db.select().from(savedSearches).all();
    const cutoffMs: Record<string, number> = {
      daily: 24 * 60 * 60 * 1000,
      weekly: 7 * 24 * 60 * 60 * 1000,
      monthly: 30 * 24 * 60 * 60 * 1000,
    };
    return all.filter((s: any) => {
      if (!s.emailAlerts) return false;
      if (s.active === false) return false;
      let freq = s.frequency || "daily";
      if (s.instant || freq === "instant") {
        // Instant listing alerts go out after each MLS sync (instantSavedSearches).
        // A market snapshot set to instant would be stats every hour, so it
        // goes out daily instead.
        if ((s.alertType ?? "listings") !== "snapshot") return false;
        freq = "daily";
      }
      const lim = cutoffMs[freq];
      if (!lim) return false;
      if (!s.lastSentAt) return true;
      return now.getTime() - new Date(s.lastSentAt).getTime() >= lim;
    });
  }
  // Instant saved searches: active, email alerts on, frequency 'instant', listings.
  // They aren't on a cadence; they run after each MLS sync finishes.
  instantSavedSearches(): SavedSearch[] {
    return db
      .select()
      .from(savedSearches)
      .all()
      .filter(
        (s: any) =>
          s.emailAlerts &&
          s.active !== false &&
          (s.instant || s.frequency === "instant") &&
          // Snapshots are stats, not listings: they go out daily (dueSavedSearches).
          (s.alertType ?? "listings") !== "snapshot",
      );
  }
  listSavedSearchesByLead(leadId: number): SavedSearch[] {
    return db
      .select()
      .from(savedSearches)
      .where(eq(savedSearches.leadId, leadId))
      .orderBy(desc(savedSearches.createdAt))
      .all();
  }
  // ---- MLS price + status change history --------------------------------
  recordMlsPriceChange(data: InsertMlsPriceHistory): void {
    db.insert(mlsPriceHistory).values(data).run();
  }
  // ---- Market snapshot ---------------------------------------------------
  // Returns counts of: new listings, sold, terminated/expired/withdrawn, and
  // price reductions matching `filters` over the last `daysBack` days.
  // With `since` (an ISO time), the window is instead everything after that
  // moment, and a "new listing" is one that first appeared in the feed after
  // it (created_at), not merely re-synced — instant alerts use this so each
  // email carries only what is new or reduced since the last one.
  marketSnapshot(opts: {
    filters?: any;
    daysBack?: number;
    since?: string;
    previewPage?: number;
  }): {
    newListings: number;
    sold: number;
    terminated: number;
    priceReductions: number;
    averageListPrice: number;
    averageSoldPrice: number;
    activePreview?: {
      total: number;
      items: Pick<MlsListing, "id" | "mlsNumber" | "fullAddress" | "city" | "subdivision" | "listPrice" | "propertySubType" | "beds" | "baths" | "heroImage">[];
    };
    samples: {
      newListings: any[];
      priceReductions: any[];
    };
  } {
    const daysBack = opts.daysBack ?? 30;
    const since = opts.since ? new Date(opts.since).toISOString() : null;
    const cutoff = since ?? new Date(Date.now() - daysBack * 24 * 60 * 60 * 1000).toISOString();

    // Pull a candidate set using the same filter semantics as searchMlsListings
    // BUT without the status=Active default — we want to also include sold
    // and removed listings within the window.
    const f = opts.filters ?? {};
    // Build WHERE for the candidate set (no status restriction).
    // IMPORTANT: saved-search UI emits "any" for unset numeric filters and ""
    // for unset text filters. Treat both as no-op so the snapshot doesn't
    // accidentally filter out everything via gte(col, NaN).
    const numFilter = (v: any): number | null => {
      if (v == null || v === "" || v === "any") return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const strFilter = (v: any): string | null => {
      if (typeof v !== "string") return null;
      const s = v.trim();
      if (!s || s === "any") return null;
      return s;
    };
    const csvFilter = (v: any): string[] => {
      const s = strFilter(v);
      if (!s) return [];
      return s.split(",").map((x) => x.trim()).filter(Boolean);
    };

    const where: any[] = [];
    const minPrice = numFilter(f.minPrice);
    if (minPrice != null) where.push(gte(mlsListings.listPrice, minPrice));
    const maxPrice = numFilter(f.maxPrice);
    if (maxPrice != null) where.push(lte(mlsListings.listPrice, maxPrice));
    const beds = numFilter(f.beds);
    if (beds != null) where.push(gte(mlsListings.beds, beds));
    const baths = numFilter(f.baths);
    if (baths != null) where.push(gte(mlsListings.baths, baths));
    const propertyType = strFilter(f.propertyType);
    if (propertyType) where.push(eq(mlsListings.propertyType, propertyType));
    const neighbourhood = strFilter(f.neighbourhood);
    if (neighbourhood) where.push(eq(mlsListings.neighbourhood, neighbourhood));
    const minSqft = numFilter(f.minSqft);
    if (minSqft != null) where.push(gte(mlsListings.sqft, minSqft));
    const maxSqft = numFilter(f.maxSqft);
    if (maxSqft != null) where.push(lte(mlsListings.sqft, maxSqft));
    // Multi-select CSV filters (saved-search UI stores these as comma strings).
    const cities = csvFilter(f.cities);
    if (cities.length) where.push(inArray(mlsListings.city, cities));
    const subTypes = csvFilter(f.propertySubTypes);
    if (subTypes.length) where.push(inArray(mlsListings.propertySubType, subTypes));
    const subdivisions = csvFilter(f.subdivisions);
    if (subdivisions.length) where.push(inArray(mlsListings.subdivision, subdivisions));
    const districts = csvFilter(f.districts);
    if (districts.length) where.push(inArray(mlsListings.district, districts));

    const keyword = strFilter(f.q);
    if (keyword) {
      const q = `%${keyword}%`;
      where.push(or(like(mlsListings.fullAddress, q), like(mlsListings.neighbourhood, q),
        like(mlsListings.mlsNumber, q), like(mlsListings.description, q)));
    }

    // Avoid loading raw feed payloads and galleries for broad searches.
    const m = mlsListings;
    const candidates = db.select({
      id: m.id, mlsNumber: m.mlsNumber, fullAddress: m.fullAddress, city: m.city,
      subdivision: m.subdivision, listPrice: m.listPrice, propertySubType: m.propertySubType,
      beds: m.beds, baths: m.baths, heroImage: m.heroImage, status: m.status,
      createdAt: m.createdAt, soldPrice: m.soldPrice, removedAt: m.removedAt,
      removedReason: m.removedReason, neighbourhood: m.neighbourhood, syncedAt: m.syncedAt, sqft: m.sqft,
    }).from(m).where(and(...where)).all();

    const candidateIds = new Set(candidates.map((c) => c.id));

    // 1) new listings — first seen in the feed after the cutoff, and still
    //    Active. created_at, not synced_at: every sync re-stamps synced_at on
    //    every active listing, which made every match look new.
    const newListings = candidates.filter((l) => l.status === "Active" && l.createdAt > cutoff);

    // 2) sold — closed within the window per the sales history. The feed sync
    //    marks every listing that leaves as "Removed" with reason "Unknown",
    //    so the listing row alone can't tell a sale from an expiry; mls_history
    //    (status 'S', close date + price) can.
    const salesInWindow = new Map<string, number | null>(
      (
        sqlite
          .prepare(`SELECT id, close_price AS price FROM mls_history WHERE status = 'S' AND close_date >= ?`)
          .all(cutoff.slice(0, 10)) as Array<{ id: string; price: number | null }>
      ).map((r) => [r.id, r.price]),
    );
    const sold = candidates
      .filter((l) => salesInWindow.has(l.id))
      .map((l) => ({ ...l, soldPrice: salesInWindow.get(l.id) ?? l.soldPrice }));

    // 3) terminated/expired/withdrawn within window — removals that weren't sales
    const terminated = candidates.filter(
      (l) =>
        l.removedAt &&
        l.removedAt > cutoff &&
        !salesInWindow.has(l.id) &&
        l.removedReason !== "Sold",
    );

    // 4) price reductions — listings with priceChangedAt in window AND new price
    //    less than previous price. Plus history-table check for older changes
    //    that may have reverted.
    const priceReductionRows = db
      .select()
      .from(mlsPriceHistory)
      .where(since ? gt(mlsPriceHistory.changedAt, since) : gte(mlsPriceHistory.changedAt, cutoff))
      .all();
    const reductionByListing = new Map<string, MlsPriceHistory>();
    for (const h of priceReductionRows) {
      if (!candidateIds.has(h.listingId)) continue;
      if (h.oldPrice == null || h.newPrice == null) continue;
      if (h.newPrice >= h.oldPrice) continue;
      // Keep most recent reduction per listing
      const ex = reductionByListing.get(h.listingId);
      if (!ex || ex.changedAt < h.changedAt) reductionByListing.set(h.listingId, h);
    }
    const priceReductions = Array.from(reductionByListing.values());

    // Aggregate stats
    const activePrices = candidates
      .filter((l) => l.status === "Active")
      .map((l) => l.listPrice);
    const soldPrices = sold.map((l) => l.soldPrice ?? l.listPrice);

    const avg = (arr: number[]) =>
      arr.length === 0 ? 0 : Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);

    const page = opts.previewPage;
    const activePreview = page === undefined ? undefined : {
      total: activePrices.length,
      items: candidates.filter(l => l.status === "Active")
        .sort((a,b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
        .slice(page * 12, (page + 1) * 12)
        .map(({id, mlsNumber, fullAddress, city, subdivision, listPrice, propertySubType, beds, baths, heroImage}) =>
          ({id, mlsNumber, fullAddress, city, subdivision, listPrice, propertySubType, beds, baths, heroImage})),
    };
    return {
      ...(activePreview && {activePreview}),
      newListings: newListings.length,
      sold: sold.length,
      terminated: terminated.length,
      priceReductions: priceReductions.length,
      averageListPrice: avg(activePrices),
      averageSoldPrice: avg(soldPrices),
      samples: {
        newListings: newListings.slice(0, 6).map((l) => ({
          id: l.id,
          fullAddress: l.fullAddress,
          listPrice: l.listPrice,
          neighbourhood: l.neighbourhood,
          syncedAt: l.syncedAt,
          beds: l.beds,
          baths: l.baths,
          sqft: l.sqft,
          heroImage: l.heroImage,
        })),
        priceReductions: priceReductions.slice(0, 6).map((h) => {
          const listing = candidates.find((c) => c.id === h.listingId);
          return {
            id: h.listingId,
            oldPrice: h.oldPrice,
            newPrice: h.newPrice,
            changedAt: h.changedAt,
            fullAddress: listing?.fullAddress,
            neighbourhood: listing?.neighbourhood,
            heroImage: listing?.heroImage,
          };
        }),
      },
    };
  }
  // ---- Testimonials -------------------------------------------------------
  listTestimonials(): Testimonial[] {
    return db.select().from(testimonials).orderBy(asc(testimonials.sortOrder)).all();
  }
  upsertTestimonial(data: InsertTestimonial): Testimonial {
    if (data.id) {
      const existing = db.select().from(testimonials).where(eq(testimonials.id, data.id)).get();
      if (existing) {
        return db.update(testimonials).set(data).where(eq(testimonials.id, data.id)).returning().get();
      }
    }
    return db.insert(testimonials).values(data).returning().get();
  }

  // Tours
  listTours() {
    return db.select().from(tours).orderBy(desc(tours.scheduledFor)).all();
  }
  getTour(id: number): Tour | undefined {
    return db.select().from(tours).where(eq(tours.id, id)).get();
  }
  createTour(data: InsertTour) {
    return db
      .insert(tours)
      .values({
        listingId: data.listingId,
        appointmentAddress: data.appointmentAddress ?? null,
        leadId: data.leadId ?? null,
        scheduledFor: data.scheduledFor,
        status: data.status ?? "requested",
        notes: data.notes ?? null,
        durationMinutes: data.durationMinutes ?? 60,
        clientName: data.clientName ?? null,
        clientEmail: data.clientEmail ?? null,
        clientPhone: data.clientPhone ?? null,
        contactFubId: data.contactFubId ?? null,
        notifyClient: data.notifyClient ?? true,
      })
      .returning()
      .get();
  }
  updateTour(id: number, patch: Partial<Omit<Tour, "id" | "createdAt">>): Tour | undefined {
    return db.update(tours).set(patch).where(eq(tours.id, id)).returning().get();
  }
  updateTourStatus(id: number, status: string) {
    return db
      .update(tours)
      .set({ status })
      .where(eq(tours.id, id))
      .returning()
      .get();
  }

  // ---- POIs cache ---------------------------------------------------------
  getPoisCacheById(id: string): PoiCacheRow | undefined {
    return db.select().from(poisCache).where(eq(poisCache.id, id)).get();
  }
  upsertPoisCache(row: { id: string; lat: number; lng: number; radius: number; payload: string }) {
    const existing = db.select().from(poisCache).where(eq(poisCache.id, row.id)).get();
    if (existing) {
      return db
        .update(poisCache)
        .set({ payload: row.payload, fetchedAt: new Date().toISOString() })
        .where(eq(poisCache.id, row.id))
        .returning()
        .get();
    }
    return db.insert(poisCache).values(row).returning().get();
  }

  // ---- Saved searches -----------------------------------------------------
  listSavedSearches(userId: number): SavedSearch[] {
    return db
      .select()
      .from(savedSearches)
      .where(eq(savedSearches.userId, userId))
      .orderBy(desc(savedSearches.createdAt))
      .all();
  }
  getSavedSearchById(id: number): SavedSearch | undefined {
    return db
      .select()
      .from(savedSearches)
      .where(eq(savedSearches.id, id))
      .get();
  }
  createSavedSearch(data: any): SavedSearch {
    const row: any = {
      userId: data.userId,
      leadId: data.leadId ?? null,
      contactFubId: data.contactFubId ?? null,
      emailRecipient: data.emailRecipient ?? null,
      name: data.name,
      filters: typeof data.filters === "string" ? data.filters : JSON.stringify(data.filters ?? {}),
      emailAlerts: data.emailAlerts ?? true,
      alertType: data.alertType ?? "listings",
      frequency: data.frequency ?? "daily",
      instant: data.instant === true || data.frequency === "instant",
      active: data.active !== false,
    };
    return db.insert(savedSearches).values(row).returning().get();
  }
  updateSavedSearch(id: number, patch: any): SavedSearch | undefined {
    const update: any = { ...patch };
    if (update.filters && typeof update.filters !== "string") {
      update.filters = JSON.stringify(update.filters);
    }
    if (update.frequency === "instant") update.instant = true;
    if (update.frequency && update.frequency !== "instant") update.instant = false;
    return db
      .update(savedSearches)
      .set(update)
      .where(eq(savedSearches.id, id))
      .returning()
      .get();
  }
  deleteSavedSearch(id: number): boolean {
    const r = db.delete(savedSearches).where(eq(savedSearches.id, id)).run();
    return (r.changes ?? 0) > 0;
  }

  // ---- Social posts -------------------------------------------------------
  listSocialPosts(userId: number): SocialPost[] {
    return db
      .select()
      .from(socialPosts)
      .where(eq(socialPosts.userId, userId))
      .orderBy(desc(socialPosts.createdAt))
      .all();
  }
  getSocialPost(id: number): SocialPost | undefined {
    return db.select().from(socialPosts).where(eq(socialPosts.id, id)).get();
  }
  createSocialPost(data: InsertSocialPost & { userId: number; linkUrl?: string | null; variants?: any }): SocialPost {
    return db
      .insert(socialPosts)
      .values({
        userId: data.userId,
        listingId: data.listingId ?? null,
        caption: data.caption,
        imageUrl: data.imageUrl ?? null,
        linkUrl: (data as any).linkUrl ?? null,
        channels: typeof (data as any).channels === "string" ? (data as any).channels : JSON.stringify(data.channels ?? []),
        variants: typeof (data as any).variants === "string" ? (data as any).variants : JSON.stringify((data as any).variants ?? {}),
        mediaUrls: typeof (data as any).mediaUrls === "string" ? (data as any).mediaUrls : JSON.stringify((data as any).mediaUrls ?? []),
        scheduledFor: data.scheduledFor ?? null,
        status: data.status ?? "draft",
      } as any)
      .returning()
      .get();
  }
  updateSocialPost(id: number, patch: Partial<{ status: string; postedAt: string | null; caption: string; imageUrl: string | null; linkUrl: string | null; channels: any; variants: any; mediaUrls: any; scheduledFor: string | null; listingId: string | null }>): SocialPost | undefined {
    const update: any = { ...patch };
    if (update.mediaUrls && typeof update.mediaUrls !== "string") {
      update.mediaUrls = JSON.stringify(update.mediaUrls);
    }
    if (update.channels && typeof update.channels !== "string") {
      update.channels = JSON.stringify(update.channels);
    }
    if (update.variants && typeof update.variants !== "string") {
      update.variants = JSON.stringify(update.variants);
    }
    return db
      .update(socialPosts)
      .set(update)
      .where(eq(socialPosts.id, id))
      .returning()
      .get();
  }
  deleteSocialPost(id: number): boolean {
    const r = db.delete(socialPosts).where(eq(socialPosts.id, id)).run();
    return (r.changes ?? 0) > 0;
  }

  // ---- CMS pages ----------------------------------------------------------
  // Rows are written by /admin/home; readers (public API, SEO injection) must
  // tolerate a missing row and fall back to the factory defaults in
  // shared/home-content.ts, so a fresh database still renders the homepage.
  getPage(slug: string): PageRow | undefined {
    return db.select().from(pages).where(eq(pages.slug, slug)).get();
  }
  listPages(): PageRow[] {
    return db.select().from(pages).orderBy(asc(pages.slug)).all();
  }
  upsertPage(data: InsertPageRow): PageRow {
    const row = { ...data, updatedAt: data.updatedAt ?? new Date().toISOString() };
    const existing = db.select().from(pages).where(eq(pages.slug, data.slug)).get();
    if (existing) {
      return db.update(pages).set(row).where(eq(pages.slug, data.slug)).returning().get();
    }
    return db.insert(pages).values(row).returning().get();
  }
  deletePage(slug: string): boolean {
    const r = db.delete(pages).where(eq(pages.slug, slug)).run();
    return (r.changes ?? 0) > 0;
  }

  // ---- CMS page revisions -------------------------------------------------
  listPageRevisions(slug: string, limit = 30): PageRevision[] {
    return db
      .select()
      .from(pageRevisions)
      .where(eq(pageRevisions.pageSlug, slug))
      .orderBy(desc(pageRevisions.id))
      .limit(limit)
      .all();
  }
  getPageRevision(id: number): PageRevision | undefined {
    return db.select().from(pageRevisions).where(eq(pageRevisions.id, id)).get();
  }
  createPageRevision(row: {
    pageSlug: string;
    snapshot: string;
    label?: string | null;
    createdBy?: string | null;
  }): PageRevision {
    const created = db
      .insert(pageRevisions)
      .values({
        pageSlug: row.pageSlug,
        snapshot: row.snapshot,
        label: row.label ?? null,
        createdBy: row.createdBy ?? null,
      })
      .returning()
      .get();
    this.prunePageRevisions(row.pageSlug);
    return created;
  }
  /** Keep only the newest `keep` snapshots per page so the table stays small. */
  prunePageRevisions(slug: string, keep = 30): void {
    const ids = db
      .select({ id: pageRevisions.id })
      .from(pageRevisions)
      .where(eq(pageRevisions.pageSlug, slug))
      .orderBy(desc(pageRevisions.id))
      .all()
      .map((r) => r.id);
    const stale = ids.slice(keep);
    if (stale.length === 0) return;
    db.delete(pageRevisions).where(inArray(pageRevisions.id, stale)).run();
  }

  // ---- Scheduling: event types -------------------------------------------
  listBookingEventTypes(): BookingEventType[] {
    return db
      .select()
      .from(bookingEventTypes)
      .orderBy(asc(bookingEventTypes.sortOrder), asc(bookingEventTypes.id))
      .all();
  }
  getBookingEventType(id: number): BookingEventType | undefined {
    return db.select().from(bookingEventTypes).where(eq(bookingEventTypes.id, id)).get();
  }
  getBookingEventTypeBySlug(slug: string): BookingEventType | undefined {
    return db.select().from(bookingEventTypes).where(eq(bookingEventTypes.slug, slug)).get();
  }
  createBookingEventType(data: Partial<InsertBookingEventType>): BookingEventType {
    const now = new Date().toISOString();
    return db
      .insert(bookingEventTypes)
      .values({ ...(data as any), createdAt: now, updatedAt: now })
      .returning()
      .get();
  }
  updateBookingEventType(
    id: number,
    patch: Partial<InsertBookingEventType>,
  ): BookingEventType | undefined {
    return db
      .update(bookingEventTypes)
      .set({ ...(patch as any), updatedAt: new Date().toISOString() })
      .where(eq(bookingEventTypes.id, id))
      .returning()
      .get();
  }
  /**
   * Remove an event type, or retire it if bookings still reference it.
   *
   * Every public manage/cancel/reschedule/ICS endpoint reloads the booking's
   * event type, so hard-deleting one that has bookings would 404 those
   * invitees out of their own appointments and strip the agent's ability to
   * clear the mirrored calendar events. When bookings exist we deactivate
   * instead: the row survives for those endpoints, while /book/<slug> stops
   * offering it because the public routes require `active`.
   */
  deleteBookingEventType(id: number): { removed: boolean; deactivated: boolean } {
    const referenced = db.select().from(bookings).where(eq(bookings.eventTypeId, id)).get();
    if (referenced) {
      const updated = db
        .update(bookingEventTypes)
        .set({ active: false, updatedAt: new Date().toISOString() })
        .where(eq(bookingEventTypes.id, id))
        .returning()
        .get();
      return { removed: false, deactivated: !!updated };
    }
    // No bookings — safe to drop it, and its own availability rows with it.
    db.delete(bookingAvailability).where(eq(bookingAvailability.eventTypeId, id)).run();
    const r = db.delete(bookingEventTypes).where(eq(bookingEventTypes.id, id)).run();
    return { removed: (r.changes ?? 0) > 0, deactivated: false };
  }

  // ---- Scheduling: weekly availability -----------------------------------
  // `eventTypeId === null` addresses the default schedule every event type
  // falls back to when it has no rows of its own.
  listBookingAvailability(eventTypeId: number | null): BookingAvailability[] {
    return db
      .select()
      .from(bookingAvailability)
      .where(
        eventTypeId === null
          ? sql`${bookingAvailability.eventTypeId} IS NULL`
          : eq(bookingAvailability.eventTypeId, eventTypeId),
      )
      .orderBy(asc(bookingAvailability.dayOfWeek), asc(bookingAvailability.startMinute))
      .all();
  }
  replaceBookingAvailability(
    eventTypeId: number | null,
    windows: Array<{ dayOfWeek: number; startMinute: number; endMinute: number }>,
  ): BookingAvailability[] {
    const now = new Date().toISOString();
    db.delete(bookingAvailability)
      .where(
        eventTypeId === null
          ? sql`${bookingAvailability.eventTypeId} IS NULL`
          : eq(bookingAvailability.eventTypeId, eventTypeId),
      )
      .run();
    for (const w of windows) {
      db.insert(bookingAvailability)
        .values({
          eventTypeId,
          dayOfWeek: w.dayOfWeek,
          startMinute: w.startMinute,
          endMinute: w.endMinute,
          createdAt: now,
        })
        .run();
    }
    return this.listBookingAvailability(eventTypeId);
  }

  // ---- Scheduling: one-off date overrides --------------------------------
  listBookingDateOverrides(fromDate?: string): BookingDateOverride[] {
    const q = db.select().from(bookingDateOverrides);
    const rows = fromDate
      ? q.where(gte(bookingDateOverrides.date, fromDate)).all()
      : q.all();
    return rows.sort((a, b) => a.date.localeCompare(b.date));
  }
  upsertBookingDateOverride(
    data: Omit<InsertBookingDateOverride, "createdAt">,
  ): BookingDateOverride {
    const existing = db
      .select()
      .from(bookingDateOverrides)
      .where(eq(bookingDateOverrides.date, data.date))
      .get();
    if (existing) {
      return db
        .update(bookingDateOverrides)
        .set(data as any)
        .where(eq(bookingDateOverrides.id, existing.id))
        .returning()
        .get();
    }
    return db
      .insert(bookingDateOverrides)
      .values({ ...(data as any), createdAt: new Date().toISOString() })
      .returning()
      .get();
  }
  deleteBookingDateOverride(id: number): boolean {
    const r = db.delete(bookingDateOverrides).where(eq(bookingDateOverrides.id, id)).run();
    return (r.changes ?? 0) > 0;
  }

  // ---- Scheduling: bookings ----------------------------------------------
  listBookings(opts: { from?: string; to?: string; status?: string; eventTypeId?: number } = {}): Booking[] {
    const clauses: any[] = [];
    if (opts.from) clauses.push(gte(bookings.startsAt, opts.from));
    if (opts.to) clauses.push(lte(bookings.startsAt, opts.to));
    if (opts.status) clauses.push(eq(bookings.status, opts.status));
    if (opts.eventTypeId) clauses.push(eq(bookings.eventTypeId, opts.eventTypeId));
    const base = db.select().from(bookings);
    const rows = clauses.length > 0 ? base.where(and(...clauses)!).all() : base.all();
    return rows.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  }
  getBooking(id: number): Booking | undefined {
    return db.select().from(bookings).where(eq(bookings.id, id)).get();
  }
  getBookingByUid(uid: string): Booking | undefined {
    return db.select().from(bookings).where(eq(bookings.uid, uid)).get();
  }
  createBooking(data: Omit<InsertBooking, "createdAt" | "updatedAt">): Booking {
    const now = new Date().toISOString();
    return db
      .insert(bookings)
      .values({ ...(data as any), createdAt: now, updatedAt: now })
      .returning()
      .get();
  }
  /**
   * Insert a booking only if nothing already occupies its span, checked and
   * written as one atomic step. Returns null when the slot was taken.
   *
   * Slot validation happens earlier in the request, but it straddles an
   * `await` on Google's free/busy call: two submissions for the same time can
   * both snapshot a free calendar, both pass validation, and both insert.
   * better-sqlite3 is synchronous, so a transaction here closes that window —
   * this re-check and the insert cannot interleave with another request.
   *
   * Both sides are widened by their event type's buffers, so the guard
   * enforces the same spacing the slot engine offered rather than only
   * catching exact double-books.
   */
  createBookingIfFree(
    data: Omit<InsertBooking, "createdAt" | "updatedAt">,
    pad: { beforeMinutes: number; afterMinutes: number },
  ): Booking | null {
    const before = Math.max(0, pad.beforeMinutes) * 60_000;
    const after = Math.max(0, pad.afterMinutes) * 60_000;
    const wantStart = Date.parse(String(data.startsAt)) - before;
    const wantEnd = Date.parse(String(data.endsAt)) + after;

    const buffersByType = new Map<number, { before: number; after: number }>();
    for (const et of this.listBookingEventTypes()) {
      buffersByType.set(et.id, {
        before: Math.max(0, et.bufferBeforeMinutes) * 60_000,
        after: Math.max(0, et.bufferAfterMinutes) * 60_000,
      });
    }

    const now = new Date().toISOString();
    const txn = sqlite.transaction(() => {
      // A day either side comfortably covers any buffer we allow (240 min).
      const windowFrom = new Date(wantStart - 86_400_000).toISOString();
      const windowTo = new Date(wantEnd + 86_400_000).toISOString();
      const clash = db
        .select()
        .from(bookings)
        .where(
          and(
            eq(bookings.status, "confirmed"),
            lte(bookings.startsAt, windowTo),
            gte(bookings.endsAt, windowFrom),
          )!,
        )
        .all()
        .some((b) => {
          const p = buffersByType.get(b.eventTypeId) ?? { before: 0, after: 0 };
          const bStart = Date.parse(b.startsAt) - p.before;
          const bEnd = Date.parse(b.endsAt) + p.after;
          return wantStart < bEnd && bStart < wantEnd;
        });
      if (clash) return null;
      return db
        .insert(bookings)
        .values({ ...(data as any), createdAt: now, updatedAt: now })
        .returning()
        .get();
    });
    return txn() as Booking | null;
  }
  updateBooking(id: number, patch: Partial<InsertBooking>): Booking | undefined {
    return db
      .update(bookings)
      .set({ ...(patch as any), updatedAt: new Date().toISOString() })
      .where(eq(bookings.id, id))
      .returning()
      .get();
  }
  /**
   * Confirmed bookings overlapping [fromIso, toIso). Used both to paint the
   * booking page's busy times and to re-check for a double-book at the moment
   * of writing. `excludeId` lets a reschedule ignore its own row.
   */
  listBookingsInRange(fromIso: string, toIso: string, excludeId?: number): Booking[] {
    return db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.status, "confirmed"),
          lte(bookings.startsAt, toIso),
          gte(bookings.endsAt, fromIso),
        )!,
      )
      .all()
      .filter((b) => (excludeId ? b.id !== excludeId : true));
  }
  countBookingsBetween(fromIso: string, toIso: string, eventTypeId?: number): number {
    return this.listBookingsInRange(fromIso, toIso).filter((b) =>
      eventTypeId ? b.eventTypeId === eventTypeId : true,
    ).length;
  }

  // ---- CRM (imported from Follow Up Boss, now kept by the app) --------------
  //
  // Upserts are keyed on the row's id (FUB's for imported rows) so writing a
  // row again updates it in place, batched in one transaction.

  /** Generic upsert-by-fub_id. Returns how many rows were new vs. changed. */
  private upsertByFubId(
    table: any,
    rows: Array<Record<string, any>>,
    key: string = "fubId",
  ): { inserted: number; updated: number } {
    let inserted = 0;
    let updated = 0;
    const txn = sqlite.transaction(() => {
      for (const row of rows) {
        const idValue = row[key];
        if (idValue == null || idValue === "") continue;
        const existing = db.select().from(table).where(eq(table[key], idValue)).get();
        if (existing) {
          db.update(table).set(row).where(eq(table[key], idValue)).run();
          updated++;
        } else {
          db.insert(table).values(row).run();
          inserted++;
        }
      }
    });
    txn();
    return { inserted, updated };
  }

  upsertCrmContacts(rows: Array<Record<string, any>>) {
    return this.upsertByFubId(crmContacts, rows);
  }
  upsertCrmPipelines(rows: Array<Record<string, any>>) {
    return this.upsertByFubId(crmPipelines, rows);
  }
  upsertCrmStages(rows: Array<Record<string, any>>) {
    return this.upsertByFubId(crmStages, rows);
  }
  /**
   * Replace the deal-stage set outright, in one transaction.
   *
   * Upserting is wrong for this table: a stage retired in Follow Up Boss would
   * linger as a permanently empty column on the pipeline board, and the rows
   * an earlier version wrote here from /v1/stages — people stages, from a
   * different id space, which no deal can ever match — would never clear.
   *
   * Deleting only what the incoming set does not mention keeps the ids of
   * stages that survive, so the deals pointing at them stay attached.
   */
  replaceCrmStages(rows: Array<Record<string, any>>): { inserted: number; updated: number; removed: number } {
    let removed = 0;
    let result = { inserted: 0, updated: 0 };
    const txn = sqlite.transaction(() => {
      result = this.upsertByFubId(crmStages, rows);
      const keep = new Set(rows.map((r) => String(r.fubId)));
      for (const existing of db.select().from(crmStages).all()) {
        if (keep.has(String(existing.fubId))) continue;
        db.delete(crmStages).where(eq(crmStages.fubId, existing.fubId)).run();
        removed++;
      }
    });
    txn();
    return { ...result, removed };
  }
  upsertCrmDeals(rows: Array<Record<string, any>>) {
    return this.upsertByFubId(crmDeals, rows);
  }
  /** Activities are keyed on the namespaced uid, not the bare FUB id. */
  upsertCrmActivities(rows: Array<Record<string, any>>) {
    return this.upsertByFubId(crmActivities, rows, "uid");
  }

  listCrmContacts(opts: { q?: string; stage?: string; limit?: number } = {}): CrmContact[] {
    const clauses: any[] = [];
    if (opts.stage) clauses.push(eq(crmContacts.stage, opts.stage));
    if (opts.q) {
      const like = `%${opts.q.toLowerCase()}%`;
      // Phone numbers by their digits, so "4033994330", "403-399-4330" and
      // "(403) 399 4330" all find a number stored as "403 399 4330".
      const digits = opts.q.replace(/\D/g, "");
      clauses.push(
        or(
          sql`lower(${crmContacts.name}) LIKE ${like}`,
          sql`lower(${crmContacts.email}) LIKE ${like}`,
          sql`${crmContacts.phone} LIKE ${like}`,
          ...(digits.length >= 3
            ? [sql`replace(replace(replace(replace(replace(replace(${crmContacts.phone}, ' ', ''), '-', ''), '(', ''), ')', ''), '.', ''), '+', '') LIKE ${`%${digits}%`}`]
            : []),
        )!,
      );
    }
    const base = db.select().from(crmContacts);
    const rows = clauses.length > 0 ? base.where(and(...clauses)!).all() : base.all();
    return rows
      .sort((a, b) => (b.fubUpdatedAt ?? "").localeCompare(a.fubUpdatedAt ?? ""))
      .slice(0, opts.limit ?? 200);
  }
  getCrmContact(fubId: string): CrmContact | undefined {
    return db.select().from(crmContacts).where(eq(crmContacts.fubId, fubId)).get();
  }
  countCrmContacts(): number {
    return db.select().from(crmContacts).all().length;
  }
  /**
   * Just the contact ids, in numeric order, for the text backfill to walk.
   *
   * Ordered and resumed on the id cast to an integer rather than compared as
   * text: Follow Up Boss ids are numeric strings, and lexicographic order puts
   * "10000" before "9999", which would make a resume skip several thousand
   * contacts and call the job complete.
   */
  listCrmContactIds(afterFubId?: string | null): string[] {
    const rows = afterFubId
      ? sqlite
          .prepare(
            "SELECT fub_id FROM crm_contacts WHERE CAST(fub_id AS INTEGER) > CAST(? AS INTEGER) ORDER BY CAST(fub_id AS INTEGER)",
          )
          .all(afterFubId)
      : sqlite
          .prepare("SELECT fub_id FROM crm_contacts ORDER BY CAST(fub_id AS INTEGER)")
          .all();
    return (rows as Array<{ fub_id: string }>).map((r) => r.fub_id);
  }

  // ---- Monthly market statistics ------------------------------------------

  /** Every stored figure for the given periods. */
  listMarketStats(periods: string[]): Array<{
    period: string;
    propertyType: string;
    benchmarkPrice: number | null;
    sales: number | null;
    activeListings: number | null;
    avgDom: number | null;
  }> {
    if (periods.length === 0) return [];
    const holes = periods.map(() => "?").join(",");
    const rows = sqlite
      .prepare(
        `SELECT period, property_type, benchmark_price, sales, active_listings, avg_dom
         FROM market_stats WHERE period IN (${holes})`,
      )
      .all(...periods) as Array<Record<string, any>>;
    return rows.map((r) => ({
      period: r.period,
      propertyType: r.property_type,
      benchmarkPrice: r.benchmark_price,
      sales: r.sales,
      activeListings: r.active_listings,
      avgDom: r.avg_dom,
    }));
  }

  /**
   * Write one period's figures.
   *
   * Merges rather than replaces: a caller sending only a benchmark price must
   * not blank the sales count entered a minute earlier, which is exactly what
   * a form that submits one section at a time would otherwise do.
   */
  upsertMarketStats(
    period: string,
    entries: Array<{
      propertyType: string;
      benchmarkPrice?: number | null;
      sales?: number | null;
      activeListings?: number | null;
      avgDom?: number | null;
    }>,
  ): number {
    const now = new Date().toISOString();
    const txn = sqlite.transaction(() => {
      for (const e of entries) {
        sqlite
          .prepare(
            `INSERT INTO market_stats (period, property_type, benchmark_price, sales, active_listings, avg_dom, updated_at)
             VALUES (?,?,?,?,?,?,?)
             ON CONFLICT(period, property_type) DO UPDATE SET
               benchmark_price = COALESCE(excluded.benchmark_price, market_stats.benchmark_price),
               sales           = COALESCE(excluded.sales,           market_stats.sales),
               active_listings = COALESCE(excluded.active_listings, market_stats.active_listings),
               avg_dom         = COALESCE(excluded.avg_dom,         market_stats.avg_dom),
               updated_at      = excluded.updated_at`,
          )
          .run(
            period,
            e.propertyType,
            e.benchmarkPrice ?? null,
            e.sales ?? null,
            e.activeListings ?? null,
            e.avgDom ?? null,
            now,
          );
      }
    });
    txn();
    return entries.length;
  }

  /** Clear one figure — the only way to undo a typo, since upserts merge. */
  clearMarketStat(period: string, propertyType: string, field: string): void {
    const allowed: Record<string, string> = {
      benchmarkPrice: "benchmark_price",
      sales: "sales",
      activeListings: "active_listings",
      avgDom: "avg_dom",
    };
    const column = allowed[field];
    if (!column) throw new Error(`Unknown market stat field: ${field}`);
    sqlite
      .prepare(`UPDATE market_stats SET ${column} = NULL, updated_at = ? WHERE period = ? AND property_type = ?`)
      .run(new Date().toISOString(), period, propertyType);
  }

  /** Periods with at least one figure, newest first. */
  listMarketPeriods(): string[] {
    return (
      sqlite.prepare("SELECT DISTINCT period FROM market_stats ORDER BY period DESC").all() as Array<{
        period: string;
      }>
    ).map((r) => r.period);
  }

  getMarketCommentary(period: string): string | null {
    const row = sqlite.prepare("SELECT body FROM market_commentary WHERE period = ?").get(period) as
      | { body: string | null }
      | undefined;
    return row?.body ?? null;
  }

  getMarketCommentaryFull(period: string): { headline: string | null; body: string | null } | null {
    const row = sqlite.prepare("SELECT headline, body FROM market_commentary WHERE period = ?").get(period) as
      | { headline: string | null; body: string | null }
      | undefined;
    return row ?? null;
  }

  setMarketCommentary(period: string, headline: string | null, body: string | null): void {
    sqlite
      .prepare(
        `INSERT INTO market_commentary (period, headline, body, updated_at) VALUES (?,?,?,?)
         ON CONFLICT(period) DO UPDATE SET headline = excluded.headline, body = excluded.body, updated_at = excluded.updated_at`,
      )
      .run(period, headline, body, new Date().toISOString());
  }

  /** Store a Follow Up Boss configuration resource exactly as it came back. */
  putCrmConfig(resource: string, records: unknown[]): void {
    sqlite
      .prepare(
        "INSERT INTO crm_config (resource, count, json, fetched_at) VALUES (?,?,?,?) " +
          "ON CONFLICT(resource) DO UPDATE SET count=excluded.count, json=excluded.json, fetched_at=excluded.fetched_at",
      )
      .run(resource, records.length, JSON.stringify(records), new Date().toISOString());
  }

  /** Config resources with their record counts, without the payloads. */
  listCrmConfig(): Array<{ resource: string; count: number; fetchedAt: string }> {
    return (
      sqlite
        .prepare("SELECT resource, count, fetched_at FROM crm_config ORDER BY resource")
        .all() as Array<{ resource: string; count: number; fetched_at: string }>
    ).map((r) => ({ resource: r.resource, count: r.count, fetchedAt: r.fetched_at }));
  }

  getCrmConfig(resource: string): unknown[] | null {
    const row = sqlite
      .prepare("SELECT json FROM crm_config WHERE resource = ?")
      .get(resource) as { json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.json);
    } catch {
      return null;
    }
  }

  getCrmActivityByUid(uid: string): CrmActivity | undefined {
    return db.select().from(crmActivities).where(eq(crmActivities.uid, uid)).get();
  }

  /** Every stored recording URL, with the call it belongs to. */
  listCrmRecordingUrls(limit?: number): Array<{ uid: string; fubId: string | null; url: string }> {
    const rows = sqlite
      .prepare("SELECT uid, fub_id, raw FROM crm_activities WHERE kind = 'call'")
      .all() as Array<{ uid: string; fub_id: string | null; raw: string }>;
    const out: Array<{ uid: string; fubId: string | null; url: string }> = [];
    for (const r of rows) {
      let url: unknown;
      try {
        url = JSON.parse(r.raw)?.recordingUrl;
      } catch {
        continue;
      }
      if (typeof url !== "string" || !url) continue;
      out.push({ uid: r.uid, fubId: r.fub_id, url });
      if (limit && out.length >= limit) break;
    }
    return out;
  }

  /**
   * What the call recordings would cost to bring across, without fetching any.
   *
   * The audio itself lives on Follow Up Boss's infrastructure and the stored
   * `recordingUrl` stops resolving when the account closes, so this is the
   * number that decides whether downloading them is an afternoon or a storage
   * problem. Size is estimated from call duration at a typical compressed
   * bitrate — good enough to choose a disk, not a billing figure.
   */
  crmRecordingInventory(): {
    calls: number;
    withRecording: number;
    totalSeconds: number;
    estimatedBytes: number;
  } {
    const rows = sqlite
      .prepare("SELECT duration_seconds, raw FROM crm_activities WHERE kind = 'call'")
      .all() as Array<{ duration_seconds: number | null; raw: string }>;

    let withRecording = 0;
    let totalSeconds = 0;
    for (const r of rows) {
      let url: unknown;
      try {
        url = JSON.parse(r.raw)?.recordingUrl;
      } catch {
        continue;
      }
      if (typeof url !== "string" || !url) continue;
      withRecording++;
      totalSeconds += r.duration_seconds ?? 0;
    }
    // ~32 kbps mono, the usual shape of a call recording: 4 KB per second.
    return {
      calls: rows.length,
      withRecording,
      totalSeconds,
      estimatedBytes: totalSeconds * 4096,
    };
  }

  listCrmPipelines(): CrmPipeline[] {
    return db.select().from(crmPipelines).all();
  }
  listCrmStages(): CrmStage[] {
    return db
      .select()
      .from(crmStages)
      .all()
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }
  listCrmDeals(
    opts: { stageFubId?: string; contactFubId?: string; limit?: number } = {},
  ): CrmDeal[] {
    // Filters are applied in the query, before the limit. Truncating the whole
    // account first and filtering after would hide a contact's deals whenever
    // they fall outside the newest N account-wide.
    const clauses: any[] = [];
    if (opts.stageFubId) clauses.push(eq(crmDeals.stageFubId, opts.stageFubId));
    if (opts.contactFubId) clauses.push(eq(crmDeals.contactFubId, opts.contactFubId));
    const base = db.select().from(crmDeals);
    const rows = clauses.length > 0 ? base.where(and(...clauses)!).all() : base.all();
    return rows
      .sort((a, b) => (b.fubUpdatedAt ?? "").localeCompare(a.fubUpdatedAt ?? ""))
      .slice(0, opts.limit ?? 500);
  }

  listCrmActivities(
    opts: { contactFubId?: string; kind?: string; limit?: number } = {},
  ): CrmActivity[] {
    const clauses: any[] = [];
    if (opts.contactFubId) clauses.push(eq(crmActivities.contactFubId, opts.contactFubId));
    if (opts.kind) clauses.push(eq(crmActivities.kind, opts.kind));
    const base = db.select().from(crmActivities);
    const rows = clauses.length > 0 ? base.where(and(...clauses)!).all() : base.all();
    return rows
      .sort((a, b) => (b.occurredAt ?? "").localeCompare(a.occurredAt ?? ""))
      .slice(0, opts.limit ?? 200);
  }
  /** Open tasks and upcoming appointments, soonest first. */
  listCrmOpenTasks(limit = 50): CrmActivity[] {
    return db
      .select()
      .from(crmActivities)
      .where(
        and(
          inArray(crmActivities.kind, ["task", "appointment"]),
          eq(crmActivities.completed, false),
        )!,
      )
      .all()
      .sort((a, b) => (a.dueAt ?? "9999").localeCompare(b.dueAt ?? "9999"))
      .slice(0, limit);
  }

  createCrmSyncRun(data: Omit<InsertCrmSyncRun, "id">): CrmSyncRun {
    return db.insert(crmSyncRuns).values(data as any).returning().get();
  }
  finishCrmSyncRun(id: number, patch: Partial<InsertCrmSyncRun>): CrmSyncRun | undefined {
    return db.update(crmSyncRuns).set(patch as any).where(eq(crmSyncRuns.id, id)).returning().get();
  }
  /** The most recent run per resource — what the admin status panel shows. */
  /**
   * The newest run per resource.
   *
   * `activeResources` filters out resources that are no longer synced at all.
   * Without it a retired resource keeps showing its final run forever, and if
   * that run failed — which is exactly why a resource gets retired — the panel
   * reports a permanent error for something nothing is even attempting. That
   * is what textMessages did after it moved to per-contact fetching: its last
   * scheduled run was the 400 that prompted the move, and no later run could
   * ever replace it.
   */
  latestCrmSyncRuns(activeResources?: string[]): CrmSyncRun[] {
    const active = activeResources ? new Set(activeResources) : null;
    const all = db.select().from(crmSyncRuns).orderBy(desc(crmSyncRuns.id)).all();
    const seen = new Set<string>();
    const out: CrmSyncRun[] = [];
    for (const r of all) {
      if (active && !active.has(r.resource)) continue;
      if (seen.has(r.resource)) continue;
      seen.add(r.resource);
      out.push(r);
    }
    return out;
  }
  /**
   * Newest cursor for a resource, for resuming where the last run stopped.
   *
   * Successful runs only by default, which is what the scheduled sync wants:
   * its cursor is a high-water mark over a whole collection, and honouring one
   * from a run that failed part-way could skip everything after the failure.
   *
   * `includePartial` takes the newest cursor whatever the run's status, for a
   * job whose cursor means "the last item I definitely finished" rather than
   * "how far this collection is mirrored". The text backfill is that job — it
   * records the last contact it actually completed, so an interrupted run is
   * precisely the case where its cursor matters most. Without this the resume
   * it advertises silently never happens: the interrupted run is `partial`, so
   * its mark is ignored and the next run walks all 4,907 contacts again.
   */
  lastCrmCursor(resource: string, opts: { includePartial?: boolean } = {}): string | null {
    const where = opts.includePartial
      ? eq(crmSyncRuns.resource, resource)
      : and(eq(crmSyncRuns.resource, resource), eq(crmSyncRuns.status, "ok"))!;
    const row = db.select().from(crmSyncRuns).where(where).orderBy(desc(crmSyncRuns.id)).get();
    return row?.cursor ?? null;
  }
  /**
   * Trim run history to the last `keepPerResource` per resource.
   *
   * A resource absent from `activeResources` is no longer synced, so its rows
   * go entirely rather than being trimmed — filtering them out of the display
   * alone would leave dead rows accumulating in the table.
   */
  pruneCrmSyncRuns(keepPerResource = 20, activeResources?: string[]): void {
    const active = activeResources ? new Set(activeResources) : null;
    const byResource = new Map<string, number[]>();
    const retired: number[] = [];
    for (const r of db.select().from(crmSyncRuns).orderBy(desc(crmSyncRuns.id)).all()) {
      if (active && !active.has(r.resource)) {
        retired.push(r.id);
        continue;
      }
      const list = byResource.get(r.resource) ?? [];
      list.push(r.id);
      byResource.set(r.resource, list);
    }
    const stale: number[] = [...retired];
    for (const ids of Array.from(byResource.values())) stale.push(...ids.slice(keepPerResource));
    if (stale.length > 0) {
      db.delete(crmSyncRuns).where(inArray(crmSyncRuns.id, stale)).run();
    }
  }
}

export const storage = new DatabaseStorage();
export { stripUser };
