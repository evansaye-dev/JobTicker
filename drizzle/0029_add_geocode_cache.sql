CREATE TABLE `geocode_cache` (
	`key` text PRIMARY KEY NOT NULL,
	`result` text NOT NULL,
	`created_at_ms` integer NOT NULL
);
