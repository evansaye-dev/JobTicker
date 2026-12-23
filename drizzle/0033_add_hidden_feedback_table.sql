CREATE TABLE `hidden_feedback` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`profile_id` integer NOT NULL,
	`lead_id` integer,
	`lead_title` text DEFAULT '' NOT NULL,
	`lead_company` text DEFAULT '' NOT NULL,
	`lead_location` text DEFAULT '' NOT NULL,
	`lead_pay_text` text DEFAULT '' NOT NULL,
	`posting_key` text DEFAULT '' NOT NULL,
	`reasons` text DEFAULT '[]' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
