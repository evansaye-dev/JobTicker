ALTER TABLE `leads` ADD COLUMN `posting_key` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `leads` ADD COLUMN `source_path` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `leads` ADD COLUMN `desc_fingerprint` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `leads` ADD COLUMN `closure_flag` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `leads` ADD COLUMN `closure_flag_note` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `leads` ADD COLUMN `closure_flagged_date` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `leads` ADD COLUMN `http_etag` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `leads` ADD COLUMN `http_last_modified` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `leads` ADD COLUMN `http_hash` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `crawl_runs` ADD COLUMN `path_ats` integer;
--> statement-breakpoint
ALTER TABLE `crawl_runs` ADD COLUMN `path_jsonld` integer;
--> statement-breakpoint
ALTER TABLE `crawl_runs` ADD COLUMN `path_page_read` integer;
--> statement-breakpoint
ALTER TABLE `crawl_runs` ADD COLUMN `path_board` integer;
--> statement-breakpoint
CREATE TABLE `employer_sources` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `profile_id` integer NOT NULL REFERENCES `profiles`(`id`),
  `company_key` text NOT NULL,
  `company` text NOT NULL,
  `source_kind` text NOT NULL DEFAULT 'page_read',
  `platform` text NOT NULL DEFAULT '',
  `endpoint_url` text NOT NULL DEFAULT '',
  `etag` text NOT NULL DEFAULT '',
  `last_modified` text NOT NULL DEFAULT '',
  `content_hash` text NOT NULL DEFAULT '',
  `posting_count` integer NOT NULL DEFAULT 0,
  `last_success_at` integer,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `employer_sources_profile_company` ON `employer_sources` (`profile_id`, `company_key`);
--> statement-breakpoint
CREATE TABLE `source_snapshots` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `profile_id` integer NOT NULL REFERENCES `profiles`(`id`),
  `company_key` text NOT NULL,
  `company` text NOT NULL DEFAULT '',
  `source_kind` text NOT NULL DEFAULT '',
  `platform` text NOT NULL DEFAULT '',
  `endpoint_url` text NOT NULL DEFAULT '',
  `success` integer NOT NULL DEFAULT 0,
  `posting_keys` text NOT NULL DEFAULT '',
  `etag` text NOT NULL DEFAULT '',
  `last_modified` text NOT NULL DEFAULT '',
  `content_hash` text NOT NULL DEFAULT '',
  `created_at` integer NOT NULL
);
