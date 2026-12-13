CREATE TABLE `memory_capture_sessions` (
	`grant_id` text NOT NULL,
	`session_id` text NOT NULL,
	`admitted` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`grant_id`, `session_id`),
	CONSTRAINT "memory_capture_sessions_admitted_check" CHECK("memory_capture_sessions"."admitted" >= 0)
);
--> statement-breakpoint
CREATE INDEX `memory_capture_sessions_updated` ON `memory_capture_sessions` (`updated_at`);