ALTER TABLE `join_requests` ADD COLUMN `email` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD COLUMN `onboarded` integer DEFAULT 0 NOT NULL;
