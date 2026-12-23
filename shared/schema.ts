import { sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

// ---- Users (agent accounts) -----------------------------------------------
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  name: text("name").notNull(),
  title: text("title"),
  avatar: text("avatar"),
  phone: text("phone"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const insertUserSchema = createInsertSchema(users).pick({
  email: true,
  name: true,
  title: true,
  avatar: true,
  phone: true,
});

export const signUpSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8, "At least 8 characters"),
  name: z.string().min(2),
});

export const signInSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;
export type PublicUser = Omit<User, "passwordHash">;

// ---- Listings -------------------------------------------------------------
export const listings = sqliteTable("listings", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull(),
  address: text("address").notNull(),
  neighbourhood: text("neighbourhood").notNull(),
  city: text("city").notNull().default("Calgary, AB"),
  price: integer("price").notNull(),
  beds: integer("beds").notNull(),
  baths: real("baths").notNull(),
  sqft: integer("sqft").notNull(),
  lotSize: text("lot_size"),
  yearBuilt: integer("year_built").notNull(),
  type: text("type").notNull(),
  status: text("status").notNull().default("active"),
  description: text("description").notNull(),
  features: text("features").notNull().default("[]"), // JSON array
  heroImage: text("hero_image").notNull(),
  gallery: text("gallery").notNull().default("[]"), // JSON array
  lat: real("lat").notNull(),
  lng: real("lng").notNull(),
  views: integer("views").notNull().default(0),
  userId: integer("user_id").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const insertListingSchema = createInsertSchema(listings).omit({
  createdAt: true,
  views: true,
});

export type InsertListing = z.infer<typeof insertListingSchema>;
export type ListingRow = typeof listings.$inferSelect;

// ---- Leads ----------------------------------------------------------------
export const leads = sqliteTable("leads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  listingId: text("listing_id"),
  name: text("name").notNull(),
  email: text("email").notNull(),
  phone: text("phone"),
  message: text("message").notNull(),
  source: text("source").notNull().default("Landing page"),
  status: text("status").notNull().default("new"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const insertLeadSchema = createInsertSchema(leads).omit({
  id: true,
  createdAt: true,
});

export const inquirySchema = z.object({
  listingId: z.string().optional(),
  name: z.string().min(2),
  email: z.string().email(),
  phone: z.string().optional(),
  message: z.string().min(1),
  source: z.string().optional(),
});

export type InsertLead = z.infer<typeof insertLeadSchema>;
export type Lead = typeof leads.$inferSelect;

// ---- Messages (lead thread) -----------------------------------------------
export const messages = sqliteTable("messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  leadId: integer("lead_id").notNull(),
  fromAgent: integer("from_agent", { mode: "boolean" }).notNull().default(false),
  body: text("body").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const insertMessageSchema = createInsertSchema(messages).omit({
  id: true,
  createdAt: true,
});

export type InsertMessage = z.infer<typeof insertMessageSchema>;
export type Message = typeof messages.$inferSelect;

// ---- Tours ----------------------------------------------------------------
// A showing. listingId is an MLS number for anything created from the admin
// showing form or the client portal, or a managed-listing id for older rows.
// Client details are snapshotted onto the row so an invite still reaches the
// right person after a CRM contact is edited or a lead is deleted; leadId and
// contactFubId only link back.
export const tours = sqliteTable("tours", {
  // Listing appointments store the selected Google address and use google:<place ID> as listingId.
  appointmentAddress: text("appointment_address"),
  id: integer("id").primaryKey({ autoIncrement: true }),
  listingId: text("listing_id").notNull(),
  leadId: integer("lead_id"),
  scheduledFor: text("scheduled_for").notNull(),
  status: text("status").notNull().default("requested"),
  notes: text("notes"),
  durationMinutes: integer("duration_minutes").notNull().default(60),
  clientName: text("client_name"),
  clientEmail: text("client_email"),
  clientPhone: text("client_phone"),
  contactFubId: text("contact_fub_id"),
  // Whether the client gets calendar invites (and updates) for this showing.
  notifyClient: integer("notify_client", { mode: "boolean" }).notNull().default(true),
  // Spencer's own Google Calendar copy. Also the client's invite when
  // inviteChannel is "google" (they're an attendee on it).
  googleEventId: text("google_event_id"),
  // How the client was invited — sticky, so updates and cancellations reach
  // them the same way: "google" (attendee, Google emails) | "email" (.ics).
  inviteChannel: text("invite_channel"),
  inviteSequence: integer("invite_sequence").notNull().default(0),
  invitedAt: text("invited_at"),
  inviteError: text("invite_error"),
  // Morning-of text reminder (server/showing-reminders.ts).
  reminderSentAt: text("reminder_sent_at"),
  reminderError: text("reminder_error"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const insertTourSchema = createInsertSchema(tours).omit({
  id: true,
  createdAt: true,
});

export type InsertTour = z.infer<typeof insertTourSchema>;
export type Tour = typeof tours.$inferSelect;

// ---- MLS Listings (live Pillar 9 feed) ------------------------------------
// Mirrors the public listing card we want to render. Photos and description
// come from the RETS Property/Media resources. We keep raw RETS fields out of
// here on purpose — anything specific gets normalized at sync time.
export const mlsListings = sqliteTable("mls_listings", {
  // Pillar 9 ListingKey or MLS#. Used as primary key so re-syncs idempotently upsert.
  id: text("id").primaryKey(),
  mlsNumber: text("mls_number").notNull(),
  // Pillar 9 ListingKeyNumeric — the numeric ID required by RETS GetObject for photos.
  listingKey: integer("listing_key"),
  status: text("status").notNull().default("Active"), // Active / Pending / Sold / Conditional
  listPrice: integer("list_price").notNull(),
  soldPrice: integer("sold_price"),
  // Address
  streetNumber: text("street_number"),
  streetName: text("street_name"),
  unit: text("unit"),
  fullAddress: text("full_address").notNull(),
  neighbourhood: text("neighbourhood"),
  city: text("city").notNull().default("Calgary"),
  province: text("province").notNull().default("AB"),
  postalCode: text("postal_code"),
  lat: real("lat"),
  lng: real("lng"),
  // Property
  propertyType: text("property_type").notNull().default("Detached"),
  propertySubType: text("property_sub_type"),
  beds: integer("beds").notNull().default(0),
  bedsAbove: integer("beds_above"),
  bedsBelow: integer("beds_below"),
  baths: real("baths").notNull().default(0),
  halfBaths: integer("half_baths"),
  sqft: integer("sqft"),
  sqftBelow: integer("sqft_below"),
  lotSize: text("lot_size"),
  yearBuilt: integer("year_built"),
  parking: text("parking"),
  lotSqft: integer("lot_sqft"), // LotSizeSquareFeet (or acres × 43,560)
  garageSpaces: integer("garage_spaces"),
  // ---- structured Pillar 9 fields (populated lazily; multi-value stored as
  // raw RETS string with separators preserved, matched with LIKE at query time) ----
  structureType: text("structure_type"),
  architecturalStyle: text("architectural_style"),
  levels: text("levels"),
  basement: text("basement"),
  basementDevelopment: text("basement_development"),
  parkingFeatures: text("parking_features"),
  garageYn: integer("garage_yn", { mode: "boolean" }),
  lotFeatures: text("lot_features"),
  laundryFeatures: text("laundry_features"),
  appliances: text("appliances"),
  cooling: text("cooling"),
  heating: text("heating"),
  flooring: text("flooring"),
  fireplacesTotal: integer("fireplaces_total"),
  fireplaceFeatures: text("fireplace_features"),
  poolPrivateYn: integer("pool_private_yn", { mode: "boolean" }),
  poolFeatures: text("pool_features"),
  waterfrontYn: integer("waterfront_yn", { mode: "boolean" }),
  view: text("view"),
  subdivision: text("subdivision"),
  district: text("district"),
  condoFee: integer("condo_fee"),
  associationFeeIncludes: text("association_fee_includes"),
  associationAmenities: text("association_amenities"),
  accessibilityFeatures: text("accessibility_features"),
  inclusions: text("inclusions"),
  exclusions: text("exclusions"),
  zoning: text("zoning"),
  suite: text("suite"),
  legalSuiteYn: integer("legal_suite_yn", { mode: "boolean" }),
  suiteLocation: text("suite_location"),
  // Price change tracking (populated by sync when price changes)
  previousPrice: integer("previous_price"),
  priceChangedAt: text("price_changed_at"),
  // Pillar 9 StatusChangeTimestamp — when the listing entered its current
  // status. Drives "newest first" ordering on the featured rail.
  statusChangedAt: text("status_changed_at"),
  // Removal tracking — when a listing disappears from the Pillar 9 active feed,
  // we capture the date it stopped appearing and the prior status if known.
  // removedReason values: Sold | Expired | Withdrawn | Terminated | Pending | Unknown.
  removedAt: text("removed_at"),
  removedReason: text("removed_reason"),
  // ---- /structured fields ----
  // Listing meta
  listDate: text("list_date"),
  daysOnMarket: integer("days_on_market"),
  description: text("description"),
  features: text("features").notNull().default("[]"), // JSON array
  // Listing agent / brokerage (from RETS)
  listAgentName: text("list_agent_name"),
  listAgentPhone: text("list_agent_phone"),
  listOffice: text("list_office"),
  // Photos
  heroImage: text("hero_image"),
  gallery: text("gallery").notNull().default("[]"), // JSON array of URLs
  photoCount: integer("photo_count").notNull().default(0),
  // Sync bookkeeping
  source: text("source").notNull().default("pillar9"), // pillar9 | seed | manual
  rawJson: text("raw_json"), // optional — full RETS row for debugging
  syncedAt: text("synced_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type MlsListing = typeof mlsListings.$inferSelect;
export type InsertMlsListing = typeof mlsListings.$inferInsert;

// ---- MLS Sync Runs --------------------------------------------------------
export const mlsSyncRuns = sqliteTable("mls_sync_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  startedAt: text("started_at").notNull(),
  finishedAt: text("finished_at"),
  status: text("status").notNull().default("running"), // running | success | error | skipped
  source: text("source").notNull().default("pillar9"), // pillar9 | seed
  fetched: integer("fetched").notNull().default(0),
  upserted: integer("upserted").notNull().default(0),
  removed: integer("removed").notNull().default(0),
  errorMessage: text("error_message"),
});

export type MlsSyncRun = typeof mlsSyncRuns.$inferSelect;

// ---- Blog posts -----------------------------------------------------------
export const blogPosts = sqliteTable("blog_posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull(),
  excerpt: text("excerpt").notNull(),
  body: text("body").notNull(),
  category: text("category").notNull().default("Market"),
  heroImage: text("hero_image").notNull(),
  // SEO alt text for the hero image — the post's focus keyword. Falls back
  // to the post title in the client when null.
  heroImageAlt: text("hero_image_alt"),
  authorName: text("author_name").notNull().default("Spencer Rivers"),
  authorAvatar: text("author_avatar"),
  readMinutes: integer("read_minutes").notNull().default(4),
  // "draft" → hidden from public /blog, visible in /admin/blog only.
  // "published" → live on the public site. Posts created by the BOFU
  // auto-blog pipeline land as drafts for Spencer to review + publish.
  status: text("status").notNull().default("published"),
  publishedAt: text("published_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  // When the body links to a YouTube video, the page embeds it and describes
  // it to search engines (VideoObject). YouTube won't tell a server when the
  // video went live or how long it is, so the editor records both here:
  // ISO date (or timestamp) and m:ss / ISO 8601 duration. Null = unknown;
  // the schema then falls back to publishedAt and omits the length.
  videoUploadDate: text("video_upload_date"),
  videoDuration: text("video_duration"),
});

export type BlogPost = typeof blogPosts.$inferSelect;
export type InsertBlogPost = typeof blogPosts.$inferInsert;

// ---- Neighbourhoods (editorial content) -----------------------------------
export const neighbourhoods = sqliteTable("neighbourhoods", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  tagline: text("tagline").notNull(),
  // Long-form editorial paragraphs (JSON array of strings)
  story: text("story").notNull().default("[]"),
  outsideCopy: text("outside_copy").notNull().default("[]"),
  amenitiesCopy: text("amenities_copy").notNull().default("[]"),
  shopDineCopy: text("shop_dine_copy").notNull().default("[]"),
  // Real-estate intro paragraphs (JSON array of strings)
  realEstateCopy: text("real_estate_copy").notNull().default("[]"),
  // Lifestyle / family copy (JSON array of strings)
  lifeCopy: text("life_copy").notNull().default("[]"),
  // Quadrant: city-centre | west | south | southeast | north | northwest | northeast | east | surrounding
  quadrant: text("quadrant").notNull().default("city-centre"),
  // Display zone for grouping on /neighbourhoods (e.g. "City Centre & Inner-City",
  // "Northwest", "Southwest Estates", "Southeast Lakes", "Surrounding Towns").
  // Public /neighbourhoods page groups by this label.
  zone: text("zone").notNull().default("City Centre & Inner-City"),
  // Border streets {north, south, east, west}
  borders: text("borders").notNull().default("{}"),
  // Schools list — JSON array of {name, level, area, url}
  schools: text("schools").notNull().default("[]"),
  // Condo & townhome buildings in the community — JSON array of
  // {name, address?}. Buildings that also exist in condo_buildings are
  // matched by name at the API layer and rendered as links to their pages.
  condoBuildingsList: text("condo_buildings_list").notNull().default("[]"),
  heroImage: text("hero_image").notNull(),
  // Photo attribution for CC-licensed heroes — JSON {author, authorUrl,
  // license, licenseUrl, sourceUrl}, or "" for owned/stock images.
  heroCredit: text("hero_credit").notNull().default(""),
  gallery: text("gallery").notNull().default("[]"),
  centerLat: real("center_lat").notNull(),
  centerLng: real("center_lng").notNull(),
  avgPrice: integer("avg_price").notNull(),
  activeCount: integer("active_count").notNull().default(0),
  // Sort order in lists
  sortOrder: integer("sort_order").notNull().default(0),
});

// ---- Condo Buildings ------------------------------------------------------
export const condoBuildings = sqliteTable("condo_buildings", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  tagline: text("tagline").notNull(),
  // Editorial paragraphs (JSON arrays). The first three describe the
  // building itself; the rest describe the immediate neighbourhood. Each
  // field renders as its own H3 section on the public condo page.
  intro: text("intro").notNull().default("[]"),
  residencesCopy: text("residences_copy").notNull().default("[]"),
  architecturalCopy: text("architectural_copy").notNull().default("[]"),
  locationCopy: text("location_copy").notNull().default("[]"),
  diningCopy: text("dining_copy").notNull().default("[]"),
  shoppingCopy: text("shopping_copy").notNull().default("[]"),
  communityCopy: text("community_copy").notNull().default("[]"),
  schoolsCopy: text("schools_copy").notNull().default("[]"),
  // Amenities list — JSON array of strings
  amenities: text("amenities").notNull().default("[]"),
  // Address fields. `addressAliases` is an optional comma-separated list of
  // additional street numbers at the same building (e.g. The River condo
  // spans 135 + 137 26 Ave SW). Listings at any of those numbers + the same
  // street name are pulled into the building's unit list.
  address: text("address").notNull(),
  addressAliases: text("address_aliases"),
  // Neighbourhood + quadrant for cross-linking + listing filtering
  neighbourhoodSlug: text("neighbourhood_slug").notNull(),
  neighbourhood: text("neighbourhood").notNull(),
  quadrant: text("quadrant").notNull().default("city-centre"),
  // Building stats
  units: integer("units"),
  stories: integer("stories"),
  builtIn: integer("built_in"),
  developer: text("developer"),
  architect: text("architect"),
  // Lat/lng
  lat: real("lat").notNull(),
  lng: real("lng").notNull(),
  heroImage: text("hero_image").notNull(),
  gallery: text("gallery").notNull().default("[]"),
  // Sort + display
  sortOrder: integer("sort_order").notNull().default(0),
  featured: integer("featured", { mode: "boolean" }).notNull().default(false),
});

export type CondoBuilding = typeof condoBuildings.$inferSelect;
export type InsertCondoBuilding = typeof condoBuildings.$inferInsert;

// ---- Lead Alerts ---------------------------------------------------------
// Each alert ties a lead to a filter set (same JSON shape as savedSearches.filters)
// and a delivery frequency. The hourly cron picks up due alerts and emails the
// matched listings to the lead's email + Spencer.
export const leadAlerts = sqliteTable("lead_alerts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  leadId: integer("lead_id").notNull(),
  label: text("label").notNull(),
  filters: text("filters").notNull().default("{}"),
  // instant | daily | weekly | monthly
  frequency: text("frequency").notNull().default("daily"),
  // True only when frequency = "instant" — when true, every new matching
  // listing fires an immediate email rather than waiting for the cron.
  instant: integer("instant", { mode: "boolean" }).notNull().default(false),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  lastSentAt: text("last_sent_at"),
  lastMatchCount: integer("last_match_count").notNull().default(0),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type LeadAlert = typeof leadAlerts.$inferSelect;
export type InsertLeadAlert = typeof leadAlerts.$inferInsert;

// ---- MLS Price History --------------------------------------------------
// Append-only log: each row records a price change observed during a sync
// (or status change like Sold/Pending). Used to compute market snapshots
// (price reductions, recent sales) without losing history when listings
// re-update.
export const mlsPriceHistory = sqliteTable("mls_price_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  listingId: text("listing_id").notNull(),
  oldPrice: integer("old_price"),
  newPrice: integer("new_price"),
  oldStatus: text("old_status"),
  newStatus: text("new_status"),
  changedAt: text("changed_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type MlsPriceHistory = typeof mlsPriceHistory.$inferSelect;
export type InsertMlsPriceHistory = typeof mlsPriceHistory.$inferInsert;

// ---- MLS history (sold and off-market listings) ---------------------------
// Every listing the feed reports as no longer active: Sold (S), Expired (X),
// Withdrawn (W), Terminated (T). The active sync only ever asks for
// StandardStatus A, so without this table a sale is just a listing that
// vanished. Sales with prices are what a market report is made of; the
// off-market rows are what make month-end inventory reconstructible — a
// listing was on the market in a given month if it was listed by the end of
// that month and had not yet left it.
export const mlsHistory = sqliteTable("mls_history", {
  id: text("id").primaryKey(), // Pillar 9 ListingId
  status: text("status").notNull(), // S | X | W | T
  listPrice: integer("list_price"),
  closePrice: integer("close_price"), // sales only
  closeDate: text("close_date"), // YYYY-MM-DD, sales only
  listDate: text("list_date"), // ListingContractDate, YYYY-MM-DD
  // The day the listing left the market: closeDate for a sale, the status
  // change for everything else. Drives inventory reconstruction.
  offMarketDate: text("off_market_date"),
  daysOnMarket: integer("days_on_market"),
  propertyType: text("property_type"),
  propertySubType: text("property_sub_type"),
  city: text("city"),
  postalCode: text("postal_code"),
  subdivision: text("subdivision"),
  district: text("district"),
  fullAddress: text("full_address"),
  lat: real("lat"),
  lng: real("lng"),
  beds: integer("beds"),
  baths: real("baths"),
  sqft: integer("sqft"),
  yearBuilt: integer("year_built"),
  // What custom market reports filter on (triple garage, walkout, …). Same
  // column names and raw RETS strings as mls_listings, so one WHERE clause
  // reads both tables.
  lotSqft: integer("lot_sqft"),
  garageSpaces: integer("garage_spaces"),
  parkingFeatures: text("parking_features"),
  basement: text("basement"),
  basementDevelopment: text("basement_development"),
  lotFeatures: text("lot_features"),
  architecturalStyle: text("architectural_style"),
  suite: text("suite"),
  statusChangedAt: text("status_changed_at"),
  modifiedAt: text("modified_at"),
  syncedAt: text("synced_at").notNull(),
});

export type MlsHistory = typeof mlsHistory.$inferSelect;
export type InsertMlsHistory = typeof mlsHistory.$inferInsert;

// ---- User integrations (OAuth tokens for Google, etc.) ------------------
export const userIntegrations = sqliteTable("user_integrations", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  provider: text("provider").notNull(), // 'google' | 'buffer'
  accountEmail: text("account_email"),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token"),
  expiresAt: text("expires_at"),
  scope: text("scope"),
  // Provider-specific JSON blob (e.g. selected calendar ID for Google,
  // profile IDs for Buffer)
  metadata: text("metadata").notNull().default("{}"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type UserIntegration = typeof userIntegrations.$inferSelect;
export type InsertUserIntegration = typeof userIntegrations.$inferInsert;

// Add a column to tours so we can track the Google Calendar event id and
// keep two-way sync going. Stored as a string because Google IDs aren't ints.
// (The actual ALTER TABLE happens in storage.ts's migration block.)

export type Neighbourhood = typeof neighbourhoods.$inferSelect;
export type InsertNeighbourhood = typeof neighbourhoods.$inferInsert;

// ---- Testimonials ---------------------------------------------------------
export const testimonials = sqliteTable("testimonials", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  authorName: text("author_name").notNull(),
  authorRole: text("author_role").notNull(), // "Mount Royal Sellers", "Aspen Woods Buyer"
  rating: integer("rating").notNull().default(5),
  body: text("body").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
});

export type Testimonial = typeof testimonials.$inferSelect;
export type InsertTestimonial = typeof testimonials.$inferInsert;

// ---- POI cache (Overpass API) ---------------------------------------------
export const poisCache = sqliteTable("pois_cache", {
  // Composite key: "<lat>:<lng>:<radius>" rounded
  id: text("id").primaryKey(),
  lat: real("lat").notNull(),
  lng: real("lng").notNull(),
  radius: integer("radius").notNull().default(1000),
  payload: text("payload").notNull(), // JSON {schools, restaurants, parks, transit}
  fetchedAt: text("fetched_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type PoiCacheRow = typeof poisCache.$inferSelect;
export type InsertPoiCache = typeof poisCache.$inferInsert;

// ---- Saved searches (buyer-side) ------------------------------------------
// Unified table: both Spencer's personal searches (leadId = null, emails go
// to SPENCER_NOTIFY_EMAIL or his account) and lead-attached searches (leadId
// set, emails go to lead.email) live here.
export const savedSearches = sqliteTable("saved_searches", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  // Optional lead linkage. If set, emails address the lead; lastSentAt drives
  // cadence. If null, the search is the agent's personal browsing search.
  leadId: integer("lead_id"),
  // Optional consumer-portal owner. Set when a row was created through
  // /api/account/searches (vs. admin-side creation). Lets us scope CRUD to
  // the signed-in portal user without exposing the admin search list.
  accountUserId: integer("account_user_id"),
  // Optional CRM contact owner (crm_contacts.fub_id). Set when Spencer sets up
  // a property alert from a contact in the CRM or inbox; emails go to the
  // contact's current address (server/contact-alerts.ts).
  contactFubId: text("contact_fub_id"),
  // Optional override for the email recipient. If null and leadId is set, we
  // use lead.email. If null and leadId is null, we fall back to SPENCER_NOTIFY_EMAIL.
  emailRecipient: text("email_recipient"),
  name: text("name").notNull(),
  filters: text("filters").notNull().default("{}"), // JSON: {minPrice, maxPrice, beds, neighbourhood, ...}
  emailAlerts: integer("email_alerts", { mode: "boolean" }).notNull().default(true),
  // 'listings' = digest of new matches + price reductions; 'snapshot' = stats only
  alertType: text("alert_type").notNull().default("listings"),
  // instant | daily | weekly | monthly
  frequency: text("frequency").notNull().default("daily"),
  // True only when frequency = 'instant' (cron treats specially)
  instant: integer("instant", { mode: "boolean" }).notNull().default(false),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  lastSentAt: text("last_sent_at"),
  lastMatchCount: integer("last_match_count").notNull().default(0),
  lastRunAt: text("last_run_at"),
  matchCount: integer("match_count").notNull().default(0),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const insertSavedSearchSchema = createInsertSchema(savedSearches).omit({
  id: true,
  createdAt: true,
  lastRunAt: true,
  matchCount: true,
});

export type SavedSearch = typeof savedSearches.$inferSelect;
export type InsertSavedSearch = z.infer<typeof insertSavedSearchSchema>;

// ---- Social posts (Marketing) ---------------------------------------------
export const socialPosts = sqliteTable("social_posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  listingId: text("listing_id"), // optional — when post is tied to a specific listing
  caption: text("caption").notNull(), // master/default caption (used when a platform variant is empty)
  imageUrl: text("image_url"), // master/default image
  mediaUrls: text("media_urls").notNull().default("[]"), // JSON array of images, in order: more than one = an Instagram carousel
  linkUrl: text("link_url"), // master/default link (Facebook + X support clickable links; GBP CTA URL)
  channels: text("channels").notNull().default("[]"), // JSON array: ["instagram","facebook","x","linkedin","gbp","youtube"]
  variants: text("variants").notNull().default("{}"), // JSON map: {[platform]: {caption?, imageUrl?, linkUrl?, scheduledFor?}}
  scheduledFor: text("scheduled_for"), // null = post immediately (master schedule)
  status: text("status").notNull().default("draft"), // draft | scheduled | posted | failed
  postedAt: text("posted_at"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const insertSocialPostSchema = createInsertSchema(socialPosts).omit({
  id: true,
  createdAt: true,
  postedAt: true,
});

export type SocialPost = typeof socialPosts.$inferSelect;
export type InsertSocialPost = z.infer<typeof insertSocialPostSchema>;

// ===========================================================================
// ---- CONSUMER PORTAL (/account/*) -----------------------------------------
// ===========================================================================
// Separate identity from the admin `users` table. Each portal user is mirrored
// to a `leads` row on signup so Spencer manages them through the existing
// admin CRM workflow alongside leads from contact forms / listing inquiries.

// account_users — credentials for portal users. Each row maps to one lead.
export const accountUsers = sqliteTable("account_users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  leadId: integer("lead_id").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  googleSub: text("google_sub"),
  name: text("name"),
  phone: text("phone"),
  lastLoginAt: text("last_login_at"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type AccountUser = typeof accountUsers.$inferSelect;
export type InsertAccountUser = typeof accountUsers.$inferInsert;

// account_sessions — cookie sessions. `id` is the random hex value stored
// in the user's cookie.
export const accountSessions = sqliteTable("account_sessions", {
  id: text("id").primaryKey(),
  accountUserId: integer("account_user_id").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type AccountSession = typeof accountSessions.$inferSelect;
export type InsertAccountSession = typeof accountSessions.$inferInsert;

// admin_sessions — express-session storage for the back-office login.
//
// Previously express-session ran on its default in-memory store and the
// bearer tokens below lived in a plain Map, so every deploy silently signed
// the admin out mid-edit. Both now live in SQLite on the Fly volume, which
// is the only reason a restart no longer costs a session.
export const adminSessions = sqliteTable("admin_sessions", {
  sid: text("sid").primaryKey(),
  data: text("data").notNull(),
  expiresAt: text("expires_at").notNull(),
});

export type AdminSession = typeof adminSessions.$inferSelect;

// admin_tokens — bearer tokens issued at sign-in, for clients that cannot
// rely on the session cookie (the app is served cross-origin in places).
export const adminTokens = sqliteTable("admin_tokens", {
  token: text("token").primaryKey(),
  userId: integer("user_id").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type AdminToken = typeof adminTokens.$inferSelect;

// app_secrets — server-generated secrets that must outlive a restart.
// Only used when the matching env var is absent: a secret set through
// `fly secrets` always wins, and is the better place for it.
export const appSecrets = sqliteTable("app_secrets", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// account_magic_tokens — one-time login links emailed to the user.
export const accountMagicTokens = sqliteTable("account_magic_tokens", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  expiresAt: text("expires_at").notNull(),
  consumedAt: text("consumed_at"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type AccountMagicToken = typeof accountMagicTokens.$inferSelect;
export type InsertAccountMagicToken = typeof accountMagicTokens.$inferInsert;

// account_favorites — MLS listings the user has favorited.
export const accountFavorites = sqliteTable("account_favorites", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountUserId: integer("account_user_id").notNull(),
  mlsId: text("mls_id").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type AccountFavorite = typeof accountFavorites.$inferSelect;
export type InsertAccountFavorite = typeof accountFavorites.$inferInsert;

// account_property_notes — private notes per (user, listing). Upserted.
export const accountPropertyNotes = sqliteTable("account_property_notes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountUserId: integer("account_user_id").notNull(),
  mlsId: text("mls_id").notNull(),
  note: text("note").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type AccountPropertyNote = typeof accountPropertyNotes.$inferSelect;
export type InsertAccountPropertyNote = typeof accountPropertyNotes.$inferInsert;

// account_market_report_subs — recurring market digest subscriptions.
// neighbourhoodSlug null → digest spans all of the user's saved searches.
export const accountMarketReportSubs = sqliteTable("account_market_report_subs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountUserId: integer("account_user_id").notNull(),
  neighbourhoodSlug: text("neighbourhood_slug"),
  frequency: text("frequency").notNull().default("weekly"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  lastSentAt: text("last_sent_at"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type AccountMarketReportSub = typeof accountMarketReportSubs.$inferSelect;
export type InsertAccountMarketReportSub = typeof accountMarketReportSubs.$inferInsert;

// ---- CMS pages (home page builder) ----------------------------------------
// One row per editable page. `blocks` is the ordered JSON array of section
// blocks defined in shared/home-content.ts; the SEO columns feed both the
// server-side <head> injection (server/seo-inject.ts) and the client's
// SeoHead. Only "home" exists today — the shape is page-generic on purpose
// so /about, /contact etc. can move into the CMS without a migration.
export const pages = sqliteTable("pages", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull().default(""),
  seoTitle: text("seo_title").notNull().default(""),
  seoDescription: text("seo_description").notNull().default(""),
  seoKeywords: text("seo_keywords").notNull().default(""),
  ogImage: text("og_image").notNull().default(""),
  canonical: text("canonical").notNull().default(""),
  noindex: integer("noindex", { mode: "boolean" }).notNull().default(false),
  blocks: text("blocks").notNull().default("[]"),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedBy: text("updated_by"),
});

export type PageRow = typeof pages.$inferSelect;
export type InsertPageRow = typeof pages.$inferInsert;

// page_revisions — a snapshot is written before every save so an edit can be
// rolled back from /admin/home. Pruned to the most recent 30 per page.
export const pageRevisions = sqliteTable("page_revisions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  pageSlug: text("page_slug").notNull(),
  // JSON {seo, blocks} — the full page as it was before the save.
  snapshot: text("snapshot").notNull(),
  label: text("label"),
  createdBy: text("created_by"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type PageRevision = typeof pageRevisions.$inferSelect;
export type InsertPageRevision = typeof pageRevisions.$inferInsert;

// ---- Scheduling / booking (the Calendly-style booker) ---------------------
//
// Four tables drive /book and /admin/scheduling:
//
//   booking_event_types      one row per bookable meeting ("Buyer Consult",
//                            "Listing Appointment", …). The public link is
//                            /book/<slug>.
//   booking_availability     recurring weekly windows. A row with a null
//                            event_type_id belongs to the default schedule,
//                            which every event type falls back to; rows with
//                            an id override the default for that type only.
//   booking_date_overrides   one-off exceptions — a blocked holiday, or a
//                            single day with different hours.
//   bookings                 the booked meetings themselves.
//
// All instants are stored as UTC ISO strings. Wall-clock availability is
// stored as minutes-from-midnight in the event type's timezone, so a window
// stays at "9:00 AM local" across a DST change.

export const bookingEventTypes = sqliteTable("booking_event_types", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull().default(1),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  durationMinutes: integer("duration_minutes").notNull().default(30),
  // 'phone' | 'video' | 'in_person' | 'custom'
  locationType: text("location_type").notNull().default("phone"),
  // Phone: left blank (we call the number on the booking). Video: the meeting
  // URL. In person: the address. Custom: free text shown to the invitee.
  locationDetail: text("location_detail"),
  color: text("color").notNull().default("#23412d"),
  // Padding held around the meeting so back-to-backs never happen.
  bufferBeforeMinutes: integer("buffer_before_minutes").notNull().default(0),
  bufferAfterMinutes: integer("buffer_after_minutes").notNull().default(15),
  // How far ahead a slot must be to still be offered.
  minimumNoticeMinutes: integer("minimum_notice_minutes").notNull().default(240),
  // How far into the future the booking page opens up.
  advanceDays: integer("advance_days").notNull().default(60),
  // Spacing between candidate start times (15 = :00/:15/:30/:45).
  slotIntervalMinutes: integer("slot_interval_minutes").notNull().default(30),
  // Null = unlimited.
  maxPerDay: integer("max_per_day"),
  timezone: text("timezone").notNull().default("America/Edmonton"),
  requirePhone: integer("require_phone", { mode: "boolean" }).notNull().default(true),
  // One optional extra question asked on the booking form.
  customQuestion: text("custom_question"),
  confirmationMessage: text("confirmation_message"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type BookingEventType = typeof bookingEventTypes.$inferSelect;
export type InsertBookingEventType = typeof bookingEventTypes.$inferInsert;

export const bookingAvailability = sqliteTable("booking_availability", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Null = part of the default schedule shared by every event type.
  eventTypeId: integer("event_type_id"),
  dayOfWeek: integer("day_of_week").notNull(), // 0 = Sunday … 6 = Saturday
  startMinute: integer("start_minute").notNull(), // minutes from local midnight
  endMinute: integer("end_minute").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type BookingAvailability = typeof bookingAvailability.$inferSelect;
export type InsertBookingAvailability = typeof bookingAvailability.$inferInsert;

export const bookingDateOverrides = sqliteTable("booking_date_overrides", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull().unique(), // YYYY-MM-DD, local to the event type tz
  // true = the whole day is closed. false = the day uses the custom window
  // below instead of its usual weekly hours.
  unavailable: integer("unavailable", { mode: "boolean" }).notNull().default(true),
  startMinute: integer("start_minute"),
  endMinute: integer("end_minute"),
  note: text("note"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type BookingDateOverride = typeof bookingDateOverrides.$inferSelect;
export type InsertBookingDateOverride = typeof bookingDateOverrides.$inferInsert;

export const bookings = sqliteTable("bookings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Unguessable public handle — the invitee's manage/cancel link key.
  uid: text("uid").notNull().unique(),
  eventTypeId: integer("event_type_id").notNull(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  phone: text("phone"),
  notes: text("notes"),
  // Answer to the event type's custom question, if it asked one.
  answer: text("answer"),
  startsAt: text("starts_at").notNull(), // UTC ISO
  endsAt: text("ends_at").notNull(), // UTC ISO
  // IANA zone the invitee booked in, so reminders read back in their time.
  timezone: text("timezone").notNull().default("America/Edmonton"),
  // 'confirmed' | 'cancelled' | 'completed' | 'no_show'
  status: text("status").notNull().default("confirmed"),
  cancelReason: text("cancel_reason"),
  cancelledAt: text("cancelled_at"),
  cancelledBy: text("cancelled_by"), // 'invitee' | 'agent'
  googleEventId: text("google_event_id"),
  leadId: integer("lead_id"),
  // Optional MLS/listing context when booked from a property page.
  listingId: text("listing_id"),
  source: text("source").notNull().default("booking_page"),
  // Text reminder before the meeting (server/showing-reminders.ts). Off when
  // the agent booked it with "notify" unticked.
  notifyInvitee: integer("notify_invitee", { mode: "boolean" }).notNull().default(true),
  reminderSentAt: text("reminder_sent_at"),
  reminderError: text("reminder_error"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type Booking = typeof bookings.$inferSelect;
export type InsertBooking = typeof bookings.$inferInsert;

// Payload the public booking form posts.
export const createBookingSchema = z.object({
  name: z.string().min(2, "Please share your name"),
  email: z.string().email("Please share a valid email"),
  phone: z.string().optional(),
  notes: z.string().max(2000).optional(),
  answer: z.string().max(2000).optional(),
  // UTC ISO start. The server recomputes the end from the event duration and
  // re-validates the slot, so a tampered payload can't book outside hours.
  startsAt: z.string().min(1),
  timezone: z.string().optional(),
  listingId: z.string().optional(),
});
export type CreateBookingInput = z.infer<typeof createBookingSchema>;

export const LOCATION_TYPES = ["phone", "video", "in_person", "custom"] as const;
export const BOOKING_STATUSES = ["confirmed", "cancelled", "completed", "no_show"] as const;

// ---- CRM ----------------------------------------------------------------------
//
// Began as a local mirror of the Follow Up Boss account. FUB has been
// cancelled: what was imported stays here as the app's own CRM, and nothing
// syncs from it any more. Column names keep their fub_ prefixes.
//
// Every table keeps the untouched API payload in `raw` alongside the columns
// worth querying. That is deliberate: this was built without access to the FUB
// reference (the build environment blocks it), so the normalized columns are a
// best mapping rather than a verified one. Keeping `raw` means a column that
// mapped to the wrong field name can be re-derived later from data already
// synced, instead of needing a full re-pull.
//
// `fubId` is FUB's own id and is what upserts match on; the local integer id
// is never exposed to the API.

export const crmContacts = sqliteTable("crm_contacts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fubId: text("fub_id").notNull().unique(),
  name: text("name"),
  firstName: text("first_name"),
  lastName: text("last_name"),
  email: text("email"),
  phone: text("phone"),
  stage: text("stage"),
  source: text("source"),
  assignedTo: text("assigned_to"),
  tags: text("tags").notNull().default("[]"), // JSON array
  // FUB's own timestamps, kept as ISO strings for range queries.
  fubCreatedAt: text("fub_created_at"),
  fubUpdatedAt: text("fub_updated_at"),
  lastActivityAt: text("last_activity_at"),
  raw: text("raw").notNull().default("{}"),
  syncedAt: text("synced_at").notNull(),
});
export type CrmContact = typeof crmContacts.$inferSelect;
export type InsertCrmContact = typeof crmContacts.$inferInsert;

export const crmPipelines = sqliteTable("crm_pipelines", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fubId: text("fub_id").notNull().unique(),
  name: text("name"),
  raw: text("raw").notNull().default("{}"),
  syncedAt: text("synced_at").notNull(),
});
export type CrmPipeline = typeof crmPipelines.$inferSelect;

export const crmStages = sqliteTable("crm_stages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fubId: text("fub_id").notNull().unique(),
  pipelineFubId: text("pipeline_fub_id"),
  name: text("name"),
  sortOrder: integer("sort_order").notNull().default(0),
  raw: text("raw").notNull().default("{}"),
  syncedAt: text("synced_at").notNull(),
});
export type CrmStage = typeof crmStages.$inferSelect;

export const crmDeals = sqliteTable("crm_deals", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fubId: text("fub_id").notNull().unique(),
  name: text("name"),
  // Stored in dollars. FUB may express this as a number or a string; the
  // mapper coerces, and `raw` keeps whatever actually arrived.
  value: real("value"),
  stageFubId: text("stage_fub_id"),
  stageName: text("stage_name"),
  pipelineFubId: text("pipeline_fub_id"),
  status: text("status"),
  contactFubId: text("contact_fub_id"),
  closedDate: text("closed_date"),
  fubCreatedAt: text("fub_created_at"),
  fubUpdatedAt: text("fub_updated_at"),
  raw: text("raw").notNull().default("{}"),
  syncedAt: text("synced_at").notNull(),
});
export type CrmDeal = typeof crmDeals.$inferSelect;

/**
 * Everything that happened, in one timeline: FUB events, calls, texts,
 * appointments and tasks. One table rather than five because the admin always
 * renders them interleaved by time, and `kind` keeps them separable.
 */
export const crmActivities = sqliteTable("crm_activities", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Namespaced as "<kind>:<fubId>" — FUB ids are only unique per resource.
  uid: text("uid").notNull().unique(),
  // 'event' | 'call' | 'text' | 'task' | 'appointment'
  kind: text("kind").notNull(),
  fubId: text("fub_id"),
  contactFubId: text("contact_fub_id"),
  title: text("title"),
  body: text("body"),
  // Calls: inbound/outbound. Texts: same. Null elsewhere.
  direction: text("direction"),
  outcome: text("outcome"),
  durationSeconds: integer("duration_seconds"),
  occurredAt: text("occurred_at"),
  // Tasks/appointments only.
  dueAt: text("due_at"),
  completed: integer("completed", { mode: "boolean" }).notNull().default(false),
  assignedTo: text("assigned_to"),
  raw: text("raw").notNull().default("{}"),
  syncedAt: text("synced_at").notNull(),
});
export type CrmActivity = typeof crmActivities.$inferSelect;
export type InsertCrmActivity = typeof crmActivities.$inferInsert;

/**
 * One row per resource per sync attempt — the audit trail behind the admin's
 * status panel, and where a mapping problem becomes visible: `nullRates`
 * records how often each normalized column came out empty, so a column that
 * silently mapped to a field name FUB doesn't use shows up as 100%.
 */
export const crmSyncRuns = sqliteTable("crm_sync_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  resource: text("resource").notNull(),
  // 'ok' | 'partial' | 'error' | 'skipped'
  status: text("status").notNull(),
  fetched: integer("fetched").notNull().default(0),
  inserted: integer("inserted").notNull().default(0),
  updated: integer("updated").notNull().default(0),
  pages: integer("pages").notNull().default(0),
  httpStatus: integer("http_status"),
  error: text("error"),
  // True when a safety cutoff stopped paging with more still available.
  truncated: integer("truncated", { mode: "boolean" }).notNull().default(false),
  // JSON {field: fractionNull} for the mapping-health warning.
  nullRates: text("null_rates").notNull().default("{}"),
  // High-water mark handed to the next incremental run.
  cursor: text("cursor"),
  startedAt: text("started_at").notNull(),
  finishedAt: text("finished_at"),
  durationMs: integer("duration_ms"),
  // 'cron' | 'manual'
  trigger: text("trigger").notNull().default("cron"),
});
export type CrmSyncRun = typeof crmSyncRuns.$inferSelect;
export type InsertCrmSyncRun = typeof crmSyncRuns.$inferInsert;

export const CRM_RESOURCES = [
  "people",
  "pipelines",
  "stages",
  "deals",
  "events",
  "calls",
  "textMessages",
  "tasks",
  "appointments",
] as const;
export type CrmResource = (typeof CRM_RESOURCES)[number];

// ---- Deals & e-signature ---------------------------------------------------
//
// The transaction file: one deal per property transaction, holding the PDFs
// that need signing (exported from CREA WEBForms), who signs them, where the
// signature boxes go, and the evidence of what happened.
//
//   deals            the transaction: an address, a buyer/seller side, a
//                    lead and a listing it hangs off.
//   deal_documents   one PDF each. `storage_key` is the untouched original,
//                    `signed_key` the final stamped copy with the completion
//                    certificate appended. Both are hashed (SHA-256) so a
//                    copy can later be checked against what was signed.
//   deal_signers     the people asked to sign one document. `token` is the
//                    only credential in their signing link (256 bits).
//   deal_fields      the boxes placed on the pages: signature, initials,
//                    date, text, checkbox. Positions are fractions of the
//                    page width/height so they survive any render scale.
//   deal_events      the audit trail: sent, viewed, consented, signed,
//                    declined, voided, completed — with IP and user agent.
//
// Files live under DOCUMENTS_ROOT (server/documents-store.ts), which is NOT
// under the public /uploads static root: every download goes through an
// authenticated or token-checked route.

export const deals = sqliteTable("deals", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  address: text("address"),
  // 'purchase' | 'listing' | 'lease' | 'other'
  kind: text("kind").notNull().default("purchase"),
  // 'active' | 'closed' | 'archived'
  status: text("status").notNull().default("active"),
  leadId: integer("lead_id"),
  listingId: text("listing_id"),
  mlsNumber: text("mls_number"),
  notes: text("notes"),
  // The Follow Up Boss person and deal this transaction belongs to (fub ids,
  // as strings — see crm_contacts / crm_deals). Optional; set from the deal
  // page. When set, a completed signing posts a note on the FUB person.
  crmContactFubId: text("crm_contact_fub_id"),
  crmDealFubId: text("crm_deal_fub_id"),
  // The other buyers or sellers on the deal (co-buyer, spouse…), as a JSON
  // array of crm_contacts fub ids in party order. Forms fill buyer 2, 3…
  // from these after the main contact.
  coContactFubIds: text("co_contact_fub_ids"),
  // Short unguessable id in the deal's inbound address
  // (<mailbox>+deal-<token>@<domain>): forms emailed there from WEBForms are
  // imported as draft documents by server/deal-inbox.ts.
  inboxToken: text("inbox_token"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});
export type Deal = typeof deals.$inferSelect;
export type InsertDeal = typeof deals.$inferInsert;

// An envelope: several of a deal's documents sent for signature together.
// Each person gets one email and one signing session for all of them, and
// one email with every signed copy at the end. Each document still keeps its
// own signers, fields, signing order, signed PDF and audit certificate, so
// every document stands on its own as a signed record.
export const dealEnvelopes = sqliteTable("deal_envelopes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dealId: integer("deal_id").notNull(),
  title: text("title").notNull(),
  message: text("message"),
  // 'sent' | 'completed' | 'declined' | 'voided'
  status: text("status").notNull().default("sent"),
  sentAt: text("sent_at"),
  completedAt: text("completed_at"),
  voidedAt: text("voided_at"),
  voidReason: text("void_reason"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});
export type DealEnvelope = typeof dealEnvelopes.$inferSelect;

// One row per person in an envelope, matched to their signer row on each
// document by email. Their token opens the whole envelope.
export const dealEnvelopeRecipients = sqliteTable("deal_envelope_recipients", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  envelopeId: integer("envelope_id").notNull(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  token: text("token").notNull().unique(),
  // 'pending' | 'sent' | 'viewed' | 'signed' | 'declined'
  status: text("status").notNull().default("pending"),
  consentAt: text("consent_at"),
  lastEmailAt: text("last_email_at"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});
export type DealEnvelopeRecipient = typeof dealEnvelopeRecipients.$inferSelect;

export const dealDocuments = sqliteTable("deal_documents", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dealId: integer("deal_id").notNull(),
  title: text("title").notNull(),
  originalFilename: text("original_filename"),
  // 'upload' | 'email' | 'template' — how the PDF arrived.
  source: text("source").notNull().default("upload"),
  // Set when the PDF was produced from a form template (form_templates):
  // which one, and the values printed into it (JSON Record<string,string>),
  // so the next form on the deal can start from the same answers.
  formTemplateId: integer("form_template_id"),
  formValues: text("form_values"),
  // 'draft' | 'sent' | 'completed' | 'declined' | 'voided'
  status: text("status").notNull().default("draft"),
  storageKey: text("storage_key").notNull(),
  originalSha256: text("original_sha256").notNull(),
  originalBytes: integer("original_bytes").notNull(),
  signedKey: text("signed_key"),
  signedSha256: text("signed_sha256"),
  signedBytes: integer("signed_bytes"),
  pageCount: integer("page_count").notNull(),
  // JSON [{w,h}] in PDF points per page, so field fractions map to points.
  pageSizes: text("page_sizes").notNull(),
  // 'parallel' — everyone is emailed at once. 'sequential' — one at a time,
  // in signer order, each notified when the previous one signs.
  signingOrder: text("signing_order").notNull().default("parallel"),
  // Set when the document was sent as part of an envelope (deal_envelopes):
  // its signers are emailed, sign, and receive their copy through it.
  envelopeId: integer("envelope_id"),
  message: text("message"),
  sentAt: text("sent_at"),
  completedAt: text("completed_at"),
  voidedAt: text("voided_at"),
  voidReason: text("void_reason"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});
export type DealDocument = typeof dealDocuments.$inferSelect;
export type InsertDealDocument = typeof dealDocuments.$inferInsert;

export const dealSigners = sqliteTable("deal_signers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  documentId: integer("document_id").notNull(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  // 'buyer' | 'seller' | 'agent' | 'witness' | 'other'
  role: text("role").notNull().default("buyer"),
  orderIndex: integer("order_index").notNull().default(0),
  token: text("token").notNull().unique(),
  // 'pending' | 'sent' | 'viewed' | 'signed' | 'declined'
  status: text("status").notNull().default("pending"),
  consentAt: text("consent_at"),
  signedAt: text("signed_at"),
  declinedAt: text("declined_at"),
  declineReason: text("decline_reason"),
  // 'drawn' | 'typed'
  signatureKind: text("signature_kind"),
  signatureKey: text("signature_key"),
  initialsKey: text("initials_key"),
  ip: text("ip"),
  userAgent: text("user_agent"),
  lastEmailAt: text("last_email_at"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});
export type DealSigner = typeof dealSigners.$inferSelect;
export type InsertDealSigner = typeof dealSigners.$inferInsert;

export const dealFields = sqliteTable("deal_fields", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  documentId: integer("document_id").notNull(),
  signerId: integer("signer_id").notNull(),
  // 'signature' | 'initials' | 'date' | 'time' | 'text' | 'checkbox'.
  // date and time are automatic: filled by the server with the moment the
  // signer signed, never typed.
  type: text("type").notNull(),
  page: integer("page").notNull(), // 1-based
  x: real("x").notNull(), // fraction of page width, from the left
  y: real("y").notNull(), // fraction of page height, from the top
  w: real("w").notNull(),
  h: real("h").notNull(),
  required: integer("required", { mode: "boolean" }).notNull().default(true),
  label: text("label"),
  // For automatic date/time boxes: which DATE_FORMATS / TIME_FORMATS id
  // (shared/esign-format.ts). Null = the default for the type.
  format: text("format"),
  value: text("value"),
  filledAt: text("filled_at"),
});
export type DealField = typeof dealFields.$inferSelect;
export type InsertDealField = typeof dealFields.$inferInsert;

export const dealEvents = sqliteTable("deal_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  documentId: integer("document_id").notNull(),
  signerId: integer("signer_id"),
  type: text("type").notNull(),
  detail: text("detail"),
  ip: text("ip"),
  userAgent: text("user_agent"),
  at: text("at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});
export type DealEvent = typeof dealEvents.$inferSelect;
export type InsertDealEvent = typeof dealEvents.$inferInsert;

export const DEAL_KINDS = ["purchase", "listing", "lease", "other"] as const;
export const DEAL_STATUSES = ["active", "closed", "archived"] as const;
export const SIGNER_ROLES = ["buyer", "seller", "agent", "witness", "other"] as const;
export const FIELD_TYPES = ["signature", "initials", "date", "time", "text", "checkbox"] as const;
export const SIGNING_ORDERS = ["parallel", "sequential"] as const;

export const createDealSchema = z.object({
  title: z.string().trim().min(1, "Give the deal a name").max(200),
  address: z.string().trim().max(300).optional(),
  kind: z.enum(DEAL_KINDS).optional(),
  status: z.enum(DEAL_STATUSES).optional(),
  leadId: z.number().int().positive().nullable().optional(),
  listingId: z.string().trim().max(64).nullable().optional(),
  mlsNumber: z.string().trim().max(32).nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
  crmContactFubId: z.string().trim().max(32).nullable().optional(),
  crmDealFubId: z.string().trim().max(32).nullable().optional(),
  coContactFubIds: z.array(z.string().trim().min(1).max(32)).max(3).optional(),
});
export type CreateDealInput = z.infer<typeof createDealSchema>;

export const signerInputSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1, "Signer needs a name").max(120),
  email: z.string().trim().email("Signer needs a valid email").max(200),
  role: z.enum(SIGNER_ROLES).optional(),
});
export type SignerInput = z.infer<typeof signerInputSchema>;

// signerId 0 = a box the agent fills in before sending ("Me"). Only text and
// checkbox boxes can be agent-filled; the value is printed as typed.
export const AGENT_SIGNER_ID = 0;

export const fieldInputSchema = z.object({
  id: z.number().int().positive().optional(),
  signerId: z.number().int().min(0),
  type: z.enum(FIELD_TYPES),
  page: z.number().int().min(1),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0.005).max(1),
  h: z.number().min(0.005).max(1),
  required: z.boolean().optional(),
  label: z.string().trim().max(80).nullable().optional(),
  format: z.string().trim().max(20).nullable().optional(),
  value: z.string().max(2000).nullable().optional(),
});
export type FieldInput = z.infer<typeof fieldInputSchema>;

// A saved box layout, so the second Residential Purchase Contract takes one
// click instead of twenty. Boxes are keyed by signer *slot* (role + index:
// the first buyer, the second buyer, the first seller) rather than by a
// person, and stored as fractions like deal_fields.
export const dealFieldTemplates = sqliteTable("deal_field_templates", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  pageCount: integer("page_count").notNull(),
  pageSizes: text("page_sizes").notNull(), // JSON [{w,h}]
  fields: text("fields").notNull(), // JSON TemplateField[]
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});
export type DealFieldTemplate = typeof dealFieldTemplates.$inferSelect;

// role "self" = an agent-filled box (signerId 0); its value is not saved,
// since what Spencer types is specific to the deal.
export const templateFieldSchema = z.object({
  role: z.enum([...SIGNER_ROLES, "self"] as const),
  roleIndex: z.number().int().min(0).max(11),
  type: z.enum(FIELD_TYPES),
  page: z.number().int().min(1),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0.005).max(1),
  h: z.number().min(0.005).max(1),
  required: z.boolean(),
  label: z.string().max(80).nullable(),
  format: z.string().max(20).nullable().optional(),
});
export type TemplateField = z.infer<typeof templateFieldSchema>;

// Every email the inbox poller looked at, matched to a deal or not, so a
// message is never imported twice and the deal page can show what arrived.
export const dealInboundMessages = sqliteTable("deal_inbound_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  provider: text("provider").notNull().default("gmail"),
  messageId: text("message_id").notNull().unique(),
  dealId: integer("deal_id"),
  fromAddress: text("from_address"),
  subject: text("subject"),
  receivedAt: text("received_at"),
  // 'imported' | 'unmatched' | 'no_pdf' | 'error'
  status: text("status").notNull(),
  detail: text("detail"),
  documentIds: text("document_ids").notNull().default("[]"), // JSON number[]
  processedAt: text("processed_at").notNull(),
});
export type DealInboundMessage = typeof dealInboundMessages.$inferSelect;

// ---- Form templates ---------------------------------------------------------------
//
// A blank AREA form (PDF) with boxes drawn on it once: fill boxes bound to
// deal data (shared/form-bindings.ts) and sign boxes keyed by signer slot.
// "New document from template" on a deal prints the values into the blank,
// creates the draft with its signers and boxes already in place, and the
// document then goes through the ordinary signing flow.
export const FORM_TEMPLATE_KINDS = ["purchase", "amendment", "listing", "disclosure", "other"] as const;

export const formTemplates = sqliteTable("form_templates", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  // One of FORM_TEMPLATE_KINDS: groups the picker and decides who the
  // default parties are.
  kind: text("kind").notNull().default("other"),
  description: text("description"),
  storageKey: text("storage_key").notNull(), // templates/<id>/blank.pdf under DOCUMENTS_ROOT
  sha256: text("sha256").notNull(),
  bytes: integer("bytes").notNull(),
  pageCount: integer("page_count").notNull(),
  pageSizes: text("page_sizes").notNull(), // JSON [{w,h}]
  fields: text("fields").notNull().default("[]"), // JSON FormTemplateField[]
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});
export type FormTemplate = typeof formTemplates.$inferSelect;

const boxGeometry = {
  key: z.string().min(1).max(40),
  page: z.number().int().min(1),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0.005).max(1),
  h: z.number().min(0.005).max(1),
};

export const formFillFieldSchema = z.object({
  kind: z.literal("fill"),
  ...boxGeometry,
  // The value key: a catalogue key (property.address, buyer.1.name,
  // offer.price…) or custom.<slug> for a box typed on the review screen.
  name: z.string().min(1).max(80),
  label: z.string().max(80).nullable(),
  dataType: z.enum(["text", "multiline", "money", "date", "checkbox"]),
  align: z.enum(["left", "center", "right"]).optional(),
  // Points; null = fit the box.
  fontSize: z.number().min(4).max(24).nullable().optional(),
  // MONEY_FORMATS / DATE_FILL_FORMATS id (shared/form-bindings.ts); null = default.
  format: z.string().max(20).nullable().optional(),
});
export type FormFillField = z.infer<typeof formFillFieldSchema>;

export const formSignFieldSchema = z.object({
  kind: z.literal("sign"),
  ...boxGeometry,
  role: z.enum(SIGNER_ROLES),
  roleIndex: z.number().int().min(0).max(11),
  type: z.enum(FIELD_TYPES),
  required: z.boolean(),
  label: z.string().max(80).nullable(),
  format: z.string().max(20).nullable().optional(),
});
export type FormSignField = z.infer<typeof formSignFieldSchema>;

export const formTemplateFieldSchema = z.discriminatedUnion("kind", [formFillFieldSchema, formSignFieldSchema]);
export type FormTemplateField = z.infer<typeof formTemplateFieldSchema>;

export const formTemplatePatchSchema = z.object({
  name: z.string().trim().min(1, "Give the form a name").max(120).optional(),
  kind: z.enum(FORM_TEMPLATE_KINDS).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  fields: z.array(formTemplateFieldSchema).max(600).optional(),
});
