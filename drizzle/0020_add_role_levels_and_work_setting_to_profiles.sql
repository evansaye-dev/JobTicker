ALTER TABLE `profiles` ADD COLUMN `role_levels` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `profiles` ADD COLUMN `work_setting` text DEFAULT 'any' NOT NULL;
