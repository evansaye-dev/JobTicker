CREATE TABLE `job_reports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`reporter_profile_id` integer NOT NULL,
	`reporter_username` text DEFAULT '' NOT NULL,
	`lead_id` integer,
	`lead_profile_id` integer,
	`lead_title` text DEFAULT '' NOT NULL,
	`lead_company` text DEFAULT '' NOT NULL,
	`lead_location` text DEFAULT '' NOT NULL,
	`kind` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`reporter_profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE no action
);
