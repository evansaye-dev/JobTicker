ALTER TABLE `settings` ADD COLUMN `dismissed_notifications` text DEFAULT '' NOT NULL;
--> statement-breakpoint
CREATE TABLE `vault_sync` (
	`profile_id` integer PRIMARY KEY NOT NULL,
	`ciphertext` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
