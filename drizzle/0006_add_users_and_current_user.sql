CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  profile_id INTEGER NOT NULL REFERENCES profiles(id),
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
ALTER TABLE app_state ADD COLUMN current_user_id INTEGER;
