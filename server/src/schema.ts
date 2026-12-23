
import { integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const profiles = sqliteTable("profiles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  homeLabel: text("home_label").notNull(),
  homeLat: real("home_lat").notNull(),
  homeLon: real("home_lon").notNull(),
  payFloorHourly: real("pay_floor_hourly").notNull().default(15),
  strongPayHourly: real("strong_pay_hourly").notNull().default(20),
  // How the person prefers to enter and read their pay scale:
  // "hourly" (payFloorHourly / strongPayHourly are $/hr) or "salary"
  // (the UI shows annual amounts and converts to hourly at 2080
  // hrs/yr before saving, so scoring always works in hourly).
  payType: text("pay_type").notNull().default("hourly"), // hourly | salary
  maxDistanceMi: real("max_distance_mi").notNull().default(20),
  roles: text("roles").notNull().default(""), // comma-separated role keywords
  privateOnly: integer("private_only").notNull().default(1),
  noManualLabor: integer("no_manual_labor").notNull().default(1),
  noGovernment: integer("no_government").notNull().default(1),
  // Extra exclusions (all default off, opt-in per profile):
  excludeContract: integer("exclude_contract").notNull().default(0), // no contract / temp work
  excludePartTime: integer("exclude_part_time").notNull().default(0), // full-time only
  excludeCommission: integer("exclude_commission").notNull().default(0), // no commission-only pay
  excludeWeekends: integer("exclude_weekends").notNull().default(0), // no weekend shifts
  excludeNights: integer("exclude_nights").notNull().default(0), // no night / overnight shifts
  excludeOnCall: integer("exclude_on_call").notNull().default(0), // no on-call
  excludeDegree: integer("exclude_degree").notNull().default(0), // no degree-required jobs
  // Hunt narrowing (any profile, 2026-11-18): roleLevels is a
  // comma-separated subset of supervisor | coordinator | lead |
  // manager — empty means every level. workSetting is any | desk |
  // floor — where the work happens. Both are read by the crawl at
  // run time and a change to either triggers a fresh hunt.
  roleLevels: text("role_levels").notNull().default(""),
  workSetting: text("work_setting").notNull().default("any"), // any | desk | floor
  // Relative level choice: the user's own current level (one of the
  // ladder names, "" when unset) and whether they want roles below,
  // at, or above it. Never pre-set for any profile — the user picks
  // it. The crawl and scoring resolve it through the level ladder.
  currentLevel: text("current_level").notNull().default(""),
  relativeLevel: text("relative_level").notNull().default("any"), // any | below | same | above
  resumeText: text("resume_text").notNull().default(""),
  // Optimistic-concurrency version (launch-audit M18): every
  // updateProfile write bumps it, the bootstrap serves it, and the
  // Settings/wizard forms send it back as expectedVersion — a stale
  // form saving over a newer change is refused with a plain
  // conflict message instead of silently overwriting it.
  version: integer("version").notNull().default(1),
  // 1 while the profile is in device-only mode (launch-audit
  // M17/M24): set by purgeSensitiveFromServer, cleared only by
  // restoreSensitiveToServer. While it is 1, updateProfile and
  // updateTracker refuse to write resume/notes text to the server,
  // so the device-only promise cannot be bypassed by a direct
  // action call after the purge.
  deviceOnly: integer("device_only").notNull().default(0),
  // The account that created this profile via createProfile
  // (launch-audit M24). Null on profiles that predate the column;
  // the repair backfills it from users.profileId. A profile with no
  // owning account at all is an orphan: only the admin may act on
  // it (see assertProfileAccess).
  ownerUserId: integer("owner_user_id"),
  // 1 = this profile's login was removed by the admin's login-only
  // delete (adminDeleteLoginOnly) and the profile is being KEPT —
  // leads, tracker, settings, crawl history, resume, and picture all
  // stay — while it waits for a fresh account to be linked to it
  // (adminAssignKeptProfile). Set only by that delete, cleared only
  // by that assign; a normal profile is never flagged, so an extra
  // hunt profile that simply has no login of its own (the admin's
  // second profile) never appears in the kept-profiles list.
  awaitingRelink: integer("awaiting_relink").notNull().default(0),
  archived: integer("archived").notNull().default(0),
  pictureBlobKey: text("picture_blob_key"),
  isDefault: integer("is_default").notNull().default(0),
  isOwner: integer("is_owner").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const appState = sqliteTable("app_state", {
  id: integer("id").primaryKey(),
  activeProfileId: integer("active_profile_id"),
  // Whether new accounts need admin approval (testing toggle,
  // 2026-12-08, per owner: "Just turn off admin approval for
  // testing purposes"). 1 = approval required (join requests wait
  // in the admin queue after email verification); 0 = approval
  // OFF — a join request that completes email verification becomes
  // an active account automatically. Default 0 so the app ships
  // with approval OFF per the owner's instruction; the admin can
  // turn it back on from Settings → Account / the Admin panel.
  // Email verification is separate and stays ON either way.
  requireAdminApproval: integer("require_admin_approval").notNull().default(0),
  // The signed-in account's user id, or null when signed out. Stored
  // server-side like the active profile, so sign-in follows devices
  // and survives a cache clear.
  currentUserId: integer("current_user_id"),
  scheduleSecretHash: text("schedule_secret_hash").notNull().default(""),
  crawlImportSecretHash: text("crawl_import_secret_hash").notNull().default(""),
  // Flood safeguard for the 10-second import drain: the instant the
  // last queue claim started. The drain refuses to claim another
  // payload inside the minimum interval, so even a double-firing
  // scheduler can never run two imports back to back.
  lastCrawlImportAt: integer("last_crawl_import_at", { mode: "timestamp_ms" }),
});

// Per-user sessions (N-1 fix, 2026-11-18): each sign-in creates one
// row here with an unguessable token. The client stores its token
// and sends it with every action call; the server resolves the
// current user from the token, and the active profile is per
// session, so one user switching profiles never changes another
// user's view. Sign-out deletes that session's row. The legacy
// app_state row above is kept only as a migration fallback: a
// bootstrap call with no token (an already-open page from before
// sessions shipped) resolves the legacy user once and is handed a
// fresh session token to adopt.
export const sessions = sqliteTable("sessions", {
  token: text("token").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  activeProfileId: integer("active_profile_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const users = sqliteTable(
  "users",
  {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Unique at the DATABASE level too (launch-audit H13, migration
  // 0023): the old duplicate checks were in-memory only, so two
  // simultaneous sign-ups or two simultaneous approvals of the same
  // username could both insert and leave sign-in ambiguous. The
  // app-level checks stay case-insensitive; this index is the
  // backstop that makes a duplicate insert fail instead of landing.
  username: text("username").notNull(),
  passwordHash: text("password_hash").notNull(),
  profileId: integer("profile_id")
    .notNull()
    .references(() => profiles.id),
  isAdmin: integer("is_admin").notNull().default(0),
  email: text("email").notNull().default(""),
  // Pending email change (launch-audit M25): an address only
  // becomes `email` after a 6-digit code sent to the NEW address is
  // entered. Until then the change sits here (code stored as a
  // SHA-256 hash only, 10-minute life, 5 wrong attempts cancel it —
  // the same rules as password-reset codes), and the old address
  // keeps working for resets.
  pendingEmail: text("pending_email").notNull().default(""),
  emailChangeCodeHash: text("email_change_code_hash").notNull().default(""),
  emailChangeCreatedAt: integer("email_change_created_at", { mode: "timestamp_ms" }),
  emailChangeAttempts: integer("email_change_attempts").notNull().default(0),
  emailChangeDeliveryToken: text("email_change_delivery_token").notNull().default(""),
  emailChangeDeliveryStatus: text("email_change_delivery_status").notNull().default("pending"), // pending | sent | failed
  passwordResetDone: integer("password_reset_done").notNull().default(0),
  // Admin moderation state: active (normal), deactivated (sign-in
  // paused until the admin reactivates), banned (sign-in refused).
  // Set only by the admin actions; sign-in and bootstrap both refuse
  // a non-active account. Admin accounts themselves can never be put
  // in a non-active state from the panel.
  status: text("status", { enum: ["active", "deactivated", "banned"] })
    .notNull()
    .default("active"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  },
  (t) => [uniqueIndex("users_username_unique").on(t.username)],
);

// Rate-limit / lockout guards (launch-audit H9, migration 0023):
// one row per guard key — "signin:<username-lower>" for sign-in
// failures, "code:user:<id>" / "code:join:<email-lower>" for
// verification-code issues. count is the failures (or issues) in
// the current window starting at windowStart; lockedUntil, when in
// the future, refuses the guarded action outright. Rows are keyed
// by the ATTEMPTED username whether or not an account exists, so a
// lockout response never reveals whether a username is registered.
export const authGuards = sqliteTable("auth_guards", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(0),
  windowStart: integer("window_start", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  lockedUntil: integer("locked_until", { mode: "timestamp_ms" }),
});

// Join requests replace the old self-serve sign-up: anyone who wants
// an account submits a username, a password (stored only as a hash),
// and a short reason for wanting to join. The admin reads the reason
// in the admin panel and approves or denies; only an approval creates
// a users row (with a fresh blank profile). The password hash is
// carried over from the request so the approved person signs in with
// the password they chose.
export const joinRequests = sqliteTable("join_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull(),
  passwordHash: text("password_hash").notNull(),
  // Required since the sign-in legit pass: the requester provides an
  // email, the admin verifies the request by hand (for now), and on
  // approval the email lands on the new account, where it is used
  // only for password-reset verification codes. Requests filed
  // before this column existed carry "".
  email: text("email").notNull().default(""),
  reason: text("reason").notNull(),
  // Email verification (sign-up legit pass): a new request starts as
  // status "pending_email" with a 6-digit code emailed to the
  // requester's own address (only its SHA-256 hash is stored here).
  // Entering the code flips emailVerified to 1 and the status to
  // "pending" — only then does the request appear to the admin as a
  // join request waiting for approval. Delivery mirrors the
  // password-reset tracking: pending until the sending task confirms
  // through confirmJoinEmailDelivery, then sent; failed cancels the
  // code. Requests filed before verification existed were marked
  // verified by migration 0017.
  emailVerified: integer("email_verified").notNull().default(0),
  emailCodeHash: text("email_code_hash").notNull().default(""),
  // Wrong-code attempts against the CURRENT code (launch-audit H3
  // fix): a wrong attempt no longer burns the code, so attempts are
  // counted and the code is cancelled only after 5 wrong tries.
  // Reset to 0 every time a fresh code is dispatched.
  emailCodeAttempts: integer("email_code_attempts").notNull().default(0),
  emailCodeCreatedAt: integer("email_code_created_at", { mode: "timestamp_ms" }),
  emailDeliveryStatus: text("email_delivery_status").notNull().default("pending"), // pending | sent | failed
  emailDeliveryToken: text("email_delivery_token").notNull().default(""),
  status: text("status").notNull().default("pending"), // pending_email | pending | approved | denied
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
});

export const oneTimeActions = sqliteTable("one_time_actions", {
  name: text("name").primaryKey(),
  doneAt: integer("done_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Password-reset verification codes: one row per issued code, holding
// only a SHA-256 hash of the 6-digit code. A row is consumed by a
// successful verify, by expiry, by a failed delivery, or after 5
// wrong attempts (the attempts column below) — never by a single
// typo — and codes older than 10 minutes never pass. The plain code is emailed to the account's
// own email address (from the app owner's connected Gmail — the only
// mailbox this app can send from). deliveryStatus tracks the email
// itself: pending until the sending task confirms through
// confirmResetCodeDelivery that Gmail actually sent it, then sent;
// a send that Gmail does not confirm is marked failed and the code
// can never verify. deliveryToken is the unguessable capability the
// sending task reports back with, and the only key the client polls
// delivery status by, so status checks reveal nothing about accounts.
export const passwordResets = sqliteTable("password_resets", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  codeHash: text("code_hash").notNull(),
  // Wrong-code attempts against this code (launch-audit H3 fix): a
  // wrong attempt no longer deletes the code; it is consumed only
  // by a successful verify, by expiry, by a failed delivery, or
  // after 5 wrong attempts.
  attempts: integer("attempts").notNull().default(0),
  deliveryStatus: text("delivery_status").notNull().default("pending"), // pending | sent | failed
  deliveryToken: text("delivery_token").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Legacy table from the retired AI captcha (an unscramble challenge
// any AI could solve, per the owner). Account creation is now gated
// by admin-approved join requests instead; nothing reads this table.
export const captchas = sqliteTable("captchas", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  answer: text("answer").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const leads = sqliteTable("leads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  profileId: integer("profile_id")
    .notNull()
    .references(() => profiles.id),
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  company: text("company").notNull(),
  location: text("location").notNull(),
  distanceMi: real("distance_mi").notNull(),
  // 1 = the stored distance could not be pinned to the lead's actual
  // worksite (it came from a repeated placeholder value shared by
  // many leads). The client shows "distance not pinned" instead of
  // the number, so an unverified distance never reads as a fact.
  distanceUnpinned: integer("distance_unpinned").notNull().default(0),
  payText: text("pay_text").notNull(),
  payType: text("pay_type").notNull(), // hourly | salary | not listed
  category: text("category").notNull(),
  applyUrl: text("apply_url"),
  linkType: text("link_type").notNull(), // employer_posting | employer_careers_page | board_posting | none
  verified: integer("verified").notNull().default(0),
  recheckStatus: text("recheck_status").notNull().default("uncertain"), // confirmed | uncertain
  rating: real("rating"), // Glassdoor rating, only when actually found
  reviewsSummary: text("reviews_summary").notNull().default(""),
  fitNote: text("fit_note").notNull().default(""),
  // The posting's stated requirements as a list, one per line:
  // education, years/type of experience, skills and systems, licenses
  // or certifications, schedule, and physical demands — as stated in
  // the posting itself (returned by the crawl) or, for leads captured
  // before this field existed, extracted verbatim from the stored
  // posting notes by extractRequirements in actions.ts. Empty when
  // the posting notes state no requirements; the UI says so plainly
  // instead of inventing a list.
  requirements: text("requirements").notNull().default(""),
  sourceNote: text("source_note").notNull().default(""),
  scoreBreakdown: text("score_breakdown").notNull().default(""),
  recheckNote: text("recheck_note").notNull().default(""),
  personalNote: text("personal_note").notNull().default(""),
  resumeRisk: text("resume_risk").notNull().default(""),
  bachelorRequired: integer("bachelor_required").notNull().default(0),
  hourlyLow: real("hourly_low"), // low end of pay as hourly; null = not listed
  matchScore: integer("match_score").notNull().default(0),
  band: text("band").notNull().default("Stretch"), // Strong | Good | Fair | Stretch
  // Data completeness (scoring fix, 2026-12-14): the fit score
  // (matchScore) is computed ONLY from data that is actually known
  // about a lead, scaled over the known signals. What is NOT known
  // — pay not listed, listing not verified on the employer's own
  // posting, no employer rating, no apply link, distance not
  // pinned — never drags the fit score down as a silent +0; it is
  // recorded HERE instead: dataCompleteness is the percent of the
  // checked data signals that are present (0-100), and dataMissing
  // is the "|"-joined list of the missing ones in plain words, so
  // the UI can show "strong fit, data incomplete" instead of a low
  // score. Written by scoreLead on every scoring path.
  dataCompleteness: integer("data_completeness").notNull().default(0),
  dataMissing: text("data_missing").notNull().default(""),
  foundDate: text("found_date").notNull(), // YYYY-MM-DD
  isNew: integer("is_new").notNull().default(0),
  // 1 = Discovery-feed-only lead: found for exploration with NO criteria
  // limits (any pay, distance, sector, or role type). Never shown in
  // Search Jobs, which stays criteria-filtered.
  isDiscovery: integer("is_discovery").notNull().default(0),
  // Legacy flag from the retired auto-archive (combined build,
  // 2026-11-19; retired 2026-12-08 per owner: stale listings are
  // rechecked, not archived). No code sets it to 1 anymore;
  // recheckStaleLeads clears it on every lead it touches, bringing
  // anything the old rule hid back into the main lists pending its
  // recheck. Kept as a column so existing rows stay readable.
  archived: integer("archived").notNull().default(0),
  // YYYY-MM-DD of the last recheck that touched this lead (a crawl
  // update, or the import that brought it in). Seeded from foundDate
  // by migration 0025; drives the 10-day stale recheck in
  // recheckStaleLeads (over 10 days = recheck against the posting:
  // still active stays up with a fresh date, gone is removed) and
  // the recheck date on the card's single status line.
  lastRecheckDate: text("last_recheck_date").notNull().default(""),
  postingKey: text("posting_key").notNull().default(""),
  sourcePath: text("source_path").notNull().default(""),
  descFingerprint: text("desc_fingerprint").notNull().default(""),
  closureFlag: text("closure_flag").notNull().default(""),
  closureFlagNote: text("closure_flag_note").notNull().default(""),
  closureFlaggedDate: text("closure_flagged_date").notNull().default(""),
  httpEtag: text("http_etag").notNull().default(""),
  httpLastModified: text("http_last_modified").notNull().default(""),
  httpHash: text("http_hash").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const tracker = sqliteTable("tracker", {
  leadId: integer("lead_id")
    .primaryKey()
    .references(() => leads.id),
  applied: integer("applied").notNull().default(0),
  // Nullable since the stage-follows-Applied fix (2026-11-18): a
  // lead that has not been applied to has NO stage. The stage is set
  // to "Applied" only when the Applied box is ticked (or a stage is
  // picked explicitly); the client shows no stage while this is null.
  stage: text("stage"),
  source: text("source").notNull().default("Direct"), // Direct | Recruiter
  notes: text("notes").notNull().default(""),
  saved: integer("saved").notNull().default(0),
  hidden: integer("hidden").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Hide-with-feedback (2026-12-08, per owner: "hide a listing and
// provide feedback as to why I'm not interested"): one row per
// hide, scoped to the profile that hid it. The lead snapshot
// (title, company, location, pay, posting key) is stored WITH the
// feedback so the record still reads correctly — and a re-crawled
// copy can still be matched and kept hidden — after the lead
// itself is removed by a confirmed closure. reasons is a JSON
// array of the quick-reason chip labels the user tapped (empty
// when they skipped feedback); note is their free-text note,
// verbatim. leadId is deliberately NOT a foreign key: the row
// must survive the lead's deletion. Unhiding a lead deletes its
// rows here (the hide is undone, so the feedback no longer marks
// anything hidden).
export const hiddenFeedback = sqliteTable("hidden_feedback", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  profileId: integer("profile_id")
    .notNull()
    .references(() => profiles.id),
  leadId: integer("lead_id"),
  leadTitle: text("lead_title").notNull().default(""),
  leadCompany: text("lead_company").notNull().default(""),
  leadLocation: text("lead_location").notNull().default(""),
  leadPayText: text("lead_pay_text").notNull().default(""),
  postingKey: text("posting_key").notNull().default(""),
  reasons: text("reasons").notNull().default("[]"), // JSON array of chip labels
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  profileId: integer("profile_id")
    .primaryKey()
    .references(() => profiles.id),
  theme: text("theme").notNull().default("system"), // system | dark | light — system follows the device
  maxDistance: integer("max_distance"), // null = any distance
  hideApplied: integer("hide_applied").notNull().default(0),
  compact: integer("compact").notNull().default(0),
  // Comma-separated keys of attention alerts the user has marked
  // "I understand" (fix | rule | stretches). Acked alerts stop
  // showing in the attention spoiler; when all are acked the
  // spoiler bar goes away entirely.
  ackedAttention: text("acked_attention").notNull().default(""),
  // Comma-separated keys of notifications the user has closed out
  // (lead:<id> | run:<id> | join:<id>). Notifications are news, not a
  // to-do list: a dismissed key never shows in the bell again, while
  // genuinely new items (new ids) still arrive.
  dismissedNotifications: text("dismissed_notifications").notNull().default(""),
  // 1 once the account's owner has finished or closed the step-by-step
  // introduction shown to new accounts. The intro appears while this
  // is 0 AND the profile is still un-set-up (no home location); the X
  // and the final step both set it, so returning users are never
  // nagged by it again.
  onboarded: integer("onboarded").notNull().default(0),
});

// End-to-end encrypted sync blobs, one per profile. When a user turns
// on encrypted sync, their device-only vault (resume + tracker notes)
// is encrypted in the browser with a key derived from a passphrase
// that never leaves the device; the server stores ONLY this
// ciphertext and cannot read it. Deleting the row turns sync off.
export const vaultSync = sqliteTable("vault_sync", {
  profileId: integer("profile_id")
    .primaryKey()
    .references(() => profiles.id),
  ciphertext: text("ciphertext").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// User reports: job flags and bug reports, all landing in the
// admin's User support dashboard (Admin panel). A job flag
// (expired | broken_link | job_deleted) snapshots the lead's title,
// company, and location at report time so the report still reads
// correctly after the lead itself is removed; leadId goes null if
// the lead disappears first. A bug report (kind = bug) has no lead.
// status: open | removed (admin removed the job) | dismissed.
// Resolving by removal also writes a removedLeads row under the
// ADMIN's profile — the removal log the admin reports from.
export const jobReports = sqliteTable("job_reports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  reporterProfileId: integer("reporter_profile_id")
    .notNull()
    .references(() => profiles.id),
  reporterUsername: text("reporter_username").notNull().default(""),
  leadId: integer("lead_id").references(() => leads.id),
  leadProfileId: integer("lead_profile_id"),
  leadTitle: text("lead_title").notNull().default(""),
  leadCompany: text("lead_company").notNull().default(""),
  leadLocation: text("lead_location").notNull().default(""),
  kind: text("kind", { enum: ["expired", "broken_link", "job_deleted", "bug"] }).notNull(),
  note: text("note").notNull().default(""),
  status: text("status", { enum: ["open", "removed", "dismissed"] })
    .notNull()
    .default("open"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
});

// Assistant chat history, one row per message, scoped to a profile.
// The in-app AI assistant answers from the profile's own stored data
// (criteria, listings, tracker, resume); the conversation is saved
// server-side like everything else in the app so it survives a cache
// clear and follows devices. role is "user" or "assistant". Cleared
// by the user from the chat panel, and deleted with the profile.
export const chatMessages = sqliteTable("chat_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  profileId: integer("profile_id")
    .notNull()
    .references(() => profiles.id),
  role: text("role", { enum: ["user", "assistant"] }).notNull(),
  text: text("text").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const crawlRuns = sqliteTable("crawl_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  profileId: integer("profile_id")
    .notNull()
    .references(() => profiles.id),
  startedAt: integer("started_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  // SHA-256 hash of this run's per-run secret. The secret itself is
  // generated when the run starts, handed only to the spawned crawl
  // task (in its assignment), and required back by saveCrawlResults
  // (and accepted by refreshLeads) — so only the task that owns
  // this run can save its results. Empty on runs started before
  // per-run secrets shipped; those can no longer save results and
  // are closed by the 2-hour stuck-run cleanup.
  runSecretHash: text("run_secret_hash").notNull().default(""),
  status: text("status").notNull().default("running"), // running | done | failed
  summary: text("summary").notNull().default(""),
  newCount: integer("new_count").notNull().default(0),
  removedCount: integer("removed_count").notNull().default(0),
  // Comprehensive crawl + token tracking (2026-12-08, per owner:
  // "run another comprehensive crawl… take note of how many
  // tokens the crawl uses"): is_comprehensive marks a gloves-off
  // run (all public sources, bigger batch); tokens_estimated /
  // searches_count / pages_opened are the crawl's own logged
  // counts returned through saveCrawlResults / the import queue
  // (null until a run reports them — never invented server-side);
  // sources_blocked lists, in the crawl's own words, the sources
  // it could not read and why.
  isComprehensive: integer("is_comprehensive").notNull().default(0),
  tokensEstimated: integer("tokens_estimated"),
  searchesCount: integer("searches_count"),
  pagesOpened: integer("pages_opened"),
  sourcesBlocked: text("sources_blocked").notNull().default(""),
  // Per-path yield of the run's NEW leads (crawl-methods upgrade,
  // 2026-12-08): how many arrived via an ATS endpoint, via
  // JobPosting JSON-LD, via a full page read, and via a board /
  // search listing — counted server-side from each lead's
  // sourcePath in applyCrawlPayload, null until a run reports
  // leads. This is what makes cost per extraction path visible.
  pathAts: integer("path_ats"),
  pathJsonld: integer("path_jsonld"),
  pathPageRead: integer("path_page_read"),
  pathBoard: integer("path_board"),
});

// Per-employer source registry (crawl-methods upgrade, 2026-12-08):
// for each employer a profile has leads from, the CHEAPEST source
// path that has worked — an ATS JSON endpoint beats a feed, which
// beats a sitemap, which beats a listing page, which beats a full
// page read — plus the endpoint URL, the ATS platform, and the
// conditional-recheck state (ETag / Last-Modified / content hash)
// of the last successful fetch. Crawls are handed this registry in
// their assignment and are expected to use the recorded path
// first; applyCrawlPayload upserts it from every snapshot a crawl
// returns, so it improves run over run. One row per
// (profile, normalized company).
export const employerSources = sqliteTable(
  "employer_sources",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    profileId: integer("profile_id")
      .notNull()
      .references(() => profiles.id),
    companyKey: text("company_key").notNull(),
    company: text("company").notNull(),
    sourceKind: text("source_kind").notNull().default("page_read"), // ats_endpoint | feed | sitemap | listing_page | page_read
    platform: text("platform").notNull().default(""), // greenhouse | lever | ashby | smartrecruiters | workable | workday | other | ""
    endpointUrl: text("endpoint_url").notNull().default(""),
    etag: text("etag").notNull().default(""),
    lastModified: text("last_modified").notNull().default(""),
    contentHash: text("content_hash").notNull().default(""),
    postingCount: integer("posting_count").notNull().default(0),
    lastSuccessAt: integer("last_success_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [uniqueIndex("employer_sources_profile_company").on(t.profileId, t.companyKey)],
);

// Full-snapshot log (crawl-methods upgrade, 2026-12-08): one row
// per employer source fetch a crawl reports — the complete set of
// posting keys that source returned, and whether the fetch
// SUCCEEDED. Closure by absence is computed only against
// successful snapshots (a failed or empty fetch never closes
// anything, per the owner's confirmed-closure rule); new keys in
// a snapshot are new openings. postingKeys is the keys joined by
// newlines.
export const sourceSnapshots = sqliteTable("source_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  profileId: integer("profile_id")
    .notNull()
    .references(() => profiles.id),
  companyKey: text("company_key").notNull(),
  company: text("company").notNull().default(""),
  sourceKind: text("source_kind").notNull().default(""),
  platform: text("platform").notNull().default(""),
  endpointUrl: text("endpoint_url").notNull().default(""),
  success: integer("success").notNull().default(0),
  postingKeys: text("posting_keys").notNull().default(""),
  etag: text("etag").notNull().default(""),
  lastModified: text("last_modified").notNull().default(""),
  contentHash: text("content_hash").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Crawl import inbox (crawl import path, 2026-11-19): the
// server-side path the hourly crawl feeds JobTicker through without
// a user session. The crawl drops ONE payload per finished run into
// this queue via queueCrawlImport (gated by the shared crawl import
// secret, hash on app_state); the drain action
// processCrawlImportQueue — scheduled once every 10 seconds —
// claims at most one queued payload per tick and runs it through
// the same applyCrawlPayload validation / scoring / dedupe as
// saveCrawlResults, into the profile the payload targets (its
// profileId column; null = the OWNER profile, the original
// behaviour), recording a crawlRuns row for the import.
// payloadJson is the full payload (summary,
// newLeads, updates, removals) as JSON text; payloadHash is the
// SHA-256 of that exact text and is UNIQUE, so re-sending the same
// payload can never import it twice. Flood safeguards live in the
// actions: secret gate first, queue-depth cap, hash dedupe,
// one-claim-per-tick, a minimum interval between claims, an hourly
// import cap, and bounded retries before a payload is parked as
// failed. status: queued | importing | done | failed.
export const crawlInbox = sqliteTable("crawl_inbox", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  payloadHash: text("payload_hash").notNull().unique(),
  // Target profile for this payload (per-profile deep crawl,
  // 2026-11-19): queueCrawlImport stores the caller's optional
  // profileId here and the drain imports into that profile. Null
  // means no target was named — the drain falls back to the owner
  // profile, exactly as every payload behaved before this column
  // existed, so the existing owner crawl keeps working unchanged.
  profileId: integer("profile_id").references(() => profiles.id),
  summary: text("summary").notNull().default(""),
  payloadJson: text("payload_json").notNull(),
  status: text("status").notNull().default("queued"), // queued | importing | done | failed
  attempts: integer("attempts").notNull().default(0),
  resultSummary: text("result_summary").notNull().default(""),
  queuedAt: integer("queued_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  importedAt: integer("imported_at", { mode: "timestamp_ms" }),
});

// Geocode lookup cache + throttle counters (L6 repair ported from
// the test copy, 2026-11-20): one row per normalized address query
// holding the matched result as JSON, served for 7 days before a
// fresh lookup is allowed; throttle rows use the key
// "throttle:acct:<userId>" with the fresh-lookup count stored as
// text in `result` and createdAtMs marking the start of the current
// 1-hour window. Keyed by ACCOUNT id, never by session token (which
// rotates on every sign-in).
export const geocodeCache = sqliteTable("geocode_cache", {
  key: text("key").primaryKey(),
  result: text("result").notNull(),
  createdAtMs: integer("created_at_ms").notNull(),
});

// Edit mode layout overrides (2026-12-08, per owner: the full real
// app stays exactly as it is; editing is an added layer). One row
// per profile holding a JSON document of per-element overrides
// keyed "<screen>:<dom path>": position offsets, size, text size,
// colors, padding, roundness, opacity, z-order, hidden flag, edited
// text, plus any blocks the user added in edit mode. The app's
// built-in layout and all lead / tracker / profile data are never
// touched by editing — deleting this row (Reset) returns every
// screen to its original appearance.
export const layoutOverrides = sqliteTable("layout_overrides", {
  profileId: integer("profile_id")
    .primaryKey()
    .references(() => profiles.id),
  dataJson: text("data_json").notNull().default("{}"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Edit mode pins (2026-12-08): notes the user pins to a specific
// element on a specific screen while designing changes. relX / relY
// are the pin's position inside the element (0..1 fractions). Pins
// are annotations only — they never change the app's appearance
// outside edit mode — and they are listed in the editing sidebar
// and included in the exported change list.
export const editPins = sqliteTable("edit_pins", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  profileId: integer("profile_id")
    .notNull()
    .references(() => profiles.id),
  screen: text("screen").notNull().default(""),
  elementKey: text("element_key").notNull().default(""),
  elementName: text("element_name").notNull().default(""),
  note: text("note").notNull().default(""),
  relX: real("rel_x").notNull().default(0.5),
  relY: real("rel_y").notNull().default(0.5),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Muse Referrals marker (2026-12-15, per owner): the durable
// server-side list of the owner's submitted applications that Muse
// applied to on his behalf (the 11 recorded by the one-time action
// marksubmittedapplications20261215). One row per (profile, lead):
// the tab labeled "Muse Referrals" on the owner profile's
// dashboard reads ONLY from this table joined with the profile's
// leads — never from a text search over tracker notes — so exactly
// those applications appear there, newest applied first. appliedDate
// is the YYYY-MM-DD the application was submitted.
export const claudeReferrals = sqliteTable(
  "claude_referrals",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    profileId: integer("profile_id")
      .notNull()
      .references(() => profiles.id),
    leadId: integer("lead_id")
      .notNull()
      .references(() => leads.id),
    appliedDate: text("applied_date").notNull(), // YYYY-MM-DD
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [uniqueIndex("claude_referrals_profile_lead").on(t.profileId, t.leadId)],
);

export const removedLeads = sqliteTable("removed_leads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  profileId: integer("profile_id")
    .notNull()
    .references(() => profiles.id),
  name: text("name").notNull(),
  reason: text("reason").notNull(),
  removedDate: text("removed_date").notNull(), // YYYY-MM-DD
});
