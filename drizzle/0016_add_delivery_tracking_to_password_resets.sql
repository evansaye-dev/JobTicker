ALTER TABLE `password_resets` ADD COLUMN `delivery_status` text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE `password_resets` ADD COLUMN `delivery_token` text DEFAULT '' NOT NULL;
