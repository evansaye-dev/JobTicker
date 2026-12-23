ALTER TABLE `crawl_inbox` ADD COLUMN `profile_id` integer REFERENCES `profiles`(`id`);
