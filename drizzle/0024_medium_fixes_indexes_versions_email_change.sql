ALTER TABLE `profiles` ADD COLUMN `version` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `profiles` ADD COLUMN `device_only` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `profiles` ADD COLUMN `owner_user_id` integer;
--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `pending_email` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `email_change_code_hash` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `email_change_created_at` integer;
--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `email_change_attempts` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `email_change_delivery_token` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `email_change_delivery_status` text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
CREATE INDEX `idx_leads_profile` ON `leads` (`profile_id`);
--> statement-breakpoint
CREATE INDEX `idx_leads_found_date` ON `leads` (`found_date`);
--> statement-breakpoint
CREATE INDEX `idx_crawl_runs_profile` ON `crawl_runs` (`profile_id`);
--> statement-breakpoint
CREATE INDEX `idx_job_reports_status` ON `job_reports` (`status`);
--> statement-breakpoint
CREATE INDEX `idx_password_resets_user` ON `password_resets` (`user_id`);
--> statement-breakpoint
CREATE INDEX `idx_chat_messages_profile` ON `chat_messages` (`profile_id`);
--> statement-breakpoint
CREATE INDEX `idx_sessions_user` ON `sessions` (`user_id`);
