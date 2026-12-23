ALTER TABLE `join_requests` ADD COLUMN `email_verified` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `join_requests` ADD COLUMN `email_code_hash` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `join_requests` ADD COLUMN `email_code_created_at` integer;
--> statement-breakpoint
ALTER TABLE `join_requests` ADD COLUMN `email_delivery_status` text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE `join_requests` ADD COLUMN `email_delivery_token` text DEFAULT '' NOT NULL;
--> statement-breakpoint
UPDATE `join_requests` SET `email_verified` = 1 WHERE `status` IN ('pending', 'approved', 'denied');
--> statement-breakpoint
ALTER TABLE `profiles` ADD COLUMN `pay_type` text DEFAULT 'hourly' NOT NULL;
--> statement-breakpoint
ALTER TABLE `profiles` ADD COLUMN `exclude_contract` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `profiles` ADD COLUMN `exclude_part_time` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `profiles` ADD COLUMN `exclude_commission` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `profiles` ADD COLUMN `exclude_weekends` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `profiles` ADD COLUMN `exclude_nights` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `profiles` ADD COLUMN `exclude_on_call` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `profiles` ADD COLUMN `exclude_degree` integer DEFAULT 0 NOT NULL;
