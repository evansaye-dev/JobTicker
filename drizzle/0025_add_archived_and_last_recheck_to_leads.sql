ALTER TABLE `leads` ADD COLUMN `archived` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `leads` ADD COLUMN `last_recheck_date` text DEFAULT '' NOT NULL;
--> statement-breakpoint
UPDATE `leads` SET `last_recheck_date` = `found_date` WHERE `last_recheck_date` = '';
