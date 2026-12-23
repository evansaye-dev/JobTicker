ALTER TABLE `profiles` ADD COLUMN `current_level` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `profiles` ADD COLUMN `relative_level` text DEFAULT 'any' NOT NULL;
