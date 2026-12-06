CREATE TABLE `assistant_usage` (
	`owner` text NOT NULL,
	`day` text NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `assistant_usage_owner_day_idx` ON `assistant_usage` (`owner`,`day`);
