ALTER TABLE `app_state` ADD COLUMN `crawl_import_secret_hash` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `app_state` ADD COLUMN `last_crawl_import_at` integer;
--> statement-breakpoint
CREATE TABLE `crawl_inbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`payload_hash` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`payload_json` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`result_summary` text DEFAULT '' NOT NULL,
	`queued_at` integer NOT NULL,
	`started_at` integer,
	`imported_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `crawl_inbox_payload_hash_unique` ON `crawl_inbox` (`payload_hash`);
