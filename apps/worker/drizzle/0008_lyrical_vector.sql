CREATE TABLE `memory_recall_sessions` (
	`grant_id` text NOT NULL,
	`session_id` text NOT NULL,
	`turn` integer NOT NULL,
	`turn_automatic` integer NOT NULL,
	`turn_deliberate` integer NOT NULL,
	`total` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`grant_id`, `session_id`),
	CONSTRAINT "memory_recall_sessions_counts_check" CHECK("memory_recall_sessions"."turn" >= 0 AND "memory_recall_sessions"."turn_automatic" >= 0 AND "memory_recall_sessions"."turn_deliberate" >= 0 AND "memory_recall_sessions"."total" >= 0)
);
--> statement-breakpoint
CREATE INDEX `memory_recall_sessions_updated` ON `memory_recall_sessions` (`updated_at`);--> statement-breakpoint
CREATE TABLE `memory_recall_window` (
	`id` integer PRIMARY KEY NOT NULL,
	`grant_id` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `memory_recall_window_grant_at` ON `memory_recall_window` (`grant_id`,`at`);