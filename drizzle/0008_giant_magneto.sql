ALTER TABLE `tracked_cases` ADD `status_source` text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE `tracked_cases` ADD `category` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `tracked_cases` ADD `filed_date` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `case_id` text;--> statement-breakpoint
CREATE TABLE `case_status_events` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`profile_id` text DEFAULT '' NOT NULL,
	`case_id` text NOT NULL,
	`status_text` text NOT NULL,
	`source` text DEFAULT 'user' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);--> statement-breakpoint
CREATE INDEX `case_status_events_case_idx` ON `case_status_events` (`owner`,`case_id`,`created_at`);--> statement-breakpoint
INSERT INTO `case_status_events` (`id`, `owner`, `profile_id`, `case_id`, `status_text`, `source`, `created_at`)
SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))), `owner`, `profile_id`, `id`, `status_text`, 'user', COALESCE(`last_checked_at`, `created_at`) FROM `tracked_cases`;
