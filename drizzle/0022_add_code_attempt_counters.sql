ALTER TABLE `password_resets` ADD COLUMN `attempts` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `join_requests` ADD COLUMN `email_code_attempts` integer DEFAULT 0 NOT NULL;
