DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  home_label TEXT NOT NULL,
  home_lat REAL NOT NULL,
  home_lon REAL NOT NULL,
  pay_floor_hourly REAL NOT NULL DEFAULT 15,
  strong_pay_hourly REAL NOT NULL DEFAULT 20,
  max_distance_mi REAL NOT NULL DEFAULT 20,
  roles TEXT NOT NULL DEFAULT '',
  private_only INTEGER NOT NULL DEFAULT 1,
  no_manual_labor INTEGER NOT NULL DEFAULT 1,
  no_government INTEGER NOT NULL DEFAULT 1,
  resume_text TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE app_state (
  id INTEGER PRIMARY KEY,
  active_profile_id INTEGER
);
--> statement-breakpoint
CREATE TABLE leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES profiles(id),
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  location TEXT NOT NULL,
  distance_mi REAL NOT NULL,
  pay_text TEXT NOT NULL,
  pay_type TEXT NOT NULL,
  category TEXT NOT NULL,
  apply_url TEXT,
  link_type TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  recheck_status TEXT NOT NULL DEFAULT 'uncertain',
  rating REAL,
  reviews_summary TEXT NOT NULL DEFAULT '',
  fit_note TEXT NOT NULL DEFAULT '',
  source_note TEXT NOT NULL DEFAULT '',
  score_breakdown TEXT NOT NULL DEFAULT '',
  recheck_note TEXT NOT NULL DEFAULT '',
  personal_note TEXT NOT NULL DEFAULT '',
  resume_risk TEXT NOT NULL DEFAULT '',
  bachelor_required INTEGER NOT NULL DEFAULT 0,
  hourly_low REAL,
  match_score INTEGER NOT NULL DEFAULT 0,
  band TEXT NOT NULL DEFAULT 'Stretch',
  found_date TEXT NOT NULL,
  is_new INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX leads_profile_slug ON leads (profile_id, slug);
--> statement-breakpoint
CREATE TABLE tracker (
  lead_id INTEGER PRIMARY KEY REFERENCES leads(id),
  applied INTEGER NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT 'Applied',
  source TEXT NOT NULL DEFAULT 'Direct',
  notes TEXT NOT NULL DEFAULT '',
  saved INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE settings (
  profile_id INTEGER PRIMARY KEY REFERENCES profiles(id),
  theme TEXT NOT NULL DEFAULT 'dark',
  max_distance INTEGER,
  hide_applied INTEGER NOT NULL DEFAULT 0,
  compact INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE crawl_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES profiles(id),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL DEFAULT 'running',
  summary TEXT NOT NULL DEFAULT '',
  new_count INTEGER NOT NULL DEFAULT 0,
  removed_count INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE removed_leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES profiles(id),
  name TEXT NOT NULL,
  reason TEXT NOT NULL,
  removed_date TEXT NOT NULL
);
