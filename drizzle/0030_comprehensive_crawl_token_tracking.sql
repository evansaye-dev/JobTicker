ALTER TABLE `crawl_runs` ADD COLUMN `is_comprehensive` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `crawl_runs` ADD COLUMN `tokens_estimated` integer;
--> statement-breakpoint
ALTER TABLE `crawl_runs` ADD COLUMN `searches_count` integer;
--> statement-breakpoint
ALTER TABLE `crawl_runs` ADD COLUMN `pages_opened` integer;
--> statement-breakpoint
ALTER TABLE `crawl_runs` ADD COLUMN `sources_blocked` text DEFAULT '' NOT NULL;
