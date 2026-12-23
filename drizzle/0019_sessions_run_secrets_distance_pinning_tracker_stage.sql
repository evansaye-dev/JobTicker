CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  active_profile_id INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
ALTER TABLE crawl_runs ADD COLUMN run_secret_hash TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE leads ADD COLUMN distance_unpinned INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE app_state ADD COLUMN schedule_secret_hash TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE TABLE tracker_new (
  lead_id INTEGER PRIMARY KEY REFERENCES leads(id),
  applied INTEGER NOT NULL DEFAULT 0,
  stage TEXT,
  source TEXT NOT NULL DEFAULT 'Direct',
  notes TEXT NOT NULL DEFAULT '',
  saved INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO tracker_new (lead_id, applied, stage, source, notes, saved, hidden, updated_at)
SELECT lead_id, applied, CASE WHEN applied = 0 AND stage = 'Applied' THEN NULL ELSE stage END, source, notes, saved, hidden, updated_at FROM tracker;
--> statement-breakpoint
DROP TABLE tracker;
--> statement-breakpoint
ALTER TABLE tracker_new RENAME TO tracker;
