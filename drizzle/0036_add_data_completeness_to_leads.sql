ALTER TABLE `leads` ADD COLUMN `data_completeness` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `leads` ADD COLUMN `data_missing` text DEFAULT '' NOT NULL;
