CREATE TABLE `layout_overrides` (
	`profile_id` integer PRIMARY KEY NOT NULL,
	`data_json` text DEFAULT '{}' NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `edit_pins` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`profile_id` integer NOT NULL,
	`screen` text DEFAULT '' NOT NULL,
	`element_key` text DEFAULT '' NOT NULL,
	`element_name` text DEFAULT '' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`rel_x` real DEFAULT 0.5 NOT NULL,
	`rel_y` real DEFAULT 0.5 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
